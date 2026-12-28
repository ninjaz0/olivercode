import { randomUUID } from "node:crypto";
import { realpath, unlink } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  type InstallProgress,
  type ModelChoice,
  type Service,
  ServiceError,
  type SetupAgent,
  type SetupApi,
  type Task,
  type UpdatePreferences,
} from "@olivercode/contracts";
import type { Launch } from "../../agents/src/config.ts";
import {
  catalog,
  installBinary,
  prefix,
  registryPath,
  registryPlan,
  verifyFile,
} from "./catalog.ts";
import { createHistory, type ImportConversation } from "./history.ts";
import { installPlan, installProgram } from "./install.ts";
import { modelList, type Report, validateModels } from "./models.ts";
import { validateVariables } from "./policy.ts";
import { loadPrograms, savePrograms } from "./preferences.ts";
import {
  type Adapters,
  argumentsReceipt,
  builtin,
  driverOf,
  findProgram,
  groupOf,
  inspectProgram,
  type LoginCommand,
  launchOf,
  loginOf,
  type Probe,
  type Program,
  profileEnv,
  profileKey,
  safeRoot,
  searchPath,
  validateProgram,
} from "./programs.ts";
import { abortable, type Downloader, interrupted } from "./runtime.ts";
import {
  forget,
  memoryVault,
  migrate,
  resolveVariables,
  storeVariables,
  type Vault,
} from "./secrets.ts";
import { checkVersion, fingerprint, type VersionReader } from "./updates.ts";

export { downloadBinary, verifyFile } from "./catalog.ts";
export type { ImportConversation, ImportedConversation } from "./history.ts";
export { downloadScript } from "./install.ts";
export { displayOptions } from "./models.ts";
export { mergeEnvironment, validateArgs } from "./policy.ts";
export type { Adapters, LoginCommand, SystemInfo } from "./programs.ts";
export { type Downloader, type Runner, type RunRequest, runProgram } from "./runtime.ts";
export type { Vault, VaultReply, VaultRequest } from "./secrets.ts";
export { readLatest } from "./updates.ts";

export interface InstanceLaunch extends Launch {
  driverId: string;
  searchPath: string;
  integrity?: string;
  revision?: string;
  boundary?: string;
  preferences: ModelChoice[];
  defaultModelId?: string;
  fallbackModelId?: string;
  custom: boolean;
  envNames: string[];
}
export interface SetupOptions extends Probe {
  permissionCeiling?: Task["permission"];
  confirmedArguments?: WeakSet<object>;
  download: Downloader;
  binary?: Downloader;
  latest?: VersionReader;
  importConversation?: ImportConversation;
  installTimeoutMs?: number;
  loggingIn?: () => boolean;
  loginEnv?: Record<string, string>;
  vault?: Vault;
  tasks?: () => Promise<Pick<Task, "agentId" | "taskId" | "title" | "state">[]>;
  tryModel?: (agentId: string, modelId: string, signal: AbortSignal) => Promise<boolean>;
}
type Setup = Service<typeof SetupApi>;
type Listener = Parameters<Setup["subscribe"]>[0];
type Plan = Awaited<ReturnType<Setup["handlers"]["installPlan"]>>;
type Impact = Awaited<ReturnType<Setup["handlers"]["loginImpact"]>>;
const ok = { ok: true } as const;
const busyStates = new Set(["running", "queued", "awaiting_approval", "awaiting_answer"]);

export function createSetup(options: SetupOptions) {
  const { dataDir, system } = options;
  if (!isAbsolute(dataDir) || !isAbsolute(system.homeDir)) throw new ServiceError("invalid_path");
  const vault = options.vault ?? memoryVault();
  const stop = new AbortController();
  const history = createHistory(system, options.importConversation, stop.signal);
  const listeners = new Set<Listener>();
  const active = new Map<string, { event: InstallProgress; controller: AbortController }>();
  const agents = new Map<string, SetupAgent>();
  const reports = new Map<string, Report>();
  const verified = new Map<string, Map<string, number>>();
  const plans = new Map<string, { id: string; plan: Plan; basis: string; expires: number }>();
  let programs: Program[] | undefined;
  let migrated = true;
  let queue = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  let updates: UpdatePreferences = { notify: false, minutes: 30 };
  const pending = new Set<Promise<unknown>>();
  function track<T>(job: Promise<T>) {
    pending.add(job);
    const finish = () => pending.delete(job);
    void job.then(finish, finish);
    return job;
  }
  function serial<T>(work: (list: Program[]) => Promise<T>) {
    const job = queue.then(async () => {
      if (stop.signal.aborted) throw new ServiceError("closed");
      if (!programs) {
        const list = await loadPrograms(dataDir, system);
        migrated = await migrate(list, vault, () => savePrograms(dataDir, list));
        programs = list;
        updates = list[0]?.updates ?? updates;
        schedule();
      }
      return work(programs);
    });
    queue = job.then(
      () => {},
      () => {},
    );
    return job;
  }
  async function save(next: Program[]) {
    if (!migrated) throw new ServiceError("migration_pending");
    await savePrograms(dataDir, next);
    programs = next;
  }
  function emit(event: Parameters<Listener>[0]) {
    for (const listener of listeners)
      try {
        listener(structuredClone(event));
      } catch {
        listeners.delete(listener);
      }
  }
  function publish(agent: SetupAgent) {
    agents.set(agent.agentId, agent);
    emit({ type: "agent", agent });
    return structuredClone(agent);
  }
  function find(list: Program[], id: string) {
    const item = list.find((p) => p.agentId === id);
    if (!item) throw new ServiceError("unknown_agent");
    return item;
  }
  function agentOf(p: Program) {
    const result = agents.get(p.agentId);
    if (!result) throw new ServiceError("unknown_agent");
    return result;
  }
  function checkBusy() {
    if (active.size) throw new ServiceError("install_busy");
  }
  async function impact(list: Program[], id: string): Promise<Impact> {
    const group = groupOf(find(list, id));
    // Unrecognized commands may use any default login, so err on the side of listing them.
    const agentIds = list
      .filter((p) => groupOf(p) === group || group === "unknown" || groupOf(p) === "unknown")
      .map((p) => p.agentId);
    const tasks = ((await options.tasks?.()) ?? [])
      .filter((t) => agentIds.includes(t.agentId))
      .map((t) => ({ taskId: t.taskId, title: t.title, busy: busyStates.has(t.state) }));
    return { agentIds, tasks };
  }
  async function busy() {
    return ((await options.tasks?.()) ?? []).some((t) => busyStates.has(t.state));
  }
  async function idle() {
    if (await busy()) throw new ServiceError("tasks_busy");
  }
  function models(p: Program) {
    const report = reports.get(p.agentId);
    const last = p.lastModels;
    const fallback = last?.length
      ? {
          models: last,
          checkedAt: last[0]?.checkedAt ?? 0,
          projectDir: last[0]?.projectDir,
          stale: true,
        }
      : undefined;
    return modelList(p, report ?? fallback).map((m) => {
      const selectedAt = verified.get(p.agentId)?.get(m.id);
      return selectedAt && m.source === "manual"
        ? { ...m, verification: "selected" as const, checkedAt: selectedAt }
        : m;
    });
  }
  async function check(
    p: Program,
    signal = stop.signal,
    search?: Awaited<ReturnType<typeof searchPath>>,
  ) {
    const info = await inspectProgram(
      p,
      options,
      search ?? (await searchPath(system, dataDir)),
      signal,
    );
    const { storage, missingEnv } = await resolveVariables(vault, p);
    if (missingEnv.length) {
      info.state = "broken";
      info.terminalLogin = false;
    }
    if (!migrated) info.storage = "migration_pending";
    else info.storage = storage;
    info.missingEnv = missingEnv;
    info.models = models(p);
    return info;
  }
  function snapshot(list: Program[]) {
    return structuredClone({
      agents: list.map(agentOf),
      permissionCeiling: options.permissionCeiling,
      installs: [...active.values()].map((a) => a.event),
      updates,
    });
  }
  async function status(refresh: boolean) {
    return serial(async (list) => {
      if (refresh || list.some((p) => !agents.has(p.agentId))) {
        if (refresh) checkBusy();
        const search = await searchPath(system, dataDir);
        const checked = await Promise.all(list.map((p) => check(p, stop.signal, search)));
        for (const agent of checked) publish(agent);
      }
      return snapshot(list);
    });
  }
  async function change(
    list: Program[],
    next: Program,
    patch: Record<string, string | null> = {},
    confirmed = false,
  ) {
    checkBusy();
    if (!migrated) throw new ServiceError("migration_pending");
    const index = list.findIndex((p) => p.agentId === next.agentId);
    const old = list[index];
    const runtimeChanged =
      !old ||
      old.path !== next.path ||
      !isDeepStrictEqual(old.args, next.args) ||
      Object.keys(patch).length > 0;
    const vendorChanged = !isDeepStrictEqual(old?.vendor, next.vendor);
    if (old && (runtimeChanged || vendorChanged)) {
      if ((await impact(list, old.agentId)).tasks.some((t) => t.busy))
        throw new ServiceError("tasks_busy");
      next.revision = randomUUID();
      if (runtimeChanged || old.vendor?.agent !== next.vendor?.agent) next.boundary = randomUUID();
    }
    if (old && runtimeChanged) {
      next.lastModels = undefined;
      next.defaultModelId = undefined;
      next.fallbackModelId = undefined;
    }
    const keys = new Map(Object.entries(next.envRefs ?? {}));
    for (const [name, value] of Object.entries(patch)) {
      if (value === null) keys.delete(name);
      else keys.set(name, value);
    }
    validateVariables(Object.fromEntries(keys));
    validateVariables(
      Object.fromEntries(
        Object.entries(patch).filter((pair): pair is [string, string] => pair[1] !== null),
      ),
    );
    if (confirmed) next.argumentsReceipt = argumentsReceipt(next);
    validateProgram({ ...next, envRefs: Object.fromEntries(keys) }, system, false, options.managed);
    validateModels(next.models ?? []);
    if (
      next.defaultModelId &&
      !models(next).some(
        (m) =>
          m.id === next.defaultModelId &&
          !m.hidden &&
          ["reported", "selected"].includes(m.verification),
      )
    ) {
      if (old?.defaultModelId !== next.defaultModelId) throw new ServiceError("unverified_model");
      if (next.models?.some((m) => m.id === next.defaultModelId && m.hidden))
        next.defaultModelId = undefined;
    }
    if (
      next.fallbackModelId &&
      !models(next).some(
        (m) =>
          m.id === next.fallbackModelId &&
          !m.hidden &&
          ["reported", "selected"].includes(m.verification),
      )
    ) {
      if (old?.fallbackModelId !== next.fallbackModelId) throw new ServiceError("unverified_model");
      if (!next.models?.some((m) => m.id === next.fallbackModelId && !m.hidden))
        next.fallbackModelId = undefined;
    }
    if (Object.keys(patch).length)
      await storeVariables(vault, next, patch).catch(() => {
        throw new ServiceError("vault_failed");
      });
    const updated = index === -1 ? [...list, next] : list.with(index, next);
    const info =
      runtimeChanged || !old || old.enabled !== next.enabled || !agents.has(next.agentId)
        ? await check(next)
        : {
            ...agentOf(old),
            name: next.name,
            models: models(next),
            defaultModelId: next.defaultModelId,
            fallbackModelId: next.fallbackModelId,
            vendor: next.vendor,
            color: next.color,
            loginMethod: next.loginMethod,
            timeoutSeconds: next.timeoutSeconds,
          };
    await save(updated);
    if (runtimeChanged) {
      reports.delete(next.agentId);
      verified.delete(next.agentId);
      info.models = models(next);
    }
    if (old) await forget(vault, old, next);
    const trials = verified.get(next.agentId);
    if (trials)
      for (const key of trials.keys())
        if (!next.models?.some((m) => m.id === key)) trials.delete(key);
    return publish(info);
  }
  const attemptedVersions = new Map<string, string>();
  async function scheduledUpdates() {
    const result = await checkUpdates();
    for (const agent of result.agents) {
      if (!updates.automatic || stop.signal.aborted || options.loggingIn?.() || (await busy()))
        return;
      const { agentId, latestVersion } = agent;
      // Only the original owner can update an installation shared across accounts.
      if (
        !agent.update?.canUpdate ||
        agent.update.owner !== "vendor" ||
        agent.pathChosen ||
        agent.agentId !== (agent.driverId ?? agent.agentId) ||
        !latestVersion ||
        attemptedVersions.get(agentId) === latestVersion
      )
        continue;
      const plan = await preview(agentId);
      if (
        !updates.automatic ||
        !plan.planId ||
        plan.version !== latestVersion ||
        options.loggingIn?.()
      )
        return;
      attemptedVersions.set(agentId, latestVersion);
      try {
        await install(agentId, randomUUID(), plan.planId, true);
      } catch (e) {
        if (e instanceof ServiceError && ["tasks_busy", "install_busy"].includes(e.code))
          attemptedVersions.delete(agentId);
        return;
      }
    }
  }
  function schedule() {
    clearTimeout(timer);
    if (
      options.managed &&
      options.latest &&
      (updates.notify || updates.automatic) &&
      !stop.signal.aborted
    )
      timer = setTimeout(
        () =>
          void track(scheduledUpdates())
            .catch(() => {})
            .finally(schedule),
        updates.minutes * 60000,
      ).unref();
  }
  async function checkUpdates(id?: string) {
    return serial(async (list) => {
      checkBusy();
      // Do not trigger even an initial version probe here.
      const selected = id ? [find(list, id)] : list;
      const working = await busy();
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(10000)]);
      const fetched = new Map<string, Promise<string>>();
      const read: VersionReader = (url, signal) => {
        const promise =
          fetched.get(url) ??
          abortable(signal, () => options.latest?.(url, signal) ?? Promise.reject());
        fetched.set(url, promise);
        return promise;
      };
      await Promise.all(
        selected.map(async (p) => {
          const info = agents.get(p.agentId);
          if (!info?.enabled || !info.version) return;
          const receipt = findOwner(list, p)?.receipt;
          publish(
            await checkVersion(
              info,
              system,
              options.latest ? read : undefined,
              signal,
              receipt,
              working,
            ),
          );
        }),
      );
      return snapshot(list.filter((p) => agents.has(p.agentId)));
    });
  }
  function findOwner(list: Program[], p: Program) {
    return list.find((other) => other.agentId === driverOf(p)) ?? p;
  }
  async function planFor(list: Program[], id: string, version?: string) {
    if (id.startsWith(prefix)) {
      const {
        pin: _,
        registryVersions: _versions,
        ...plan
      } = registryPlan(system, id, { version });
      const installed = list.find((p) => p.agentId === id);
      if (installed) {
        if (!installed.registryId || !installed.path || !installed.enabled)
          throw new ServiceError("disabled");
        const active = registryPlan(system, id, { path: installed.path });
        if (
          active.pin.id !== installed.registryId ||
          installed.path !== (await registryPath(dataDir, active))
        )
          throw new ServiceError("verify_failed");
        if (active.version === plan.version) throw new ServiceError("already_installed");
      }
      return { plan, basis: JSON.stringify([plan, installed?.revision, installed?.path]) };
    }
    const driver = list.find((p) => p.agentId === id)?.driverId ?? id;
    const plan = installPlan(driver, system);
    const p = find(list, id);
    if (p.path) throw new ServiceError("path_chosen");
    if (!p.enabled) throw new ServiceError("disabled");
    const info = agents.get(id);
    const current = info?.path ? await fingerprint(info) : undefined;
    if (
      info?.path &&
      (!current || current !== findOwner(list, p).receipt || !info.update?.canUpdate)
    )
      throw new ServiceError("manual_update");
    return {
      plan: { ...plan, name: p.name, version: info?.latestVersion },
      basis: JSON.stringify([driver, info?.path, current, info?.latestVersion, p.revision]),
    };
  }
  async function preview(id: string, planId?: string, version?: string): Promise<Plan> {
    return serial(async (list) => {
      const prior = planId ? plans.get(planId) : undefined;
      if (planId && (!prior || prior.id !== id || (version && version !== prior.plan.version)))
        throw new ServiceError("plan_expired");
      const { plan, basis } = await planFor(list, id, prior?.plan.version ?? version);
      if (planId) {
        if (!prior || prior.id !== id || prior.basis !== basis || prior.expires < Date.now())
          throw new ServiceError("plan_expired");
        return prior.plan;
      }
      const key = randomUUID();
      if (plans.size >= 128) plans.clear();
      const result = { ...plan, planId: key };
      plans.set(key, { id, plan: result, basis, expires: Date.now() + 300000 });
      return result;
    });
  }
  async function install(agentId: string, runId: string, planId?: string, automatic = false) {
    if (stop.signal.aborted) throw new ServiceError("closed");
    checkBusy();
    const binary = agentId.startsWith(prefix);
    if (!planId && (binary || options.managed)) throw new ServiceError("plan_expired");
    const controller = new AbortController();
    const signal = AbortSignal.any([
      stop.signal,
      controller.signal,
      AbortSignal.timeout(options.installTimeoutMs ?? 600000),
    ]);
    const progress = (phase: InstallProgress["phase"], percent?: number, code?: string) => {
      if (phase !== "starting" && !active.has(runId)) return;
      const event: InstallProgress = { type: "install", runId, agentId, phase, percent, code };
      if (["done", "failed", "cancelled"].includes(phase)) active.delete(runId);
      else active.set(runId, { event, controller });
      emit(event);
    };
    let attempted = false;
    progress("starting");
    try {
      const plan = await preview(agentId, planId);
      await safeRoot(system, dataDir);
      if (plan.planId) plans.delete(plan.planId);
      await idle();
      signal.throwIfAborted();
      if (binary) {
        const spec = registryPlan(system, agentId, { version: plan.version });
        if (spec.integrity !== plan.integrity) throw new ServiceError("plan_expired");
        if (!options.binary) throw new ServiceError("no_installer");
        progress("downloading", 0);
        const path = await installBinary(dataDir, spec, options.binary, signal, (n) =>
          progress("downloading", n),
        );
        progress("installing");
        await serial(async (list) => {
          signal.throwIfAborted();
          await idle();
          const old = list.find((p) => p.agentId === agentId);
          const p: Program = {
            ...(old ?? { agentId, name: spec.name, enabled: true, env: {} }),
            path,
            args: spec.pin.args,
            registryId: spec.pin.id,
            revision: randomUUID(),
            boundary: randomUUID(),
          };
          const info = await check(p, signal);
          if (info.state !== "ready") throw new ServiceError("verify_failed");
          await save(old ? list.with(list.indexOf(old), p) : [...list, p]);
          publish(info);
        });
      } else {
        const p = await serial(async (list) => find(list, agentId));
        const driver = driverOf(p);
        const before = agents.get(agentId);
        const checkTarget = async () => {
          if (
            automatic &&
            (!updates.automatic || options.loggingIn?.() || !before?.path || !plan.version)
          )
            throw new ServiceError("plan_expired");
          await safeRoot(system, dataDir);
          await idle();
          const file = await findProgram(
            builtin(driver)?.command ?? "",
            system,
            await searchPath(system, dataDir),
          );
          if (
            file !== before?.path ||
            (file && before && (await fingerprint(before)) !== findOwner(programs ?? [], p).receipt)
          )
            throw new ServiceError("plan_expired");
          if (before?.path && options.latest) {
            const latest = await checkVersion(
              before,
              system,
              options.latest,
              signal,
              findOwner(programs ?? [], p).receipt,
            );
            if (!latest.update?.canUpdate || plan.version !== latest.latestVersion)
              throw new ServiceError("plan_expired");
          }
        };
        await checkTarget();
        await installProgram(driver, options, signal, progress, async () => {
          await checkTarget();
          attempted = true;
        });
        await serial(async (list) => {
          const related = list.filter((x) => driverOf(x) === driver && !x.path);
          for (const item of related) publish(await check(item, signal));
          const result = agentOf(p);
          if (result.state !== "ready" || (plan.version && plan.version !== result.version))
            throw new ServiceError("verify_failed");
          if (options.managed) {
            const owner = findOwner(list, p);
            const receipt = await fingerprint(result);
            await save(list.map((x) => (x === owner ? { ...x, receipt } : x)));
          }
        });
      }
      if (signal.aborted) throw interrupted(signal);
      progress("done", 100);
      return ok;
    } catch (error) {
      const code = signal.aborted
        ? interrupted(signal).code
        : error instanceof ServiceError &&
            [
              "path_chosen",
              "disabled",
              "download_failed",
              "verify_failed",
              "load_failed",
              "no_installer",
              "plan_expired",
              "manual_update",
              "tasks_busy",
              "already_installed",
            ].includes(error.code)
          ? error.code
          : "install_failed";

      if (attempted && !stop.signal.aborted && options.managed)
        await serial(async (list) => {
          for (const p of list.filter((p) => driverOf(p) === driverOf(find(list, agentId))))
            publish(await check(p));
        }).catch(() => {});
      progress(code === "cancelled" ? "cancelled" : "failed", undefined, code);
      throw new ServiceError(code);
    }
  }

  const service: Setup = {
    handlers: {
      policy: async () => ({ permissionCeiling: options.permissionCeiling }),
      status: () => status(false),
      refresh: () => status(true),
      catalog: async ({ source, query }) => catalog(system, source, query),
      checkUpdates: ({ agentId }) => checkUpdates(agentId),
      updatePreferences: (input) =>
        serial(async (list) => {
          const first = list[0];
          if (!first) throw new ServiceError("load_failed");
          await save(list.with(0, { ...first, updates: { ...input } }));
          if (!input.automatic) attemptedVersions.clear();
          updates = { ...input };
          schedule();
          return updates;
        }),
      installPlan: ({ agentId, planId, version }) => preview(agentId, planId, version),
      install: ({ agentId, runId, planId }) => track(install(agentId, runId, planId)),
      cancelInstall: async ({ runId }) => {
        active.get(runId)?.controller.abort();
        return ok;
      },
      loginImpact: ({ agentId }) => serial((list) => impact(list, agentId)),
      addAccount: ({ driverId, name, shareWith }) =>
        serial(async (list) => {
          const item = builtin(driverId);
          if (!item) throw new ServiceError("unknown_agent");
          const base = list.find((p) => driverOf(p) === driverId);
          const shared = shareWith ? find(list, shareWith) : undefined;
          if (shared && driverOf(shared) !== driverId) throw new ServiceError("login_mismatch");
          if (base && !shared && !profileKey(driverId)) throw new ServiceError("shared_login");
          const id = `instance-${randomUUID()}`;
          return change(list, {
            agentId: id,
            driverId,
            name: name.trim(),
            enabled: true,
            env: {},
            args: [...item.args],
            path: shared?.path ?? base?.path,
            revision: randomUUID(),
            profile: base && !shared ? randomUUID() : shared?.profile,
          });
        }),
      configure: (patch) =>
        serial(async (list) => {
          const p = structuredClone(find(list, patch.agentId));
          if (patch.reset) {
            const item = builtin(driverOf(p));
            if (!item || p.registryId) throw new ServiceError("unknown_agent");
            const remove = Object.fromEntries(Object.keys(p.envRefs ?? {}).map((k) => [k, null]));
            // Preserve the login group and installation ownership. Never turn an
            // isolated profile back into the user's shared default.
            return change(
              list,
              {
                ...p,
                enabled: true,
                path: undefined,
                args: [...item.args],
                argumentsReceipt: undefined,
                models: undefined,
                defaultModelId: undefined,
                fallbackModelId: undefined,
                loginMethod: undefined,
                vendor: undefined,
                timeoutSeconds: undefined,
                color: undefined,
                receipt: p.path ? undefined : p.receipt,
              },
              remove,
            );
          }
          if (patch.vendor !== undefined)
            p.vendor = Object.keys(patch.vendor).length ? patch.vendor : undefined;
          if (patch.color !== undefined) p.color = patch.color;
          if (patch.timeoutSeconds !== undefined) p.timeoutSeconds = patch.timeoutSeconds;
          if (patch.loginMethod !== undefined) p.loginMethod = patch.loginMethod;
          if (patch.fallbackModelId !== undefined)
            p.fallbackModelId = patch.fallbackModelId ?? undefined;
          if (patch.name !== undefined && (p.driverId || !builtin(p.agentId)))
            p.name = patch.name.trim();
          if (patch.enabled !== undefined) p.enabled = patch.enabled;
          if (patch.path !== undefined) {
            if (p.registryId || (!patch.path && !builtin(driverOf(p))))
              throw new ServiceError("invalid_path");
            p.path = patch.path ?? undefined;
            p.receipt = undefined;
          }
          if (patch.args) {
            if (p.registryId && !isDeepStrictEqual(patch.args, p.args))
              throw new ServiceError("unsafe_argument");
            p.args = [...patch.args];
          }
          if (patch.models) p.models = structuredClone(patch.models);
          if (patch.defaultModelId !== undefined)
            p.defaultModelId = patch.defaultModelId ?? undefined;
          return change(list, p, patch.env, options.confirmedArguments?.delete(patch));
        }),
      testModel: ({ agentId, modelId }) =>
        serial(async (list) => {
          checkBusy();
          await safeRoot(system, dataDir);
          const p = find(list, agentId);
          if (
            !options.tryModel ||
            !p.models?.some((m) => m.id === modelId) ||
            agentOf(p).state !== "ready"
          )
            throw new ServiceError("unverified_model");
          const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(30000)]);
          const accepted = await abortable(
            signal,
            () => options.tryModel?.(agentId, modelId, signal) ?? Promise.resolve(false),
          ).catch(() => false);
          if (!accepted) throw new ServiceError("unverified_model");
          const confirmed = verified.get(agentId) ?? new Map<string, number>();
          confirmed.set(modelId, Date.now());
          verified.set(agentId, confirmed);
          return publish({ ...agentOf(p), models: models(p) });
        }),
      addCustom: (input) =>
        serial((list) =>
          change(
            list,
            {
              agentId: `custom-${randomUUID()}`,
              enabled: true,
              name: input.name.trim(),
              path: input.command,
              args: [...input.args],
              env: {},
              revision: randomUUID(),
            },
            input.env,
            options.confirmedArguments?.delete(input),
          ),
        ),
      removeCustom: ({ agentId, removeVersion }) =>
        serial(async (list) => {
          checkBusy();
          const p = find(list, agentId);
          if (builtin(agentId) && !p.driverId) throw new ServiceError("builtin");
          if ((await impact(list, agentId)).tasks.some((t) => t.busy))
            throw new ServiceError("tasks_busy");
          const next = list.filter((item) => item.agentId !== agentId);
          if (removeVersion) {
            // Only the selected, pinned copy inside our private registry can
            // be removed. Never infer ownership from a PATH or script install.
            if (!p.registryId || !p.path || agentId !== prefix + p.registryId)
              throw new ServiceError("not_managed");
            const spec = registryPlan(system, agentId, { version: removeVersion, path: p.path });
            const path = await registryPath(dataDir, spec);
            if (path !== p.path) throw new ServiceError("not_managed");
            for (const other of next) {
              const file = other.path ?? agents.get(other.agentId)?.path;
              if (file && (file === path || (await realpath(file).catch(() => undefined)) === path))
                throw new ServiceError("program_shared");
            }
            await idle();
            await save(next);
            try {
              await verifyFile(path, spec);
              await unlink(path);
            } catch {
              await save(list);
              throw new ServiceError("program_remove_failed");
            }
          } else await save(next);
          await forget(vault, p);
          agents.delete(agentId);
          reports.delete(agentId);
          verified.delete(agentId);
          return ok;
        }),
      test: ({ agentId, command, args }) =>
        serial(async (list) => {
          checkBusy();
          if (command) {
            const draft = {
              agentId: "draft",
              name: "draft",
              path: command,
              args: args ?? [],
              enabled: true,
              env: {},
            };
            validateProgram(draft, system);
            const result = await check(draft);
            return result.state === "ready" ? ok : { ok: false, code: result.state };
          }
          const info = publish(await check(find(list, agentId)));
          return info.state === "ready"
            ? ok
            : { ok: false, code: info.enabled ? info.state : "disabled" };
        }),
      importScan: () => track(history.scan()),
      importRun: ({ importIds }) => track(history.run(importIds)),
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async close() {
      stop.abort();
      clearTimeout(timer);
      await Promise.allSettled([queue, ...pending]);
      listeners.clear();
    },
  };
  async function resolved(p: Program) {
    const { env, missingEnv } = await resolveVariables(vault, p);
    if (missingEnv.length) return;
    return { ...p, env: { ...env, ...(await profileEnv(p, dataDir)) } };
  }
  return Object.assign(service, {
    installing: () => active.size > 0,
    async rotateLogin(agentId: string, expected: Impact, logout = false) {
      return serial(async (list) => {
        checkBusy();
        const current = await impact(list, agentId);
        if (!isDeepStrictEqual(current, expected)) throw new ServiceError("plan_expired");
        if (current.tasks.some((t) => t.busy)) throw new ServiceError("tasks_busy");
        const next = list.map((p) =>
          current.agentIds.includes(p.agentId)
            ? {
                ...p,
                revision: randomUUID(),
                boundary: logout ? randomUUID() : p.boundary,
                lastModels: undefined,
                fallbackModelId: undefined,
                defaultModelId: undefined,
              }
            : p,
        );
        await save(next);
        for (const p of next)
          if (current.agentIds.includes(p.agentId)) {
            reports.delete(p.agentId);
            verified.delete(p.agentId);
            const info = agents.get(p.agentId);
            if (info)
              publish({
                ...info,
                models: models(p),
                defaultModelId: undefined,
                fallbackModelId: undefined,
              });
          }
      });
    },
    observe(id: string, revision: string | undefined, report: Report) {
      return serial(async (list) => {
        const p = find(list, id);
        if (p.revision !== revision || !agents.has(id) || !p.enabled) return;
        const previous = reports.get(id);
        if (previous && previous.checkedAt > report.checkedAt) return;
        if (!report.models.length && previous?.models.length)
          reports.set(id, { ...previous, stale: true });
        else if (report.models.length) reports.set(id, report);
        const info = models(p);
        if (report.models.length && migrated) {
          const lastModels = report.models.map((m) => ({
            ...m,
            source: "local" as const,
            verification: "stale" as const,
            checkedAt: report.checkedAt,
            projectDir: report.projectDir,
          }));
          await save(list.map((item) => (item === p ? { ...item, lastModels } : item)));
        }
        publish({ ...agentOf(p), models: info });
      });
    },
    async login(agentId: string): Promise<LoginCommand | undefined> {
      await status(false);
      return serial(async (list) => {
        checkBusy();
        const p = list.find((p) => p.agentId === agentId);
        if (!p || !builtin(driverOf(p))?.login.terminal || !agentOf(p).terminalLogin) return;
        const program = await resolved(p);
        if (program) return loginOf(agentOf(p), program, options, options.loginEnv);
      });
    },
    async launches(adapters: Adapters) {
      await status(false);
      return serial(async (list) => {
        const search = await searchPath(system, dataDir);
        const launches: InstanceLaunch[] = [];
        for (const p of list) {
          const info = agentOf(p);
          if (!info.path || info.state !== "ready" || !info.enabled) continue;
          if (p.registryId) {
            const plan = registryPlan(system, p.agentId, { path: info.path });
            if (
              info.path !== (await registryPath(dataDir, plan)) ||
              !(await verifyFile(info.path, plan).then(
                () => true,
                () => false,
              ))
            )
              continue;
          } else if (!(await findProgram(info.path, system, search))) continue;
          const program = await resolved(p);
          if (!program) continue;
          const launch = launchOf(info, program, adapters, system, search);
          if (launch)
            launches.push({
              ...launch,
              driverId: driverOf(p),
              piRoot: driverOf(p) === "pi" ? dataDir : undefined,
              searchPath: search.path,
              integrity: p.registryId
                ? registryPlan(system, p.agentId, { path: info.path }).integrity
                : undefined,
              revision: p.revision,
              boundary: p.boundary,
              preferences: p.models ?? [],
              extraModels: p.models
                ?.filter((m) => verified.get(p.agentId)?.has(m.id))
                .map((m) => m.id),
              restricted: !launch.modes,
              defaultModelId: p.defaultModelId,
              fallbackModelId: p.fallbackModelId,
              responseMs: p.timeoutSeconds !== undefined ? p.timeoutSeconds * 1000 : undefined,
              custom: info.source === "custom",
              envNames: info.envNames,
            });
        }
        return launches;
      });
    },
  });
}
type LocalSetup = ReturnType<typeof createSetup>;
// Private utility-process hooks. Launches and login environments never cross the public wire.
export const getLogin = (setup: LocalSetup, id: string) => setup.login(id);
export const getLaunches = (setup: LocalSetup, adapters: Adapters) => setup.launches(adapters);

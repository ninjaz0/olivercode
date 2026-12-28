import {
  type IssueAccount,
  IssueBinding,
  type IssueCatalog,
  IssueConnect,
  IssueConnection,
  IssueDetail,
  type IssueFilter,
  IssueLink,
  type IssueList,
  type IssueRef,
  type IssueScope,
  type IssueStatus,
  IssueSummary,
  IssueView,
  issueId,
  ServiceError,
  SiteTracker,
} from "@olivercode/contracts";
import type { Vault } from "@olivercode/setup";
import { z } from "zod";
import { accountOf, type Drivers, fail, resolve, same, scopeOf, unique } from "./driver.ts";
import { digest, Pending } from "./plans.ts";

const stored = IssueConnection.extend({ slot: z.uuid() });
export const IssueData = z.strictObject({
  revision: z.uuid(),
  accounts: z.array(stored),
  bindings: z.array(IssueBinding),
  views: z.array(IssueView),
  links: z.array(IssueLink),
  pending: z.array(Pending),
  launches: z.array(IssueLink),
});
export type IssueData = z.infer<typeof IssueData>;
export const emptyData = (): IssueData => ({
  revision: crypto.randomUUID(),
  accounts: [],
  bindings: [],
  views: [],
  links: [],
  pending: [],
  launches: [],
});
export interface Storage {
  load(): Promise<IssueData>;
  save(data: IssueData): Promise<void>;
}
export function temporaryVault(): Vault {
  const values = new Map<string, string>();
  return async (input) => {
    if (input.action === "put") values.set(input.name, input.value);
    if (input.action === "delete") values.delete(input.name);
    return {
      storage: "memory",
      value: input.action === "get" ? values.get(input.name) : undefined,
    };
  };
}
export function publicError(error: unknown) {
  return error instanceof ServiceError ? error : new ServiceError("issue_failed");
}
function matches(x: IssueSummary, filter: IssueFilter) {
  const term = filter.query?.trim().toLowerCase();
  return (
    (!filter.label || x.labels.some((l) => l.name === filter.label)) &&
    (!filter.assignee || x.assignees.some((a) => a.name === filter.assignee)) &&
    (!filter.state || x.state.name === filter.state) &&
    (!term ||
      [
        x.title,
        x.ref.key,
        `#${x.ref.key}`,
        x.author,
        x.ref.scope,
        ...x.labels.map((l) => l.name),
        ...x.assignees.map((a) => a.name),
      ].some((value) => value.toLowerCase().includes(term)))
  );
}
export async function accounts(
  storage: Storage,
  vault: Vault,
  drivers: Drivers,
  notify: (reload: boolean) => void,
) {
  let data = IssueData.parse(await storage.load());
  async function update(
    mutate: (draft: IssueData) => void,
    kind: "config" | "remote" | "local" = "local",
  ) {
    const draft = structuredClone(data);
    mutate(draft);
    if (kind === "config") draft.revision = crypto.randomUUID();
    const next = IssueData.parse(draft);
    await storage.save(next).catch(() => fail("storage_failed"));
    data = next;
    notify(kind !== "local");
  }
  const name = (slot: string) => `issues/${slot}`;
  const forget = (slot: string) => vault({ action: "delete", name: name(slot) }).catch(() => {});
  async function status(): Promise<IssueStatus> {
    const snapshot = data;
    const connections = await Promise.all(
      snapshot.accounts.map(async ({ slot, ...connection }) => {
        if (connection.tracker !== "github" && !SiteTracker.safeParse(connection.tracker).success) {
          const result = await vault({ action: "get", name: name(slot) }).catch(() => undefined);
          connection.storage = result?.value ? result.storage : "missing";
        } else if (connection.tracker === "github" && !drivers.githubAvailable)
          connection.storage = "missing";
        return connection;
      }),
    );
    return structuredClone({
      connections,
      revision: snapshot.revision,
      bindings: snapshot.bindings,
      views: snapshot.views,
      pending: snapshot.pending.map(({ planId, scope, key, kind }) => ({
        planId,
        scope,
        key,
        kind,
      })),
      githubAvailable: drivers.githubAvailable,
    });
  }
  async function connect(input: IssueConnect) {
    const identity = IssueConnection.parse(await drivers.open(input).identify());
    const previous = data.accounts.find((a) => same(a, identity));
    const slot = crypto.randomUUID();
    if (input.tracker === "github" || "siteId" in input) {
      identity.scopes = unique([...identity.scopes, ...(previous?.scopes ?? [])]);
    } else {
      const value = JSON.stringify(input);
      try {
        const result = await vault({ action: "put", name: name(slot), value });
        const check = await vault({ action: "get", name: name(slot) });
        if (result.storage !== check.storage || check.value !== value) fail("vault_failed");
        identity.storage = result.storage;
      } catch {
        await forget(slot);
        fail("vault_failed");
      }
    }
    try {
      await update((d) => {
        d.accounts = d.accounts.filter((a) => !same(a, identity));
        d.accounts.push({ ...identity, slot });
        d.bindings = d.bindings.filter(
          (b) =>
            !same(b, identity) || b.scopes.every((id) => identity.scopes.some((s) => s.id === id)),
        );
      }, "config");
    } catch (error) {
      if ("secret" in input) await forget(slot);
      throw error;
    }
    if (previous && previous.storage !== "forge") await forget(previous.slot);
    return structuredClone(identity);
  }
  function account(identity: IssueAccount, revision?: string) {
    if (revision !== undefined && revision !== data.revision) fail("stale_plan");
    return data.accounts.find((a) => same(a, identity)) ?? fail("disconnected");
  }
  async function remove(identity: IssueAccount, revision: string, projectDir?: string) {
    const old = account(identity, revision);
    await update((d) => {
      if (!projectDir) d.accounts = d.accounts.filter((a) => a.slot !== old.slot);
      d.bindings = d.bindings.filter(
        (b) => !same(b, identity) || (!!projectDir && b.projectDir !== projectDir),
      );
    }, "config");
    if (!projectDir && old.storage !== "forge") await forget(old.slot);
  }
  async function bind(binding: IssueBinding, revision: string) {
    const current = account(binding, revision);
    if (
      !binding.scopes.includes(binding.defaultScope) ||
      binding.scopes.some((id) => !current.scopes.some((s) => s.id === id))
    )
      fail("wrong_scope");
    await update((d) => {
      d.bindings = d.bindings.filter(
        (b) => !same(b, binding) || b.projectDir !== binding.projectDir,
      );
      d.bindings.push(binding);
    }, "config");
  }
  function scopeInfo(scope: IssueScope) {
    const info = account(scope);
    const selected = info.scopes.find((x) => x.id === scope.scope) ?? fail("wrong_scope");
    return { info, selected };
  }
  function checkRef(ref: IssueRef) {
    const { info } = scopeInfo(ref);
    if (resolve(ref, info, ref.key).key !== ref.key) fail("wrong_scope");
  }
  async function driver(scope: IssueScope) {
    const { info } = scopeInfo(scope);
    if (info.tracker === "github")
      return drivers.open({
        tracker: "github",
        host: info.host,
        account: info.account,
        repository: scope.scope,
      });
    const tracker = SiteTracker.safeParse(info.tracker);
    if (tracker.success) return drivers.open({ tracker: tracker.data, siteId: info.account });
    const item = await vault({ action: "get", name: name(info.slot) }).catch(() => undefined);
    if (!item?.value) fail("login_required");
    const input = IssueConnect.parse(JSON.parse(item.value));
    if (
      input.tracker !== info.tracker ||
      (input.tracker === "jira" && new URL(input.site).host !== info.host)
    )
      fail("wrong_scope");
    return drivers.open(input);
  }
  async function read(ref: IssueRef) {
    checkRef(ref);
    const revision = data.revision;
    const item = IssueDetail.parse(await (await driver(ref)).detail(ref));
    if (issueId(item.ref) !== issueId(ref) || revision !== data.revision) fail("stale_plan");
    item.version = await digest(item);
    return item;
  }
  async function catalog(scope: IssueScope): Promise<IssueCatalog> {
    const revision = data.revision;
    const result = await (await driver(scope)).catalog(scope);
    if (revision !== data.revision) fail("stale_plan");
    return result;
  }
  const bound = (scope: IssueScope, projectDir: string) =>
    data.bindings.find(
      (b) => same(b, scope) && b.projectDir === projectDir && b.scopes.includes(scope.scope),
    );
  async function writable(scope: IssueScope, projectDir: string) {
    const { info, selected } = scopeInfo(scope);
    const binding = bound(scope, projectDir);
    if (
      !binding ||
      !selected.writable ||
      (scope.tracker === "linear" && scope.scope !== binding.defaultScope)
    )
      fail("read_only");
    const port = await driver(scope);
    const verified = await port.identify();
    if (
      !same(info, verified) ||
      !verified.scopes.some((s) => s.id === scope.scope && s.code === selected.code && s.writable)
    )
      fail("account_changed");
    return { port, capabilities: verified.capabilities };
  }
  async function list(filter: IssueFilter): Promise<IssueList> {
    const revision = data.revision;
    const scopes = data.accounts
      .flatMap((a) => a.scopes.map((s) => ({ ...accountOf(a), scope: s.id })))
      .filter(
        (s) =>
          (!filter.tracker || filter.tracker === s.tracker) &&
          (!filter.scope || issueId(filter.scope) === issueId(s)) &&
          (!filter.projectDir || bound(s, filter.projectDir)),
      );
    const result: IssueList = { issues: [], errors: [], truncated: [] };
    const seen = new Set<string>();
    const queue = scopes.values();
    async function worker() {
      for (const scope of queue) {
        try {
          const { issues, truncated } = await (await driver(scope)).list(scope);
          const normalized = IssueSummary.array().parse(issues);
          for (const item of normalized) {
            if (issueId(scopeOf(item.ref)) !== issueId(scope)) fail("wrong_scope");
            checkRef(item.ref);
          }
          if (truncated) result.truncated.push(scope);
          for (const item of normalized) {
            const key = issueId(item.ref);
            if (!seen.has(key) && matches(item, filter)) result.issues.push(item);
            seen.add(key);
          }
        } catch (error) {
          result.errors.push({ scope, code: publicError(error).code });
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(scopes.length, 6) }, worker));
    if (revision !== data.revision) fail("stale_plan");
    result.issues.sort((a, b) => b.updatedAt - a.updatedAt);
    return result;
  }
  return {
    data: () => data,
    update,
    status,
    connect,
    remove,
    bind,
    account,
    driver,
    read,
    catalog,
    writable,
    list,
    bound,
  };
}
export type Accounts = Awaited<ReturnType<typeof accounts>>;

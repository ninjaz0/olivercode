import { randomUUID } from "node:crypto";
import {
  type Flow,
  FlowDefinition,
  FlowsApi,
  flowStep,
  type Handlers,
  type Service,
} from "@olivercode/contracts";
import { folderId } from "../condition.ts";
import { Actions, type FlowOptions } from "./actions.ts";
import { Hooks } from "./hooks.ts";
import { current, pending } from "./machine.ts";
import { Sources } from "./sources.ts";
import { FlowStore, fail, week } from "./store.ts";

export interface Flows extends Service<typeof FlowsApi> {
  handlers: Handlers<typeof FlowsApi>;
  start(): Promise<void>;
  tick(): void;
}
export function createFlows(options: FlowOptions): Flows {
  const listeners = new Set<() => void>();
  let closed = false,
    started = false,
    scheduled: NodeJS.Immediate | undefined;
  let cancel: (() => void) | undefined;
  const { clock } = options;
  function changed() {
    if (closed || !started || scheduled) return;
    scheduled = setImmediate(() => {
      scheduled = undefined;
      if (closed) return;
      for (const listener of listeners) listener();
      tick();
    });
  }
  const store = new FlowStore(options.file, () => clock.now(), changed);
  const actions = new Actions(store, options),
    sources = new Sources(store, options),
    hooks = new Hooks(store, options);
  const { machine } = actions;
  const touched = new Set<string>();
  const off = options.engine.subscribe((e) => {
    if (
      e.type === "task" &&
      e.task.flowRunId &&
      !["queued", "running", "awaiting_answer", "awaiting_approval"].includes(e.task.state)
    ) {
      touched.add(e.task.taskId);
      changed();
    }
  });
  function tick() {
    if (closed || !started) return;
    cancel?.();
    clock.refreshZone?.();
    const now = store.now();
    let wake = now + 30000;
    if (store.preferences.enabled) {
      for (const f of store.all())
        if (f.enabled) {
          sources.tick(f);
          if (f.nextAt && f.nextAt > now) wake = Math.min(wake, f.nextAt);
        }
      wake = Math.min(wake, hooks.due());
    }
    const live = store.live();
    const slots = new Map<string, number>();
    let pool = 0;
    for (const run of live) {
      if (run.state !== "queued") slots.set(run.flowId, (slots.get(run.flowId) ?? 0) + 1);
      for (const r of current(run)) if (r.state === "sent") pool++;
    }
    for (const item of live) {
      // A parent may have stopped a child earlier in the same tick.
      const run = item.parentId ? store.read(item.runId) : item;
      if (run.endedAt !== undefined) continue;
      if (run.state === "queued") {
        const count = slots.get(run.flowId) ?? 0;
        if (count >= run.flow.definition.concurrency) continue;
        slots.set(run.flowId, count + 1);
      }
      if (
        run.state === "queued" ||
        current(run).some(
          (r) =>
            (r.deadline ?? Infinity) <= now ||
            (r.state === "sleep" && (r.wakeAt ?? 0) <= now) ||
            (r.state === "ready" &&
              (r.wakeAt ?? 0) <= now &&
              !["ai", "checks"].includes(flowStep(run, r.stepId)?.kind ?? "")),
        )
      ) {
        store.tx(() => machine.advance(run));
      }
      for (const r of current(run)) {
        if (r.taskId && touched.has(r.taskId)) r.wakeAt = undefined;
        for (const at of [r.deadline, r.wakeAt])
          if (at !== undefined && at > now) wake = Math.min(wake, at);
        const kind = flowStep(run, r.stepId)?.kind;
        if (
          (kind === "ai" || kind === "command") &&
          (r.state === "ready" || r.state === "approved") &&
          (r.wakeAt ?? 0) <= now
        ) {
          if (pool >= 3) continue;
          pool++;
        }
        actions.dispatch(run, r);
      }
    }
    touched.clear();
    cancel = clock.after(Math.max(1, wake - now), async () => tick());
  }
  const ok = { ok: true } as const;
  async function trusted(dir: string) {
    if (!(await options.trusted(dir).catch(() => false))) fail("untrusted_project");
    if (closed) fail();
  }
  const handlers: Handlers<typeof FlowsApi> = {
    async list() {
      const flows = store.all();
      return {
        flows,
        preferences: store.preferences,
        recent: flows.flatMap((f) => store.recent(f.flowId)),
      };
    },
    async preferences(value) {
      store.tx(() =>
        store.db
          .prepare("INSERT OR REPLACE INTO settings VALUES('preferences',?)")
          .run(JSON.stringify(value)),
      );
      await hooks.sync();
      return ok;
    },
    async save(input) {
      const { flowId, revision, projectDir, definition, enabled } =
        FlowsApi.methods.save.input.parse(input);
      await trusted(projectDir);
      const flow = store.tx(() => {
        if (flowId) {
          if (store.flow(flowId, revision).projectDir !== projectDir) fail("flow_folder");
        } else if (revision) fail();
        if (
          store
            .all()
            .some(
              (f) =>
                f.projectDir === projectDir &&
                f.flowId !== flowId &&
                f.definition.title.trim() === definition.title.trim(),
            )
        )
          fail("flow_duplicate");
        const flow: Flow = {
          flowId: flowId ?? randomUUID(),
          revision: revision + 1,
          projectDir,
          definition: FlowDefinition.parse(definition),
          enabled,
        };
        return store.save(flow);
      });
      await hooks.sync();
      return flow;
    },
    async remove({ flowId, revision }) {
      store.tx(() => {
        store.flow(flowId, revision);
        if (
          store.live().some((r) => r.versions[flowId]) ||
          store.all().some((f) => f.flowId !== flowId && store.versions(f)[flowId])
        )
          fail("flow_in_use");
        for (const table of ["runs", "requests", "seen", "signals", "memory"])
          store.db.prepare(`DELETE FROM ${table} WHERE flow=?`).run(flowId);
        store.db.prepare("DELETE FROM catalog WHERE id=?").run(flowId);
        store.db.prepare("DELETE FROM definitions WHERE id=?").run(flowId);
      });
      await hooks.remove(flowId);
      return ok;
    },
    async start({ flowId, revision, requestId, input }) {
      await trusted(store.flow(flowId, revision).projectDir);
      return store.tx(() => {
        const flow = store.flow(flowId, revision);
        if (flow.definition.trigger.kind === "hook") fail("flow_needs_delivery");
        return store.start(flow, "manual", requestId, input);
      });
    },
    async stop({ runId }) {
      store.tx(() => machine.stop(store.read(runId)));
      return ok;
    },
    async retry({ runId, stepId, requestId, revision }) {
      const run = store.read(runId);
      await trusted(run.flow.projectDir);
      return store.tx(() =>
        store.start(store.flow(run.flowId, revision), "retry", requestId, run.input, {
          retry: { run, stepId },
          subject: run.subject,
        }),
      );
    },
    async history({ flowId }) {
      return { runs: store.history(flowId) };
    },
    async read({ runId }) {
      return store.read(runId);
    },
    async rename({ runId, title, tags }) {
      store.tx(() => store.put({ ...store.read(runId), title, tags }));
      return ok;
    },
    async pending() {
      return { items: store.live().flatMap(pending) };
    },
    async answer(input) {
      let stamp: string | undefined;
      if (input.command) {
        const run = store.read(input.runId);
        if (input.command.projectDir !== run.flow.projectDir) fail();
        await trusted(run.flow.projectDir);
        stamp = await folderId(run.flow.projectDir);
      }
      store.tx(() => machine.answer(input, stamp));
      return ok;
    },
    async signal({ flowId, runId, channel, broadcast, value }) {
      store.tx(() => {
        store.flow(flowId);
        if (runId && store.read(runId).flowId !== flowId) fail();
        store.db.prepare("DELETE FROM signals WHERE expires<=?").run(store.now());
        const send = (id?: string) =>
          store.db
            .prepare("INSERT INTO signals(flow,run,channel,value,expires) VALUES(?,?,?,?,?)")
            .run(flowId, id ?? null, channel, value, store.now() + week);
        if (!broadcast) send(runId);
        else
          for (const run of store.live())
            if (run.flowId === flowId && (!runId || runId === run.runId))
              for (const r of current(run)) {
                const step = flowStep(run, r.stepId);
                if (r.state === "sleep" && step?.kind === "signal" && step.channel === channel)
                  send(run.runId);
              }
      });
      return ok;
    },
    hook: ({ flowId }) => hooks.status(flowId),
    configure: (input) => hooks.configure(input),
  };
  return {
    handlers,
    subscribe(listener) {
      const notify = () => listener({ type: "flows" });
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    tick,
    async start() {
      if (started) return;
      await hooks.sync();
      started = true;
      tick();
    },
    async close() {
      if (closed) return;
      closed = true;
      off();
      cancel?.();
      if (scheduled) clearImmediate(scheduled);
      await Promise.allSettled([hooks.close(), sources.close(), actions.close()]);
      store.db.close();
    },
  };
}

import { randomUUID } from "node:crypto";
import { type Flow, type FlowValues, issueId } from "@olivercode/contracts";
import { dueTimes } from "../timing.ts";
import type { FlowOptions } from "./actions.ts";
import type { FlowStore } from "./store.ts";

export class Sources {
  readonly store: FlowStore;
  readonly options: FlowOptions;
  readonly polling = new Map<string, Promise<void>>();
  readonly next = new Map<string, number>();
  closed = false;
  constructor(store: FlowStore, options: FlowOptions) {
    this.store = store;
    this.options = options;
  }
  tick(flow: Flow) {
    const { trigger } = flow.definition;
    const now = this.store.now(),
      id = flow.flowId;
    if (trigger.kind === "schedule" && flow.nextAt !== undefined) {
      const cursor = this.store.calendar(id);
      const { day, nextAt, due } = dueTimes(
        { ...flow, cadence: trigger.cadence },
        cursor.day,
        now,
        cursor.lastDueAt,
      );
      if (flow.nextAt === nextAt && !due.length) return;
      this.store.tx(() => {
        this.store.update({ ...flow, nextAt }, { day, lastDueAt: due[0] ?? cursor.lastDueAt });
        const busy =
          this.store.live().filter((r) => r.flowId === id).length >= flow.definition.concurrency;
        for (const at of due.reverse()) {
          const skip =
            at !== due.at(-1) || (!trigger.catchUp && now - at > 180000)
              ? "missed"
              : busy
                ? "overlap"
                : undefined;
          this.store.start(
            flow,
            "schedule",
            `timer:${id}:${flow.revision}:${at}`,
            { dueAt: at },
            { skip },
          );
        }
      });
    }
    if (trigger.kind !== "issue" && trigger.kind !== "pull") return;
    const key = `${id}:${flow.revision}`;
    if (this.polling.has(id) || (this.next.get(key) ?? 0) > now) return;
    this.next.set(key, now + 60000);
    const poll = this.read(flow)
      .catch(() => {
        if (this.closed) return;
        const active = this.store
          .all()
          .find((f) => f.flowId === id && f.revision === flow.revision);
        if (active && !active.problem)
          this.store.tx(() => this.store.update({ ...active, problem: "read_failed" }));
      })
      .finally(() => this.polling.delete(id));
    this.polling.set(id, poll);
  }
  private async read(flow: Flow) {
    const { trigger } = flow.definition,
      id = flow.flowId;
    const { issues, forge, trusted } = this.options;
    if (!(await trusted(flow.projectDir))) throw new Error();
    const rows = new Map<string, FlowValues>();
    if (trigger.kind === "issue" && issues) {
      const list = await issues.list({
        filter: { ...trigger.filter, projectDir: flow.projectDir },
      });
      if (list.errors.length || list.truncated.length) throw new Error();
      for (const { ref, title, state, author } of list.issues)
        rows.set(issueId(ref), {
          key: ref.key,
          title,
          scope: ref.scope,
          state: state.name,
          author,
        });
    } else if (trigger.kind === "pull" && forge) {
      for (let page = 1; !this.closed; page++) {
        const { pulls, more } = await forge.list({ ...trigger.scope, page });
        for (const p of pulls) {
          if (trigger.label && !p.labels.includes(trigger.label)) continue;
          rows.set(p.id, { number: p.number, title: p.title, author: p.author, state: p.state });
        }
        if (!more) break;
        if (page >= 200 || !pulls.length) throw new Error();
      }
    } else throw new Error();
    if (this.closed || !this.store.preferences.enabled) return;
    const source = trigger.kind;
    this.store.tx(() => {
      const f = this.store.flow(id, flow.revision);
      const seen = this.store.db.prepare("INSERT OR IGNORE INTO seen VALUES(?,?)");
      const initial = !!seen.run(id, "").changes;
      let available = 20 - this.store.live().filter((run) => run.flowId === id).length;
      for (const [event, input] of [...rows].reverse()) {
        if (!initial && available <= 0) break;
        if (!seen.run(id, event).changes || initial) continue;
        this.store.start(f, source, randomUUID(), input, {
          subject: String(input.key ?? `#${input.number}`),
        });
        available--;
      }
      if (f.problem) this.store.update({ ...f, problem: undefined });
    });
  }
  async close() {
    this.closed = true;
    await Promise.allSettled(this.polling.values());
  }
}

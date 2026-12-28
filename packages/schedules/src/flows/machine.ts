import { randomUUID } from "node:crypto";
import {
  type FlowAction,
  type FlowPending,
  type FlowReceipt,
  type FlowRun,
  type FlowStep,
  type FlowsApi,
  type FlowValues,
  flowStep,
  flowValue,
  type Handlers,
  readFlowOutput,
} from "@olivercode/contracts";
import { type FlowStore, fail } from "./store.ts";

type Step = FlowStep | FlowAction;
type Answer = Parameters<Handlers<typeof FlowsApi>["answer"]>[0];

export function dataFor(run: FlowRun, step: Step) {
  const values: FlowValues = {};
  if ("from" in step)
    for (const name of step.from ?? []) {
      const value = flowValue(run, name);
      if (value === undefined) return;
      values[name.replace(".", "_")] = value;
    }
  return values;
}
export function pending(run: FlowRun): FlowPending[] {
  return run.receipts.flatMap((r) => {
    if (r.state !== "ask" && r.state !== "unknown") return [];
    const step = flowStep(run, r.stepId);
    if (!step) return [];
    return [
      {
        runId: run.runId,
        projectDir: run.flow.projectDir,
        token: r.token,
        stepId: r.stepId,
        title: run.title,
        label:
          r.state === "unknown"
            ? "上次可能已经做完，请先核对"
            : step.kind === "ask"
              ? step.question
              : step.title,
        category: step.kind === "ask" ? step.category : undefined,
        deadline: r.deadline,
        taskId: r.taskId,
      },
    ];
  });
}
export function current(run: FlowRun) {
  return run.receipts.filter((r) => r.endedAt === undefined);
}

export class Machine {
  readonly store: FlowStore;
  readonly cancel: (receipt: FlowReceipt) => void;
  constructor(store: FlowStore, cancel: (receipt: FlowReceipt) => void) {
    this.store = store;
    this.cancel = cancel;
  }
  private newStep(run: FlowRun, step: Step, attempt = 1, delay = 0) {
    const start = this.store.now() + delay;
    const receipt: FlowReceipt = {
      stepId: step.id,
      token: randomUUID(),
      attempt,
      startedAt: start,
      state: "ready",
      deadline: step.timeoutMs ? start + step.timeoutMs : undefined,
      wakeAt: delay ? start : undefined,
    };
    run.receipts.push(receipt);
    return receipt;
  }
  private finish(run: FlowRun, state: NonNullable<FlowRun["ending"]>, reason?: string) {
    const cleanup = run.flow.definition.cleanup;
    for (const item of current(run)) this.abort(item);
    run.reason = reason;
    if (cleanup && !run.ending) {
      run.ending = state;
      run.current = cleanup.id;
      run.state = "running";
    } else {
      run.current = undefined;
      run.endedAt = this.store.now();
      run.state = state;
    }
  }
  stop(run: FlowRun) {
    if (run.endedAt !== undefined) return;
    this.finish(run, "stopped", "stopped");
    this.advance(run);
  }
  private abort(r: FlowReceipt) {
    if (r.childId) this.stop(this.store.read(r.childId));
    if (r.state === "sent") this.cancel(r);
    r.state = "cancelled";
    r.endedAt = this.store.now();
  }
  complete(r: FlowReceipt, result?: FlowValues, error?: string) {
    r.state = error ? "failed" : "done";
    r.result = result;
    r.error = error;
    r.endedAt = this.store.now();
  }
  private again(run: FlowRun, step: Step, r: FlowReceipt, manual = false) {
    if (!manual && (r.state !== "failed" || r.attempt > (step.retries ?? 0))) return false;
    this.newStep(run, step, r.attempt + 1, manual ? 0 : (step.intervalMs ?? 1000));
    return true;
  }
  unknown(r: FlowReceipt) {
    r.state = "unknown";
    r.error = "uncertain";
    r.deadline = undefined;
    r.wakeAt = undefined;
  }
  answer(input: Answer, folderId?: string) {
    const run = this.store.read(input.runId);
    const r = current(run).find((r) => r.token === input.token);
    if (
      !r ||
      (r.state !== "ask" && r.state !== "unknown") ||
      (r.deadline !== undefined && r.deadline <= this.store.now())
    )
      fail();
    const step = flowStep(run, r.stepId);
    if (!step) fail();
    r.author = "user";
    r.answeredAt = this.store.now();
    if (input.action === "stop") return this.stop(run);
    if (r.state === "unknown") {
      if (input.action === "retry") {
        this.complete(r, undefined, "uncertain");
        this.again(run, step, r, true);
      } else if (input.action === "done") {
        const result =
          step.kind === "ai" ? readFlowOutput(step, input.answer ?? "") : { passed: true };
        if (!result) fail("invalid_output");
        this.complete(r, result);
      } else fail();
    } else if (input.action !== "continue") fail();
    else if (step.kind === "command") {
      if (
        !folderId ||
        input.command?.projectDir !== run.flow.projectDir ||
        input.command.command !== step.command
      )
        fail("access_denied");
      r.folderId = folderId;
      r.state = "approved";
      if (input.command.remember) this.store.allow(run.flowId, step.command, folderId);
    } else if (step.kind === "ask") {
      if (step.requireAnswer && !input.answer?.trim()) fail("flow_answer_required");
      if (step.choices && !step.choices.some((c) => c.label === input.choice))
        fail("flow_answer_required");
      this.complete(r, { choice: input.choice ?? "继续", answer: input.answer ?? "" });
    } else fail();
    this.advance(run);
  }
  private tick(run: FlowRun, step: Step, r: FlowReceipt) {
    const now = this.store.now();
    if (r.endedAt !== undefined) return;
    if (step.kind !== "parallel" && r.deadline !== undefined && r.deadline <= now) {
      if (r.state === "sent" && (step.kind === "ai" || step.kind === "command")) {
        this.cancel(r);
        this.unknown(r);
        return;
      }
      if (r.childId) this.stop(this.store.read(r.childId));
      this.complete(r, undefined, "timeout");
      return;
    }
    if ((r.wakeAt ?? 0) > now) return;
    if (step.kind === "wait") {
      r.wakeAt = step.until ?? r.startedAt + (step.forMs ?? 0);
      if (r.wakeAt <= now) this.complete(r, {});
      else r.state = "sleep";
    } else if (step.kind === "ask" || step.kind === "command") {
      if (r.state === "ready") {
        const folder =
          step.kind === "command" ? this.store.allowed(run.flowId, step.command) : undefined;
        if (!dataFor(run, step)) this.complete(r, undefined, "missing_field");
        else if (folder) {
          r.folderId = folder;
          r.state = "approved";
        } else r.state = "ask";
      }
    } else if (step.kind === "branch") {
      const value = flowValue(run, step.field);
      if (value === undefined) this.complete(r, undefined, "missing_field");
      else this.complete(r, { matched: value === step.equals });
    } else if (step.kind === "call") {
      if (!r.childId) {
        const revision = run.versions[step.flowId],
          data = dataFor(run, step);
        if (!revision || !data) return this.complete(r, undefined, "missing_field");
        const child = this.store.version(step.flowId, revision);
        if (!child.enabled) return this.complete(r, undefined, "flow_disabled");
        r.childId = this.store.start(child, "call", r.token, data, { parent: run }).runId;
        r.state = "sleep";
      } else {
        const child = this.store.read(r.childId);
        if (child.endedAt !== undefined) {
          const last = child.receipts.findLast(
            (item) => item.result && item.stepId !== child.flow.definition.cleanup?.id,
          );
          this.complete(
            r,
            { value: JSON.stringify(last?.result ?? {}) },
            child.state === "done" ? undefined : "child_failed",
          );
        }
      }
    } else if (step.kind === "signal") {
      const row = this.store.db
        .prepare(
          "SELECT id,value FROM signals WHERE flow=? AND (run=? OR run IS NULL) AND channel=? AND expires>? ORDER BY id LIMIT 1",
        )
        .get(run.flowId, run.runId, step.channel, now);
      if (row) {
        this.store.db.prepare("DELETE FROM signals WHERE id=?").run(row.id ?? null);
        this.complete(r, { value: String(row.value) });
      } else r.state = "sleep";
    } else if (step.kind === "remember") {
      const value = step.value ? flowValue(run, step.value) : undefined;
      if (step.value && value === undefined) return this.complete(r, undefined, "missing_field");
      if (value !== undefined)
        this.store.db
          .prepare("INSERT OR REPLACE INTO memory VALUES (?,?,?)")
          .run(run.flowId, step.key, JSON.stringify(value));
      const row = this.store.db
        .prepare("SELECT value FROM memory WHERE flow=? AND name=?")
        .get(run.flowId, step.key);
      this.complete(r, { value: row ? JSON.parse(String(row.value)) : null });
    } else if (step.kind === "parallel") {
      // A group timeout must not leave work running behind the next step. An
      // outstanding write still needs a human decision, even after the timeout.
      const expired = r.deadline !== undefined && r.deadline <= now;
      if (expired) r.deadline = undefined;
      const start = run.receipts.indexOf(r);
      const items = step.actions.map((action) => {
        const prev = run.receipts.findLast((x) => x.stepId === action.id);
        const item =
          prev && (prev.state === "done" || run.receipts.indexOf(prev) > start)
            ? prev
            : this.newStep(run, action);
        if (expired && item.endedAt === undefined && item.state !== "unknown") item.deadline = now;
        this.tick(run, action, item);
        const canRetry = !step.timeoutMs || now < r.startedAt + step.timeoutMs;
        return canRetry && this.again(run, action, item) ? undefined : item;
      });
      if (items.every((item) => item?.endedAt !== undefined))
        this.complete(r, {}, items.find((item) => item?.error)?.error);
    }
  }
  // Called only inside the transaction recording the receipt. Never do I/O in this loop.
  advance(run: FlowRun) {
    while (run.current) {
      const step = flowStep(run, run.current);
      if (!step) fail();
      const r = run.receipts.findLast((x) => x.stepId === step.id) ?? this.newStep(run, step);
      if (step.kind === "finish") {
        this.complete(r, {});
        this.finish(run, step.skip ? "skipped" : "done", step.reason);
        continue;
      }
      this.tick(run, step, r);
      if (r.endedAt === undefined || this.again(run, step, r)) {
        run.state = current(run).some((x) => ["ask", "unknown", "sleep"].includes(x.state))
          ? "waiting"
          : "running";
        break;
      }
      if (run.ending || step === run.flow.definition.cleanup) {
        this.finish(
          run,
          r.error ? "failed" : (run.ending ?? "done"),
          r.error ? "cleanup_failed" : run.reason,
        );
        continue;
      }
      const steps = run.flow.definition.steps;
      const next = r.error
        ? "onFailure" in step
          ? step.onFailure
          : undefined
        : step.kind === "branch"
          ? r.result?.matched
            ? step.yes
            : step.no
          : (("next" in step ? step.next : undefined) ?? steps[steps.indexOf(step) + 1]?.id);
      if (next && next !== "end") run.current = next;
      else if (r.error && !next) this.finish(run, "failed", r.error);
      else this.finish(run, "done");
    }
    this.store.put(run);
  }
}

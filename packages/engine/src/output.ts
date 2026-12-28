import type { Query, Response } from "@olivercode/contracts";

const limit = 32768;
export class OutputTails {
  private readonly tails = new Map<
    string,
    { revision: number; tail: string; truncated: boolean }
  >();
  private revision = 0;
  push(taskId: string, turnId: string, toolCallId: string, text: string, append = false) {
    const key = JSON.stringify([taskId, turnId, toolCallId]);
    const old = append ? this.tails.get(key) : undefined;
    const combined = (old?.tail ?? "") + text.slice(-limit);
    const tail = combined.slice(-limit).replace(/^[\uDC00-\uDFFF]/, "");
    this.tails.delete(key);
    this.tails.set(key, {
      revision: ++this.revision,
      tail,
      truncated: !!old?.truncated || text.length > limit || combined.length > limit,
    });
    if (this.tails.size > 64) this.tails.delete(this.tails.keys().next().value ?? "");
  }
  read({ taskId, turnId, toolCallId, revision }: Extract<Query, { type: "output" }>): Response {
    const value = this.tails.get(JSON.stringify([taskId, turnId, toolCallId]));
    return value && revision !== value.revision
      ? { type: "output", ...value }
      : { type: "output", revision: value?.revision ?? 0 };
  }
}

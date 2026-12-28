import { randomUUID } from "node:crypto";
import { ServiceError } from "@olivercode/contracts";
import type { Call, Push } from "../wire.ts";

type Dispatch = (call: Call) => Promise<unknown>;
type Session = { local: string; id: string; dispatch: Dispatch };

// Voice services have one recorder and one player across the whole app.
// Allocate host ids here so matching renderer ids never grant cross-window access.
export class WindowVoice {
  private recorder?: Session;
  private player?: Session;
  private clips = new Set<string>();
  push(push: Push) {
    const event = push.event as { type: string; sessionId: string };
    if (event.type === "model") return push;
    if (this.recorder && this.recorder.id === event.sessionId)
      return { ...push, event: { ...event, sessionId: this.recorder.local } };
  }
  close() {
    for (const [session, method] of [
      [this.recorder, "cancel"],
      [this.player, "cancelSynthesis"],
    ] as const) {
      if (session)
        void session
          .dispatch({ service: "speech", method, input: { sessionId: session.id } })
          .catch(() => {});
    }
    this.recorder = this.player = undefined;
    this.clips.clear();
  }
  async call(call: Call, dispatch: Dispatch, taskId: string) {
    const { method } = call;
    const input = call.input as {
      taskId?: string;
      sessionId: string;
      trial?: boolean;
      clipId: string;
    };
    if (method === "status" || method === "prepareOnline") return dispatch(call);
    if (
      ["listen", "attach", "erase", "saveCopy"].includes(method) &&
      this.clips.has(input.clipId)
    ) {
      const result = await dispatch(call);
      if (method === "erase") this.clips.delete(input.clipId);
      return result;
    }
    if (!input.sessionId || input.trial || (input.taskId && input.taskId !== taskId))
      throw new ServiceError("access_denied");
    const key = method === "synthesize" || method === "cancelSynthesis" ? "player" : "recorder";
    if (method === "start" || method === "synthesize") {
      if (this[key]) throw new ServiceError("speech_busy");
      this[key] = { local: input.sessionId, id: randomUUID(), dispatch };
    } else if (!["cancelSynthesis", "push", "finish", "cancel"].includes(method)) {
      throw new ServiceError("access_denied");
    }
    const session = this[key];
    if (!session || session.local !== input.sessionId) throw new ServiceError("access_denied");
    const scoped = { ...input, sessionId: session.id, ...(method === "start" && { taskId }) };
    let retain = false;
    try {
      const result = await dispatch({ ...call, input: scoped });
      if (method === "finish") {
        const clip = (result as { recording?: { clipId: string } }).recording;
        if (clip) this.clips.add(clip.clipId);
      }
      retain = method === "start" || method === "push";
      return result;
    } finally {
      if (!retain && this[key] === session) this[key] = undefined;
    }
  }
}

import type { Answer, AppClient, EngineEvent } from "@olivercode/contracts";
import { DraftStore } from "../../composer/draft.ts";

export class QuestionDrafts {
  private items = new Map<string, { taskId: string; draft: DraftStore; values?: Answer }>();
  private client: AppClient;
  constructor(client: AppClient) {
    this.client = client;
    client.engine.subscribe((e) => this.onEvent(e));
  }
  onEvent(e: EngineEvent) {
    if (e.type === "task_deleted") {
      for (const [key, record] of this.items) if (record.taskId === e.taskId) this.drop(key);
    } else if (e.type === "entries_removed") {
      for (const id of e.entryIds) this.drop(id);
    } else if (
      e.type === "entry" &&
      e.entry.kind === "question" &&
      e.entry.question.status !== "pending"
    )
      this.drop(e.entry.entryId);
  }
  private drop(id: string) {
    this.items.get(id)?.draft.retire();
    this.items.delete(id);
  }
  get(taskId: string, id: string) {
    let item = this.items.get(id);
    if (!item) {
      item = { taskId, draft: new DraftStore(this.client, taskId, false, id) };
      this.items.set(id, item);
    }
    return item;
  }
}
const stores = new WeakMap<AppClient, QuestionDrafts>();
export function answerDraft(client: AppClient, taskId: string, entryId: string) {
  let store = stores.get(client);
  if (!store) {
    store = new QuestionDrafts(client);
    stores.set(client, store);
  }
  return store.get(taskId, entryId);
}

export function forgetQuestions(client: AppClient, taskId: string) {
  stores.get(client)?.onEvent({ type: "task_deleted", taskId, seq: 0, at: 0 });
}

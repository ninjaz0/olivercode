// A small engine in memory. It answers with the same shapes and events as the real one.
import {
  type EngineEvent,
  type EnginePort,
  Entry,
  Project,
  type Request,
  type Response,
  Task,
  Turn,
} from "@olivercode/contracts";

type Distribute<T> = T extends unknown ? Omit<T, "seq" | "at"> : never;
type NewEvent = Distribute<EngineEvent>;
const minute = 60_000;
const start = Date.now();
function task(taskId: string, folder: string, agentId: string, title: string, more: object) {
  return Task.parse({
    taskId,
    projectDir: `D:\\${folder}`,
    workDir: `D:\\${folder}`,
    title,
    agentId,
    turnId: `${taskId}-1`,
    createdAt: start - 20 * minute,
    updatedAt: start - 2 * minute,
    quota: { kind: "unknown" },
    ...more,
  });
}
export class MockEngine implements EnginePort {
  protected seq = 0;
  protected readonly events: EngineEvent[] = [];
  protected readonly listeners = new Set<(event: EngineEvent) => void>();
  protected readonly tasks = new Map<string, Task>();
  protected readonly turns = new Map<string, Turn[]>();
  protected readonly entries = new Map<string, Entry[]>();
  constructor() {
    this.add(
      task("form", "咖啡店网站", "codex", "给首页加一个预约表单", { state: "running" }),
      [
        { kind: "message", role: "user", text: "给首页加一个预约表单，要能选日期和人数" },
        { kind: "message", role: "assistant", text: "我先看一下首页现在的结构。" },
        {
          kind: "tool",
          toolCallId: "read-1",
          toolKind: "read",
          title: "首页.html",
          status: "completed",
          paths: ["首页.html"],
          startedAt: start - 2 * minute,
          endedAt: start - 2 * minute + 200,
        },
      ],
      [
        { content: "看懂首页现在的结构", status: "completed", priority: "medium" },
        { content: "加日期和人数两个选项", status: "in_progress", priority: "medium" },
        { content: "打开网页检查一遍", status: "pending", priority: "medium" },
      ],
    );
    this.add(
      task("inv", "发票", "claude", "整理 11 月的发票", {
        state: "awaiting_approval",
        unread: true,
      }),
      [
        { kind: "message", role: "user", text: "把 11 月的发票按公司分好文件夹，重复的删掉" },
        {
          kind: "approval",
          approval: {
            requestId: "inv-q",
            title: "删除 3 个文件",
            toolKind: "delete",
            command: 'Remove-Item "重复\\*.pdf"',
            paths: ["重复/发票-0113.pdf", "重复/发票-0208.pdf", "重复/发票-0341.pdf"],
            detailsMissing: false,
            status: "pending",
            options: [
              { optionId: "once", name: "Allow once", kind: "allow_once" },
              { optionId: "always", name: "Always allow", kind: "allow_always" },
              { optionId: "no", name: "Reject", kind: "reject_once" },
            ],
          },
        },
      ],
    );
    this.add(task("ppt", "周报", "claude", "把周报做成演示文稿", { state: "awaiting_answer" }), [
      { kind: "message", role: "user", text: "把这周的周报做成演示文稿，周五开会用" },
      {
        kind: "question",
        question: {
          requestId: "ppt-q",
          message: "用哪种风格？",
          status: "pending",
          schema: {
            type: "object",
            properties: { style: { type: "string", enum: ["简洁", "正式", "活泼"] } },
            required: ["style"],
          },
        },
      },
    ]);
    this.add(
      task("done", "咖啡店网站", "codex", "把价目表换成新版", { state: "completed", unread: true }),
      [
        { kind: "message", role: "user", text: "把价目表换成新版，图在附件里" },
        { kind: "message", role: "assistant", text: "新版价目表已经放上首页了。" },
      ],
    );
  }
  private add(value: Task, entries: object[], steps?: Turn["steps"]) {
    const { taskId, turnId } = value;
    this.tasks.set(taskId, value);
    this.turns.set(taskId, [
      Turn.parse({
        taskId,
        turnId,
        state: value.state,
        startedAt: start - 3 * minute,
        endedAt: value.state === "completed" ? start - minute : undefined,
        undone: false,
        skipped: [],
        steps,
      }),
    ]);
    this.entries.set(
      taskId,
      entries.map((e, i) =>
        Entry.parse({
          ...e,
          taskId,
          turnId,
          entryId: `${taskId}-${i}`,
          at: start - 3 * minute + i,
        }),
      ),
    );
  }
  subscribe(listener: (event: EngineEvent) => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  protected publish(event: NewEvent) {
    const full = { ...event, seq: ++this.seq, at: Date.now() } as EngineEvent;
    this.events.push(full);
    for (const l of this.listeners) l(structuredClone(full));
  }
  async request(message: Request): Promise<Response> {
    switch (message.type) {
      case "tasks":
        return { type: "tasks", tasks: [...this.tasks.values()] };
      case "conversation": {
        const value = this.tasks.get(message.taskId);
        if (!value) throw new Error("not_found");
        return {
          type: "conversation",
          task: value,
          turns: this.turns.get(message.taskId) ?? [],
          entries: this.entries.get(message.taskId) ?? [],
          queue: [],
        };
      }
      case "events":
        return {
          type: "events",
          events: this.events.filter((e) => e.seq > message.after).slice(0, message.limit ?? 500),
          resetRequired: false,
          latestSeq: this.seq,
        };
      case "projects":
        return {
          type: "projects",
          projects: [...new Set([...this.tasks.values()].map((t) => t.projectDir))].map((d) =>
            Project.parse({ projectDir: d, trusted: true, recoveryPending: false }),
          ),
        };
      case "groups":
        return { type: "groups", groups: [] };
      case "agents":
        return { type: "agents", agents: [] };
      case "pin":
      case "rename":
      case "mark_read": {
        const old = this.tasks.get(message.taskId);
        if (!old) throw new Error("not_found");
        const value = {
          ...old,
          ...(message.type === "pin" && { pinned: message.pinned }),
          ...(message.type === "rename" && { title: message.title }),
          ...(message.type === "mark_read" && { unread: message.unread }),
        };
        this.tasks.set(value.taskId, value);
        this.publish({ type: "task", task: value });
        return { type: "receipt", commandId: message.commandId, status: "done" };
      }
      default:
        throw new Error(`mock_missing: ${message.type}`);
    }
  }
}

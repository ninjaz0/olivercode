import {
  type AppClient,
  type Conversation,
  Entry,
  Task,
  type ToolGrant,
  Turn,
} from "@olivercode/contracts";

export function helperScenes(
  scene: string,
  items: Map<string, Conversation>,
  copy: (dir: string) => Pick<Task, "workDir" | "workspace">,
) {
  const form = items.get("form");
  if (scene === "secret" && form) {
    const { taskId, turnId } = form.task;
    form.task.secret = {
      taskId,
      turnId,
      requestId: "sms",
      service: "短信平台",
      purpose: "给预约的客人发送确认短信",
      field: "API Key",
      expiresAt: Date.now() + 300000,
    };
    form.task.state = "awaiting_answer";
    const turn = form.turns.at(-1);
    if (turn) turn.state = form.task.state;
  }
  const parent = items.get("team")?.task;
  const approval = scene === "helper-board" || scene === "helper-approval";
  if (!parent || (!approval && !["team", "tsub"].includes(scene))) return;
  parent.workDir = parent.projectDir;
  parent.workspace = { kind: "folder" };
  for (const [taskId, title, agentId, modelId, label, text, seconds] of [
    [
      "links",
      "找坏链接",
      "codex",
      "GPT-6.1 Sol",
      "查了 48 个，坏了 2 个",
      "「加盟」和「旧菜单」打不开，我再试一次。",
      72,
    ],
    [
      "words",
      "找错别字",
      "claude",
      "Haiku 5.5",
      "读了 11 个网页",
      "「预定」应为「预订」，共 3 处。",
      41,
    ],
    [
      "mobile",
      "看手机上的排版",
      "anti",
      "Gemini 4 Neon",
      "看到第 6 页",
      "用手机大小打开了 6 页，截了 6 张图。",
      58,
    ],
  ] as const) {
    const done = taskId === "words";
    const turnId = `${taskId}-1`,
      at = Date.now() - seconds * 1000;
    const task = Task.parse({
      ...parent,
      ...copy(parent.projectDir),
      taskId,
      title,
      turnId,
      agentId,
      modelId,
      groupId: undefined,
      batchId: undefined,
      sideOf: undefined,
      goal: undefined,
      createdAt: at,
      startedAt: at,
      state: done ? "completed" : "running",
      endedAt: done ? Date.now() : undefined,
      progress: { current: done ? 1 : 0, total: 1, label },
      delegate: {
        parentTaskId: parent.taskId,
        parentTurnId: parent.turnId,
        requestId: taskId,
        depth: 1,
        rootTaskId: parent.taskId,
        copy: true,
      },
    });
    const turn = Turn.parse({
      taskId,
      turnId,
      state: task.state,
      startedAt: at,
      endedAt: task.endedAt,
      skipped: [],
      undone: false,
    });
    const entries = [
      Entry.parse({
        taskId,
        turnId,
        entryId: `${taskId}-read`,
        at,
        kind: "tool",
        toolCallId: "read",
        title: label,
        status: "completed",
      }),
      Entry.parse({
        taskId,
        turnId,
        entryId: `${taskId}-msg`,
        at: at + 20000,
        kind: "message",
        role: "assistant",
        text,
      }),
    ];
    if (approval && taskId === "mobile") {
      task.state = turn.state = "awaiting_approval";
      task.pending = "调整手机上的菜单间距";
      entries.push(
        Entry.parse({
          taskId,
          turnId,
          entryId: "mobile-approval",
          at: at + 24000,
          kind: "approval",
          approval: {
            title: task.pending,
            toolKind: "edit",
            requestId: "mobile-edit",
            status: "pending",
            paths: ["菜单.css"],
            detailsMissing: false,
            diffs: [{ path: "菜单.css", oldText: "gap: 2px", newText: "gap: 8px" }],
            options: [
              { optionId: "yes", name: "这次允许", kind: "allow_once" },
              { optionId: "no", name: "不允许", kind: "reject_once" },
            ],
          },
        }),
      );
    }
    items.set(taskId, { task, turns: [turn], entries, queue: [] });
  }
}
export function helpersMock(
  finish: (taskId: string, turnId: string, requestId: string, ok: boolean) => void,
): Pick<AppClient, "delegates" | "secrets"> {
  let grants: ToolGrant[] = [
    {
      grantId: "demo",
      projectDir: "D:\\项目\\咖啡店网站",
      tool: "delegate",
      agentId: "claude",
      targetAgentId: "codex",
      modelId: "GPT-6.1 Sol",
      copy: true,
      createdAt: Date.now(),
    },
  ];
  const listeners = new Set<(event: { type: "changed" }) => void>();
  return {
    delegates: {
      grants: async () => structuredClone(grants),
      revoke: async ({ grantId }) => {
        grants = grants.filter((row) => row.grantId !== grantId);
        for (const fn of listeners) fn({ type: "changed" });
        return { ok: true };
      },
      subscribe: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
    secrets: {
      submit: async ({ taskId, turnId, requestId }) => {
        finish(taskId, turnId, requestId, true);
        return { ok: true };
      },
      submitReference: async ({ taskId, turnId, requestId }) => {
        finish(taskId, turnId, requestId, true);
        return { ok: true };
      },
      decline: async ({ taskId, turnId, requestId }) => {
        finish(taskId, turnId, requestId, false);
        return { ok: true };
      },
      subscribe: () => () => {},
    },
  };
}

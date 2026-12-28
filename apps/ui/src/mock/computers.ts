import {
  type AppClient,
  type Computer,
  type RemoteEntry,
  remoteFeatures,
  ServiceError,
} from "@olivercode/contracts";

export function mockComputers(params: URLSearchParams): AppClient["computers"] {
  const listeners = new Set<() => void>();
  const controller = params.has("controller");
  let theme: "system" | "dark" | "light" = "system";
  let automatic = true;
  let nextController = controller;
  const newPeer = (name: string, online: boolean): Computer => ({
    name,
    hostId: online
      ? "a47101cc-bc92-4872-9c3c-1feacbad6c73"
      : "3a550fea-c62e-4235-ab37-79970a6b66f3",
    icon: online ? "desktop" : "server",
    pinned: online,
    routes: [
      { origin: "https://office.example.invalid" },
      { origin: "https://home.example.invalid" },
    ],
    status: online ? "online" : "offline",
    lastSeen: Date.now() - (online ? 0 : 830000),
    temporary: false,
    features: remoteFeatures,
    traceId: crypto.randomUUID(),
    grant: {
      kind: "computer",
      name: "我的笔记本",
      permissions: [
        "details",
        "progress",
        "compose",
        "respond",
        "terminal",
        "transfer",
        "download",
        "preferences",
      ],
      screens: ["report"],
      revision: 1,
      pairedAt: 1,
      lastUsed: 1,
      deviceId: crypto.randomUUID(),
    },
    via: online ? 0 : undefined,
    tasks: [
      {
        taskId: "report",
        turnId: "one",
        title: online ? "整理本周订单，生成一份月报" : "核对上周入库单",
        state: online ? "awaiting_approval" : "completed",
        updatedAt: Date.now() - (online ? 0 : 830000),
        agentId: "Codex",
        projectName: "订单汇总",
        groupName: "每周报表",
      },
    ],
  });
  const peers =
    params.has("computers") || controller
      ? [newPeer("家里的台式机", true), newPeer("工作室", false)]
      : [];
  const entries: RemoteEntry[] = [
    {
      entryId: "e",
      turnId: "one",
      at: 1,
      kind: "message",
      role: "user",
      text: "把本周的订单整理好，按日期汇总实收金额。",
    },
    {
      entryId: "f",
      turnId: "one",
      at: 2,
      kind: "message",
      role: "assistant",
      text: "已核对 126 笔订单，退款另列。准备把结果放进月报。",
    },
    {
      entryId: "g",
      turnId: "one",
      at: 3,
      kind: "approval",
      requestId: "card",
      title: "写入「本周订单.md」？",
      status: "pending",
      paths: [],
      detailsMissing: false,
      diffs: [{ path: "本周订单.md", newText: "本周订单 126 笔，退款 2 笔。" }],
      options: [
        { optionId: "reject", name: "拒绝", kind: "reject_once" },
        { optionId: "allow", name: "允许一次", kind: "allow_once" },
      ],
    },
  ];
  function find(id: string) {
    const p = peers.find((p) => p.hostId === id);
    if (!p) throw new ServiceError("offline");
    return p;
  }
  const emit = () => {
    for (const l of listeners) l();
    return { ok: true } as const;
  };
  return {
    subscribe(listener) {
      const fn = () => listener({ type: "changed" });
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async checked() {
      return emit();
    },
    async download() {
      return { saved: true };
    },
    async movePlan() {
      return {
        planId: crypto.randomUUID(),
        title: "把价目表换成新版",
        summary: "已按图片更新咖啡店首页的五款饮品价格。下一步核对手冲价格，检查手机端的单列布局。",
        agentId: "Codex",
        agents: [{ agentId: "Codex", name: "Codex" }],
        git: true,
        files: ["首页.html", "脚本/价目.js", "样式/手机.css", "说明.md"].map((path, i) => ({
          path,
          size: 1203 * (i + 1),
          hash: "0".repeat(64),
          executable: false,
        })),
        skipped: [".env", "node_modules", ".git"],
      };
    },
    async pause() {
      return { ok: true };
    },
    async reconcile() {
      return {};
    },
    async moveStart() {
      const p = peers[0];
      if (!p?.grant) throw new Error();
      return {
        hostId: p.hostId,
        deviceId: p.grant.deviceId,
        moveId: "0".repeat(64),
        name: p.name,
        targetId: "report",
      };
    },
    async automatic({ enabled }) {
      automatic = enabled;
      return emit();
    },
    async overview() {
      return structuredClone({ automatic, controller, nextController, computers: peers });
    },
    async controller({ enabled }) {
      nextController = enabled;
      return emit();
    },
    async connect() {
      const p = newPeer("家里的台式机", true);
      p.hostId = crypto.randomUUID();
      p.status = "pending";
      p.tasks = [];
      p.digits = "4821";
      peers.push(p);
      emit();
      return p;
    },
    async edit(input) {
      Object.assign(find(input.hostId), input);
      return emit();
    },
    async refresh({ hostId }) {
      const p = find(hostId);
      p.status = "online";
      emit();
      return p;
    },
    async forget({ hostId }) {
      peers.splice(peers.indexOf(find(hostId)), 1);
      emit();
      return { revoked: true };
    },
    async visit({ hostId, call }) {
      const peer = find(hostId),
        task = peer.tasks[0];
      if (!task || peer.status !== "online") throw new ServiceError("offline");
      if (call.type === "preferences") {
        theme = call.change?.theme ?? theme;
        return { type: "preferences", theme };
      }
      if (call.type === "terminal")
        return {
          type: "terminal",
          terminals: [
            {
              title: "整理订单",
              data: "$ pnpm report\\n已核对 126 笔订单\\n正在写入周报…".replaceAll("\\n", "\n"),
              running: true,
            },
          ],
        };
      if (call.type === "files")
        return {
          type: "files",
          items: [{ name: "本周订单.md", path: "本周订单.md", kind: "file" }],
          truncated: false,
        };
      if (call.type === "projects")
        return {
          type: "projects",
          projects: [
            {
              projectId: "e5032",
              name: "订单汇总",
              agents: [{ agentId: "Codex", name: "Codex", auto: false }],
            },
          ],
        };
      if (call.type === "capacity") return { type: "capacity", version: "one", load: 0 };
      if (call.type === "upload")
        return { type: "upload", offset: call.offset + atob(call.data ?? "").length };
      if (call.type === "create") {
        task.title = call.text;
        task.state = "running";
      }
      if (call.type === "search")
        return {
          type: "search",
          taskIds: entries.some((e) => e.kind === "message" && e.text.includes(call.text))
            ? [task.taskId]
            : [],
        };
      if (call.type === "conversation")
        return structuredClone({
          type: "conversation" as const,
          cursor: { mark: "1", hostId },
          older: false,
          entries,
          task,
        });
      if (call.type === "approve") {
        const card = entries.find((e) => e.kind === "approval");
        if (card) card.status = "answered";
        task.state = "completed";
      }
      if (call.type === "send")
        entries.push({
          entryId: crypto.randomUUID(),
          at: Date.now(),
          turnId: "one",
          kind: "message",
          role: "user",
          text: call.text,
        });
      if ("commandId" in call) {
        task.updatedAt = Date.now();
        emit();
        return { type: "receipt", commandId: call.commandId, status: "done", taskId: task.taskId };
      }
      return { type: "error", code: "unsupported" };
    },
  };
}

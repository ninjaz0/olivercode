import {
  type Change,
  Command,
  type EngineEvent,
  type EnginePort,
  type FileDiff,
  Project,
  type Receipt,
  type Request,
  type Response,
  type Skip,
  Task,
  Turn,
} from "@olivercode/contracts";
import type { Restore } from "../restore.ts";

function sample(path: string, before?: string, after?: string, oldPath?: string): FileDiff {
  const kind: Change["kind"] = oldPath
    ? "renamed"
    : before === undefined
      ? "added"
      : after === undefined
        ? "deleted"
        : "modified";
  const binary = path.endsWith(".png");
  const count = (body?: string) => body?.split("\n").length ?? 0;
  return {
    change: { path, kind, oldPath, binary, additions: count(after), deletions: count(before) },
    before,
    after,
  };
}
function examples() {
  const html = sample(
    "首页.html",
    '  <section class="menu" id="价目">\n    <h2>价目</h2>\n    <img src="图片/旧价目表.jpg" alt="价目表">\n    <p>价格以店内为准</p>\n  </section>\n  <footer>山屿路 18 号</footer>\n</body>\n</html>',
    '  <section class="menu" id="价目">\n    <h2>价目</h2>\n    <ul id="价目表"></ul>\n  </section>\n  <footer>山屿路 18 号</footer>\n  <script src="脚本/价目.js"></script>\n</body>\n</html>',
  );
  const js = sample(
    "脚本/价目.js",
    undefined,
    'const items = [\n  ["美式", 22],\n  ["拿铁", 28],\n  ["燕麦拿铁", 32],\n  ["手冲", null],\n  ["桂花乌龙", 26],\n]\n\nconst list = document.querySelector("#价目表")\nfor (const [name, price] of items) {\n  const li = document.createElement("li")\n  li.textContent = name + " " + (price ?? "请询问")\n  list.append(li)\n}',
  );
  const css = sample(
    "样式/样式.css",
    ".menu {\n  width: 960px;\n  margin: 0 auto;\n}\n\n.menu img {\n  width: 100%;\n}",
    ".menu {\n  display: grid;\n  gap: 12px;\n  padding: 24px;\n}\n\n.menu li {\n  display: flex;\n  justify-content: space-between;\n}",
  );
  const md = sample(
    "说明.md",
    "# 山屿咖啡网站\n\n价目表是图片，找设计改",
    "# 山屿咖啡网站\n\n价目改这里：脚本/价目.js",
  );
  Object.assign(html.change, { additions: 2, deletions: 2 });
  Object.assign(css.change, { additions: 6, deletions: 4 });
  Object.assign(md.change, { additions: 1, deletions: 1 });
  return [html, js, css, md];
}
function edgeCases() {
  const source = Array.from({ length: 50_000 }, (_, i) => `记录 ${i + 1}`).join("\r\n");
  const long = "x".repeat(1024 * 1024);
  return [
    sample("旧的.txt", "移除这一行"),
    sample("文档/新名.txt", "同样的内容", "同样的内容", "旧名.txt"),
    sample("图片/标志.png", "AA==", "AQ=="),
    sample("不安全\u202Egnp.js", undefined, '<img onerror="bad()">\u2066abc\u2069'),
    sample("大文件.txt", source, source.replace("记录 25000\r", "已修改 25000\r")),
    sample("长行.txt", `${long}A`, `${long}B`),
    sample("缩进.ts", "const x = 1", "const x=1"),
  ];
}

export class FixtureEngine implements EnginePort {
  readonly task = Task.parse({
    taskId: "coffee",
    turnId: "latest",
    title: "把价目表换成新版",
    agentId: "fake",
    projectDir: "D:\\咖啡店网站",
    workDir: "D:\\咖啡店网站",
    createdAt: 0,
    updatedAt: 1,
    state: "completed",
    quota: { kind: "unknown" },
  });
  readonly turn = Turn.parse({
    taskId: this.task.taskId,
    turnId: this.task.turnId,
    startedAt: 0,
    endedAt: 1,
    undone: false,
    state: "completed",
    before: "a",
    after: "b",
    skipped: [],
  });
  readonly project = Project.parse({
    projectDir: this.task.projectDir,
    trusted: true,
    recoveryPending: false,
  });
  files = examples();
  skipped: Skip[] = [{ path: "node_modules", reason: "ignored" }];
  modified = new Set(["说明.md"]);
  unavailable = new Set<string>();
  conflict: string[] = [];
  stack: string[][] = [];
  journal?: string[];
  interrupt = false;
  delayed = false;
  failRead = false;
  readonly commands: Restore[] = [];
  private readonly receipts = new Map<string, Receipt>();
  private readonly listeners = new Set<(event: EngineEvent) => void>();
  private seq = 0;
  constructor(scene = "diff") {
    if (scene === "edge") {
      this.files.push(...edgeCases());
      this.unavailable.add("不安全\u202Egnp.js");
      this.skipped.push(
        { path: "视频.mp4", reason: "too_large" },
        { path: "锁定的文件", reason: "unreadable" },
      );
      this.turn.skipped.push({ path: "外部链接", reason: "unsafe_path" });
    }
    if (scene === "empty") this.files = this.skipped = [];
    if (scene === "error") this.failRead = true;
    if (scene === "interrupt") this.interrupt = true;
    if (scene === "wait") this.delayed = true;
    if (scene === "mixed") this.turn.mayIncludeUserChanges = true;
    if (scene === "conflict") this.conflict = ["首页.html"];
    if (scene === "partial") this.stack = [["首页.html"]];
    if (scene === "undone") this.stack = [this.files.map((f) => f.change.path)];
    if (scene === "recover") {
      this.journal = ["首页.html", "脚本/价目.js"];
      this.project.recoveryPending = true;
    }
    this.sync();
  }
  subscribe(listener: (event: EngineEvent) => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  private publish(event: EngineEvent) {
    for (const listener of this.listeners) listener(structuredClone(event));
  }
  private sync() {
    this.turn.undonePaths = this.stack.flat();
    this.turn.undone = this.files.length > 0 && this.turn.undonePaths.length === this.files.length;
    this.turn.canRedo = !!this.stack.length;
    this.publish({ type: "turn", turn: this.turn, seq: ++this.seq, at: Date.now() });
    this.publish({ type: "project", ...this.project, seq: ++this.seq, at: Date.now() });
  }
  async request(message: Request): Promise<Response> {
    const changes = this.files.map((f) => f.change);
    const first = sample("第一轮.txt", undefined, "早先的改动");
    switch (message.type) {
      case "events":
        return { type: "events", events: [], latestSeq: this.seq, resetRequired: false };
      case "tasks":
        return { type: "tasks", tasks: [this.task] };
      case "projects":
        return { type: "projects", projects: [structuredClone(this.project)] };
      case "groups":
        return { type: "groups", groups: [] };
      case "agents":
        return { type: "agents", agents: [] };
      case "conversation":
        return {
          type: "conversation",
          task: this.task,
          turns: [structuredClone(this.turn)],
          entries: [],
          queue: [],
        };
      case "task_changes":
        return { type: message.type, changes: [first.change, ...changes], skipped: this.skipped };
      case "changes": {
        if (this.failRead) throw new Error("fixture_read_error");
        return { type: message.type, changes, skipped: this.skipped };
      }
      case "diff":
      case "task_diff": {
        const file = [...this.files, first].find((f) => f.change.path === message.path);
        if (!file) throw new Error("fixture_unknown_file");
        return { type: message.type, ...file };
      }
      case "undo_preview":
        if (this.project.recoveryPending || this.failRead) throw new Error("fixture_unavailable");
        return {
          type: message.type,
          requiresConfirmation: this.turn.mayIncludeUserChanges,
          files: changes.map(({ path, oldPath }) => {
            const undone = this.turn.undonePaths.includes(path);
            const reason = undone
              ? "already_undone"
              : this.unavailable.has(path)
                ? "unsafe_path"
                : undefined;
            return {
              path,
              oldPath,
              undone,
              reason,
              modified: this.modified.has(path),
              canUndo: !reason,
            };
          }),
        };
      case "undo":
      case "redo":
      case "recover":
        if (this.delayed) {
          setTimeout(() => this.restore(message), 800);
          return { type: "receipt", commandId: message.commandId, status: "accepted" };
        }
        return this.restore(message);
      default:
        throw new Error("fixture_unexpected_request");
    }
  }
  private restore(command: Restore): Receipt {
    Command.parse(command);
    const { commandId } = command;
    const prior = this.receipts.get(commandId);
    if (prior) return prior;
    this.commands.push(command);
    const finish = (status: Receipt["status"], conflicts?: string[]) => {
      const receipt: Receipt = { type: "receipt", commandId, status, conflicts };
      this.receipts.set(commandId, receipt);
      this.sync();
      this.publish({ type: "receipt", receipt, seq: ++this.seq, at: Date.now() });
      return receipt;
    };
    if (command.type === "recover") {
      if (!this.journal) return finish("failed");
      if (command.direction === "finish") this.stack.push(this.journal);
      this.journal = undefined;
      this.project.recoveryPending = false;
      return finish("done");
    }
    if (this.project.recoveryPending) return finish("failed");
    const paths = command.type === "undo" ? command.paths : this.stack.at(-1);
    if (!paths?.length) return finish("failed");
    if (
      command.type === "undo" &&
      (paths.some((p) => this.unavailable.has(p) || this.turn.undonePaths.includes(p)) ||
        (this.turn.mayIncludeUserChanges && !command.confirmMixedChanges))
    )
      return finish("failed");
    const conflicts = [
      ...new Set([
        ...this.conflict,
        ...paths.filter((p) => command.type === "undo" && this.modified.has(p)),
      ]),
    ].filter((p) => !command.overwrite?.includes(p));
    if (conflicts.length) return finish("conflict", conflicts);
    this.conflict = [];
    if (this.interrupt && command.type === "undo") {
      this.project.recoveryPending = true;
      this.journal = paths;
      return finish("interrupted");
    }
    if (command.type === "undo") this.stack.push(paths);
    else this.stack.pop();
    return finish("done");
  }
}

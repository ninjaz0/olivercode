import { contextInfo } from "@olivercode/contracts";
// Browser-only fixtures. Commands change this in-memory projection, never the host.

import {
  AgentStatus,
  AppSettings,
  type Command,
  type ConfigOption,
  type Conversation,
  type EngineCommand,
  type EngineEvent,
  type EnginePort,
  type EngineQuery,
  EngineRequest,
  Entry,
  effectiveSettings,
  type FileDiff,
  type Goal,
  type Group,
  Project,
  type PutBackRecord,
  type Query,
  type Quota,
  type Receipt,
  type Response,
  type Settings,
  type SetupAgent,
  type Step,
  Task,
  type TaskState,
  Turn,
  WorkflowQuery,
} from "@olivercode/contracts";
import { taskFailure } from "../app/status.ts";
import { maySuggest } from "../composer/history.ts";
import { inputError, tooLong } from "../composer/limits.ts";
import { exampleAnswer, sales } from "../render/sample.ts";
import { helperScenes } from "./delegates.ts";
import { mockDrafts } from "./drafts.ts";
import { mockPage } from "./pages.ts";
import { quotaCheckMock, usageMock } from "./usage.ts";

type Distribute<T> = T extends unknown ? Omit<T, "seq" | "at"> : never;
type NewEvent = Distribute<EngineEvent>;
type Agent = { status: AgentStatus; quota: Quota };
type Script = Generator<number, void>;
const minute = 60000;
const byOrder = (a: { manualOrder?: number }, b: { manualOrder?: number }) =>
  (a.manualOrder ?? Infinity) - (b.manualOrder ?? Infinity);
const revisionOf = (t: Task) => JSON.stringify([t.updatedAt, t.turnId, t.workDir, t.title]);
const id = () => crypto.randomUUID();
const active = (state: TaskState) =>
  ["running", "awaiting_approval", "awaiting_answer"].includes(state);
const busy = (state: TaskState) => active(state) || state === "queued";
const keyOf = (dir: string) =>
  /^[a-z]:[\\/]|^\\\\/i.test(dir)
    ? dir.replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase()
    : dir;
function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("not_found");
  return value;
}
function agent(agentId: string, names: string[], left?: number, weekly?: number): Agent {
  const models = names.map((name) => ({ id: name.toLowerCase().replaceAll(" ", "-"), name }));
  const configOptions: ConfigOption[] = [];
  if (models.length > 1) {
    const options = models.map(({ id: value, name }) => ({ value, name }));
    configOptions.push(
      {
        type: "select",
        id: "model",
        name: "模型",
        category: "model",
        currentValue: required(models[0]).id,
        options: agentId === "claude" ? [{ group: "claude", name: "Claude", options }] : options,
      },
      {
        type: "select",
        id: "effort",
        name: "思考",
        category: "thought_level",
        currentValue: "high",
        options: ["low", "medium", "high", "max"].map((value, i) => ({
          value,
          name: required(["低", "中", "高", "最高"][i]),
        })),
      },
    );
    if (agentId === "codex")
      configOptions.push({ type: "boolean", id: "fast", name: "快速", currentValue: false });
  }
  const status = AgentStatus.parse({
    agentId,
    installed: true,
    login: "authenticated",
    loginMethods: agentId === "claude" ? [] : [{ id: "browser", name: "在浏览器里登录" }],
    models,
    configOptions,
    capabilities: {
      resume: true,
      steer: agentId === "codex",
      fork: false,
      quota: left !== undefined,
      logout: true,
      authStatus: true,
      image: true,
      file: true,
      autoReview: agentId === "codex",
      compact: agentId !== "anti",
      plan: agentId !== "anti",
      readOnly: agentId !== "anti",
      textOnly: ["claude", "codex"].includes(agentId),
      suggestions: agentId === "claude",
    },
  });
  const quota: Quota =
    left === undefined
      ? { kind: "unknown" }
      : {
          kind: "known",
          plan: agentId === "codex" ? "Plus" : "Pro",
          pools: [
            {
              poolId: "main",
              meters: [
                {
                  meterId: "5h",
                  label: "5 小时",
                  usedPercent: 100 - left,
                  resetsAt: new Date(Date.now() + 150 * minute).toISOString(),
                },
                {
                  meterId: "week",
                  label: "本周",
                  usedPercent: 100 - required(weekly),
                  resetsAt: new Date(Date.now() + 4320 * minute).toISOString(),
                },
              ],
            },
          ],
        };
  return { status, quota };
}
function configured(options: ConfigOption[], settings: Settings) {
  const result = structuredClone(options);
  for (const [key, value] of Object.entries(settings)) {
    const option = result.find((o) => o.id === key);
    if (option?.type === "boolean" && typeof value === "boolean") option.currentValue = value;
    else if (
      option?.type === "select" &&
      typeof value === "string" &&
      option.options.some((o) =>
        Array.isArray(o.options)
          ? o.options.some((c) => c && typeof c === "object" && "value" in c && c.value === value)
          : o.value === value,
      )
    )
      option.currentValue = value;
    else throw new Error("unsupported_config");
  }
  return result;
}
function plan(labels: string[], index: number): Step[] {
  return labels.map((content, i) => ({
    content,
    priority: "medium",
    status: i < index ? "completed" : i === index ? "in_progress" : "pending",
  }));
}
function demoEnd(now: number, seconds: number) {
  const start = new Date(now);
  start.setHours(10, 19, 0, 0);
  if (+start + seconds * 1000 > now) start.setDate(start.getDate() - 1);
  return +start + seconds * 1000;
}
type DemoStep = [label: string, seconds?: number];
function seededPlan(values: DemoStep[], start: number) {
  const steps = plan(
    values.map(([label]) => label),
    values.filter(([, s]) => s != null).length,
  );
  let at = start;
  for (const [i, step] of steps.entries()) {
    if (step.status === "pending") continue;
    step.startedAt = at;
    const seconds = values[i]?.[1];
    if (seconds !== undefined) {
      at += seconds * 1000;
      step.endedAt = at;
    }
  }
  return steps;
}
function summary(files: FileDiff[]) {
  return files.reduce(
    (s, { change: c }) => ({
      files: s.files + 1,
      additions: s.additions + (c.additions ?? 0),
      deletions: s.deletions + (c.deletions ?? 0),
    }),
    { files: 0, additions: 0, deletions: 0 },
  );
}
// The prototype records context, additions and deletions with one prefix per line.
function patch(path: string, content: string, count?: number): FileDiff {
  const lines = content.split("\n").slice(0, count);
  const before = lines.filter((l) => !l.startsWith("+")).map((l) => l.slice(1));
  const after = lines.filter((l) => !l.startsWith("-")).map((l) => l.slice(1));
  return {
    change: {
      path,
      kind: before.length ? "modified" : "added",
      binary: false,
      additions: lines.length - before.length,
      deletions: lines.length - after.length,
    },
    before: before.length ? before.join("\n") : undefined,
    after: after.join("\n"),
  };
}
const formFiles: Record<string, string> = {
  "首页.html":
    ' <!doctype html>\n <html lang="zh-CN">\n <head>\n   <meta charset="utf-8">\n   <meta name="viewport" content="width=device-width">\n   <title>山屿咖啡</title>\n   <link rel="stylesheet" href="样式/样式.css">\n </head>\n <body>\n   <header>\n     <b>山屿咖啡</b>\n     <nav>\n       <a href="#价目">价目</a>\n-      <a href="#电话">电话预约</a>\n+      <a href="#预约">预约</a>\n     </nav>\n   </header>\n   <section class="hero">\n     <h1>慢慢喝一杯</h1>\n     <p>每天 9:00 到 21:00</p>\n   </section>\n   <section class="menu" id="价目">\n     <h2>价目</h2>\n     <ul id="价目表"></ul>\n   </section>\n-  <p class="call">预约请打电话</p>\n-  <p class="call">周末请提前一天</p>\n+  <form class="booking" id="预约">\n+    <h2>预约座位</h2>\n+    <label>日期\n+      <input type="date" name="date" required>\n+    </label>\n+    <label>人数\n+      <select name="people">\n+        <option>1 人</option>\n+        <option selected>2 人</option>\n+        <option>3 到 4 人</option>\n+        <option>5 到 8 人</option>\n+      </select>\n+    </label>\n+    <label>电话\n+      <input type="tel" name="phone" required>\n+    </label>\n+    <button>预约</button>\n+    <p class="tip" role="status"></p>\n+  </form>\n   <footer>山屿路 18 号</footer>\n   <script src="脚本/价目.js"></script>\n+  <script src="脚本/预约表单.js"></script>\n </body>\n </html>',
  "脚本/预约表单.js":
    '+const form = document.querySelector("#预约")\n+const tip = form.querySelector(".tip")\n+const today = new Date().toISOString().slice(0, 10)\n+\n+// 不能选过去的日子\n+form.date.min = today\n+\n+form.addEventListener("submit", async (e) => {\n+  e.preventDefault()\n+  const data = Object.fromEntries(new FormData(form))\n+\n+  if (data.date < today) {\n+    tip.textContent = "请选今天以后的日期"\n+    return\n+  }\n+\n+  form.classList.add("sending")\n+  const res = await fetch("/api/booking", {\n+    method: "POST",\n+    body: JSON.stringify(data),\n+  })\n+  form.classList.remove("sending")\n+\n+  tip.textContent = res.ok\n+    ? "约好了，到店报电话就行"\n+    : "没提交成功，请再试一次"\n+})',
  "样式/样式.css":
    " .menu {\n   display: grid;\n   gap: 12px;\n   padding: 24px;\n }\n \n-.call {\n-  padding: 16px;\n-  text-align: center;\n-  color: #8a7564;\n-}\n+.booking {\n+  display: grid;\n+  grid-template-columns: 1fr 1fr;\n+  gap: 12px;\n+  margin: 24px;\n+  padding: 20px;\n+  border-radius: 16px;\n+  background: #fff;\n+}\n+\n+.booking button {\n+  grid-column: 1 / -1;\n+  height: 44px;\n+  border-radius: 22px;\n+}\n+\n+@media (max-width: 600px) {\n+  .booking { grid-template-columns: 1fr }\n+}\n \n footer {\n   padding: 24px;\n }",
  "说明.md": " # 山屿咖啡网站\n \n 价目改这里：脚本/价目.js\n+预约表单在：脚本/预约表单.js",
};
const doneFiles: Record<string, string> = {
  "首页.html":
    '   <section class="menu" id="价目">\n     <h2>价目</h2>\n-    <img src="图片/旧价目表.jpg" alt="价目表">\n-    <p>价格以店内为准</p>\n+    <ul id="价目表"></ul>\n   </section>\n   <footer>山屿路 18 号</footer>\n+  <script src="脚本/价目.js"></script>\n </body>\n </html>',
  "脚本/价目.js":
    '+const items = [\n+  ["美式", 22],\n+  ["拿铁", 28],\n+  ["燕麦拿铁", 32],\n+  ["手冲", null],\n+  ["桂花乌龙", 26],\n+]\n+\n+const list = document.querySelector("#价目表")\n+for (const [name, price] of items) {\n+  const li = document.createElement("li")\n+  li.textContent = name + " " + (price ?? "请询问")\n+  list.append(li)\n+}',
  "样式/样式.css":
    " .menu {\n-  width: 960px;\n-  margin: 0 auto;\n+  display: grid;\n+  gap: 12px;\n+  padding: 24px;\n }\n \n-.menu img {\n-  width: 100%;\n+.menu li {\n+  display: flex;\n+  justify-content: space-between;\n }",
  "说明.md": " # 山屿咖啡网站\n \n-价目表是图片，找设计改\n+价目改这里：脚本/价目.js",
};
const bookFiles: Record<string, string> = {
  "index.html":
    '+<!doctype html>\n+<html lang="zh-CN">\n+<title>记账</title>\n+<main>\n+  <form id="add">\n+    <input name="what" placeholder="花在哪">\n+    <input name="money" type="number">\n+    <button>记一笔</button>\n+  </form>\n+  <ul id="list"></ul>\n+  <section id="month"></section>\n+</main>\n+<script src="app.js"></script>',
  "app.js":
    '+const rows = JSON.parse(localStorage.rows ?? "[]")\n+\n+function draw() {\n+  list.replaceChildren(...rows.map(toItem))\n+}\n+\n+add.addEventListener("submit", (e) => {\n+  e.preventDefault()\n+  rows.push({ ...read(add), at: Date.now() })\n+  localStorage.rows = JSON.stringify(rows)\n+  draw()\n+})\n+\n+// 按月统计\n+const byMonth = Object.groupBy(rows, (r) => month(r.at))',
  "style.css":
    "+main {\n+  max-width: 560px;\n+  margin: 40px auto;\n+}\n+\n+#list li {\n+  display: flex;\n+  justify-content: space-between;\n+}",
};

const budgetPlan = [
  "1. 加一个「本月预算」的输入框，存在这台电脑上",
  "2. 每记一笔就算一次，用到 80% 变黄，超了变红",
  "3. 按月统计里多画一条预算线",
  "4. 用三组数据检查：没超、刚好、超了",
  "",
  "不改现有的数据，旧记录都能接着用。",
].join("\n");
const menuScript = "脚本/预约表单.js";
const styleFile = "样式/样式.css";
const docs = "说明.md";
const allFiles = (source: Record<string, string>) =>
  Object.entries(source).map(([path, content]) => patch(path, content));
const note = (text: string, role: "assistant" | "user" = "assistant") => ({
  kind: "message",
  role,
  text,
});
function operation(toolKind: string, title: string, duration: number, paths: string[] = []) {
  return {
    kind: "tool",
    toolKind,
    title,
    paths,
    toolCallId: id(),
    status: "completed",
    duration,
    detailsMissing: false,
  };
}
function edit(file: FileDiff, duration?: number) {
  const {
    change: { path },
    before: oldText,
    after: newText = "",
  } = file;
  return {
    ...operation("edit", path, duration ?? 0, [path]),
    status: duration === undefined ? "in_progress" : "completed",
    diffs: [{ path, oldText, newText }],
  };
}
const makeEntry = (t: Task, data: object, at = Date.now()) =>
  Entry.parse({ entryId: id(), taskId: t.taskId, turnId: t.turnId, at, ...data });
const commands = [
  { name: "review", description: "检查改动" },
  { name: "init", description: "了解这个文件夹" },
];
const baseTurn = (t: Task) =>
  Turn.parse({
    taskId: t.taskId,
    turnId: t.turnId,
    state: t.state,
    startedAt: t.startedAt ?? t.createdAt,
    undone: false,
    skipped: [],
  });
const current = (c: Conversation) => required(c.turns.at(-1));

export class MockEngine implements EnginePort {
  copySettings?: () => AppSettings;
  private seq = 0;
  private readonly events: EngineEvent[] = [];
  private readonly listeners = new Set<(event: EngineEvent) => void>();
  private readonly conversations = new Map<string, Conversation>();
  private readonly projects = new Map<string, Project>();
  private readonly groups = new Map<string, Group>();
  private readonly agents = new Map<string, Agent>();
  private readonly receipts = new Map<string, { command: EngineCommand; receipt: Receipt }>();
  private readonly intents = new Map<string, Command>();
  private readonly files = new Map<string, FileDiff[]>();
  private readonly redos = new Map<string, string[][]>();
  private readonly jobs = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pendingLogins = new Map<string, () => void>();
  private readonly slowLogin: boolean;
  private loginError?: string;
  readonly scene: string;
  private readonly failure?: string | null;
  private readonly originals = new Map<string, Map<string, string>>();
  readonly previews = new Map<string, string>();
  private readonly records = new Map<string, PutBackRecord[]>();
  private readonly cleanedCache = new Set<string>();
  private readonly reconnected = new Set<string>();
  private readonly putBack = new Map<
    string,
    Map<string, { before?: string; written?: string }>[]
  >();
  constructor(
    scene = "",
    mac = false,
    still = false,
    options: {
      slow?: boolean;
      failure?: string | null;
      noCompact?: boolean;
      terminal?: boolean;
      external?: boolean;
      preferences?: () => AppSettings;
      writing?: (id: string, model: string) => boolean;
      suggest?: boolean;
    } = {},
  ) {
    const originalScene = scene;
    if (["tsub", "helper-board", "helper-approval"].includes(scene)) scene = "team";
    this.scene = scene;
    this.writing = options.writing;
    this.preferences = options.preferences ?? (() => AppSettings.parse({}));
    this.slowLogin = !!options.slow;
    const failure = options.failure;
    this.failure = failure;
    const taskReason =
      (scene === "failed" || scene === "board") && failure && taskFailure(failure)
        ? failure
        : undefined;
    if (
      !taskReason &&
      (failure === "timeout" || failure === "startup_timeout" || failure === "not_installed")
    )
      this.loginError = failure;
    const check = quotaCheckMock(scene);
    const limited = scene === "limit" || scene === "popswap" || !!check;
    for (const a of [
      agent("codex", ["GPT-6.3 Astra", "GPT-6.1 Sol"], limited ? 0 : 62, 81),
      agent("claude", ["Opus 5.6", "Sonnet 5.5", "Haiku 5.5"], 28, 70),
      agent("anti", ["Gemini 4 Neon"]),
    ])
      this.agents.set(a.status.agentId, a);
    const signInAgent = options.terminal ? "claude" : "anti";
    if (scene === "signin" || options.terminal)
      this.agent(signInAgent).status.login = "unauthenticated";
    if (options.external) this.agent("anti").status.loginMethods = [];
    if (taskReason === "login_timeout" || (options.terminal && scene === "welcome"))
      this.agent("codex").status.login = "unauthenticated";
    if ((this.slowLogin || this.loginError) && ["welcome", "sai", "saic"].includes(scene)) {
      this.agent("codex").status.login = "unauthenticated";
      if (scene === "welcome") this.agent("claude").status.login = "unauthenticated";
    }
    if (["empty", "boardempty", "welcome"].includes(scene)) return;
    const now = Date.now();
    const folder = (name: string) => (mac ? `/文稿/${name}` : `D:\\${name}`);
    const cafe = folder("咖啡店网站");
    for (const [groupId, name] of Object.entries({ cafe: "咖啡店改版", month: "月底收尾" }))
      this.groups.set(groupId, { groupId, name, createdAt: now - 60 * minute });
    const seed = (
      taskId: string,
      projectDir: string,
      agentId: string,
      title: string,
      state: TaskState,
      seconds: number,
      demoSteps: DemoStep[],
      log: object[],
      files: FileDiff[] = [],
      extra: Partial<Task> = {},
      percent?: number,
    ) => {
      const a = this.agent(agentId);
      const end = busy(state)
        ? undefined
        : taskId === "done"
          ? demoEnd(now, seconds)
          : now - minute;
      const startedAt = (end ?? now) - seconds * 1000;
      const steps = seededPlan(demoSteps, startedAt);
      const task = Task.parse({
        taskId,
        projectDir,
        workDir: projectDir,
        agentId,
        title,
        state,
        createdAt: startedAt,
        startedAt: state === "queued" ? undefined : startedAt,
        endedAt: end,
        updatedAt: end ?? now,
        turnId: `${taskId}-1`,
        quota: a.quota,
        commands,
        modelId: a.status.models[0]?.id,
        configOptions: a.status.configOptions,
        summary: files.length ? summary(files) : undefined,
        progress: progress(steps),
        unread: state.startsWith("awaiting") || state === "completed",
        groupId:
          projectDir === cafe ? "cafe" : ["inv", "ppt"].includes(taskId) ? "month" : undefined,
        ...extra,
      });
      const turn = baseTurn(task);
      Object.assign(turn, {
        endedAt: end,
        steps,
        reason: task.reason,
        resetsAt: task.resetsAt,
        usage: percent ? { used: percent * 2000, size: 200000 } : undefined,
        before: state === "queued" || task.backingUp ? undefined : `before-${turn.turnId}`,
        after: end ? `after-${turn.turnId}` : undefined,
      });
      if (turn.before) turn.backedUpAt = startedAt;
      if (steps.length) log.splice(1, 0, { kind: "plan", steps });
      if (turn.usage) log.push({ kind: "usage", usage: turn.usage });
      const entries = log.map((data, i) => {
        const at = startedAt + Math.floor((i * seconds * 1000) / log.length);
        const e = makeEntry(task, data, at);
        if (e.kind === "tool") {
          e.startedAt = at;
          if (!busy(state) && e.status === "in_progress") e.status = "cancelled";
          if (e.status !== "in_progress")
            e.endedAt = Math.min(end ?? now, at + Number("duration" in data ? data.duration : 0));
        }
        return e;
      });
      const c: Conversation = { task, turns: [turn], entries, queue: [] };
      this.conversations.set(taskId, c);
      this.files.set(turn.turnId, files);
      if (!this.projects.has(keyOf(projectDir)))
        this.projects.set(
          keyOf(projectDir),
          Project.parse({
            projectDir,
            trusted: true,
            recoveryPending: scene === "recover" && projectDir === cafe,
            missing: task.folderMissing,
            lastUsedAt: task.updatedAt,
            actions:
              projectDir === cafe
                ? [
                    {
                      actionId: "dev",
                      name: "启动网页",
                      command: "npm run dev",
                      openPreview: true,
                    },
                    { actionId: "test", name: "跑测试", command: "npm test" },
                  ]
                : [],
          }),
        );
      return c;
    };
    const vague = scene === "vague";
    const paths = ["0113", "0208", "0341"].map((n) => `重复/发票-${n}.pdf`);
    const invoiceFiles = Array.from({ length: 43 }, (_, i): FileDiff => {
      const oldPath =
        "发票-" +
        (["0102", "0107", "0119", "0126", "0131"][i] ?? String(i + 400).padStart(4, "0")) +
        ".pdf";
      return {
        change: {
          oldPath,
          path: (i < 3 ? "山屿咖啡/" : "青禾设计/") + oldPath,
          kind: "renamed",
          binary: true,
        },
        before: "JVBERg==",
        after: "JVBERg==",
      };
    });
    const deny = { optionId: "no", name: "不允许", kind: "reject_once" };
    const approval = {
      requestId: "inv-q",
      status: "pending",
      detailsMissing: vague,
      ...(vague
        ? {
            title: "要运行命令",
            toolKind: "execute",
            rawInput: '{ "tool": "shell", "timeout": 30000 }',
            options: [{ optionId: "once", name: "仍然允许", kind: "allow_once" }, deny],
          }
        : {
            title: "要删除 3 个文件",
            toolKind: "delete",
            command: mac ? "rm 重复/*.pdf" : 'Remove-Item "重复\\*.pdf"',
            paths,
            options: [
              deny,
              { optionId: "always", name: "这个任务都允许", kind: "allow_always" },
              { optionId: "once", name: "删除", kind: "allow_once" },
            ],
          }),
    };
    seed(
      "inv",
      folder("发票"),
      "claude",
      "整理 11 月的发票",
      "awaiting_approval",
      240,
      [
        ["读出每张发票的抬头和金额", 31],
        ["按公司分到文件夹", 72],
        ["删掉重复的"],
        ["写一张汇总表"],
      ],
      [
        note("把 11 月的发票按公司分好文件夹，重复的删掉，最后给我一张汇总表", "user"),
        operation("read", "46 张发票", 31000),
        operation("create", "8 个文件夹", 100),
        operation(
          "move",
          "43 个文件",
          600,
          invoiceFiles.map((f) => f.change.path),
        ),
        note("43 张已经按公司分好了。有 3 张和别的发票号码、金额都一样，是重复下载的。"),
        { kind: "approval", approval },
      ],
      invoiceFiles,
      { pending: approval.title, pendingUnclear: vague ? "command" : undefined },
    );
    const question = {
      requestId: "ppt-q",
      accepts: { files: true, images: true },
      message: "用哪种风格？",
      status: "pending",
      schema: {
        type: "object",
        properties: {
          style: {
            type: "string",
            oneOf: ["简洁", "正式", "活泼"].map((value, i) => ({
              const: value,
              title: value,
              description: ["白底，大标题", "带标志和页码", "有颜色和图标"][i],
            })),
          },
        },
        required: ["style"],
      },
    };
    seed(
      "ppt",
      folder("周报"),
      "claude",
      "把周报做成演示文稿",
      "awaiting_answer",
      180,
      [["看完周报和数据", 9], ["定风格"], ["做 8 页内容"], ["检查一遍"]],
      [
        note("把这周的周报做成演示文稿，周五开会用", "user"),
        operation("read", "周报.docx", 300, ["周报.docx"]),
        operation("read", "数据.xlsx", 400, ["数据.xlsx"]),
        note("内容够做 8 页左右，数据里有 3 张表可以画成图。"),
        { kind: "question", question },
      ],
      [],
      { pending: question.message },
    );
    const backup = scene === "backup";
    const formState = limited
      ? "quota_exhausted"
      : scene === "stopped"
        ? "stopped"
        : scene === "failed" || scene === "lost" || taskReason
          ? "failed"
          : "running";
    const html = patch("首页.html", required(formFiles["首页.html"]));
    const partial = patch(menuScript, required(formFiles[menuScript]), 10);
    const form = seed(
      "form",
      cafe,
      "codex",
      "给首页加一个预约表单",
      formState,
      backup ? 3 : 134,
      backup
        ? []
        : [
            ["看懂首页现在的结构", 12],
            ["加日期和人数两个选项", 48],
            ["写提交和检查"],
            ["适配手机屏幕"],
            ["打开网页检查一遍"],
          ],
      [
        note("给首页加一个预约表单，要能选日期和人数，手机上也要好看", "user"),
        note("我先看一下首页现在的结构，再把表单放在价目下面。"),
        operation("search", "3 个相关文件", 400, ["首页.html", "脚本/价目.js", styleFile]),
        operation("read", "首页.html", 200, ["首页.html"]),
        operation("read", styleFile, 200, [styleFile]),
        edit(html, 8600),
        note(
          "页面用的是普通网页写法，没有额外的框架，表单也照着写。日期、人数、电话都加进 `首页.html` 了，接着写提交和检查。",
        ),
        edit(partial),
      ].slice(0, backup ? 1 : undefined),
      backup ? [] : [html, partial],
      {
        backingUp: backup || undefined,
        reason: taskReason,
        ...(taskReason === "context_exhausted" && !options.noCompact
          ? {
              sessionId: "form-session",
              commands: [...commands, { name: "compact", description: "" }],
            }
          : {}),
        folderMissing: scene === "lost",
        resetsAt: limited ? new Date(now + (check ? -2 : 150) * minute).toISOString() : undefined,
        ...check,
      },
      backup ? 2 : 38,
    );
    if (scene === "recording") {
      for (const step of current(form).steps ?? []) step.status = "completed";
      for (const entry of form.entries)
        if (entry.kind === "tool" && entry.status === "in_progress") entry.status = "completed";
      Object.assign(form.task, { recording: true, endedAt: now - 5000, progress: undefined });
      Object.assign(current(form), { agentEndedAt: form.task.endedAt, endedAt: form.task.endedAt });
    }
    if (scene === "copying") {
      Object.assign(form.task, this.copy(cafe, {}), {
        state: "queued",
        startedAt: undefined,
        progress: undefined,
        summary: undefined,
      });
      Object.assign(current(form), {
        state: "queued",
        before: undefined,
        backedUpAt: undefined,
        steps: [],
      });
      form.entries.splice(1);
    }
    for (const reason of ["timeout", "too_large", "user", "repeated"] as const) {
      if (scene !== `backup-${reason.replace("_", "-")}`) continue;
      form.task.backupSkipped = reason;
      Object.assign(current(form), {
        noBackup: true,
        backupSkipped: reason,
        before: undefined,
        backedUpAt: undefined,
      });
    }
    if (scene === "steer")
      form.queue.push({
        taskId: "form",
        queueId: "color",
        text: "按钮用咖啡色",
        when: "next_step",
        at: now,
        paused: false,
      });
    const book = allFiles(bookFiles);
    const bookTask = seed(
      "book",
      folder("记账"),
      scene === "signin" ? signInAgent : "anti",
      "写一个记账小工具",
      scene === "paused" ? "interrupted" : scene === "signin" ? "login_required" : "running",
      400,
      [
        ["定页面和数据怎么存", 20],
        ["记一笔", 100],
        ["列表和删除", 125],
        ["按月统计"],
        ["导出表格"],
        ["检查一遍"],
      ],
      [
        note("帮我写一个记账的小工具，能按月看花了多少钱", "user"),
        ...book.map((f, i) => edit(f, [6200, 9800, 4000][i])),
        operation("web", "能记一笔，刷新后还在", 2100),
        note("记一笔和列表已经能用了，接下来做按月统计。"),
        edit(required(book[1])),
      ],
      book,
      {},
      21,
    );
    if (scene === "paused") current(bookTask).mayIncludeUserChanges = true;
    seed(
      "menu",
      cafe,
      "codex",
      "修好手机上的菜单",
      "queued",
      60,
      [],
      [note("手机上点菜单没反应，修一下", "user")],
      [],
      { waitingFor: "form" },
    );
    if (scene === "math")
      seed("math", cafe, "codex", "核对均价", "completed", 15, [], exampleAnswer());
    if (scene === "toolapp")
      seed(
        "toolapp",
        cafe,
        "codex",
        "找一家能订的咖啡店",
        new URLSearchParams(location.search).has("ended") ? "completed" : "running",
        3,
        [],
        [
          note("帮我找家下午能订两人座的咖啡店。", "user"),
          { ...note("河畔咖啡 · 今天下午三点有靠窗双人座"), appRef: crypto.randomUUID() },
        ],
      );
    if (scene === "html")
      seed("sales", cafe, "codex", "看看这个月哪些饮品卖得好", "completed", 48, [], sales());
    const multiRepos =
      typeof location !== "undefined" && new URLSearchParams(location.search).has("multiRepo");
    const changes = allFiles(
      multiRepos
        ? {
            "前台/商品卡片.tsx":
              " const price = product.price;\n-<span>{price}</span>\n+<span>{member ? product.memberPrice : price}</span>",
            "前台/价格.css": "+.member-price { font-weight: 600; }",
            "后台/商品.ts": " return {\n   price,\n+  memberPrice: prices.member,\n };",
            "后台/商品.test.ts": "+expect(product.memberPrice).toBe(18);",
          }
        : doneFiles,
    );
    const done = seed(
      "done",
      cafe,
      "codex",
      multiRepos ? "前台和后台都加上会员价" : "把价目表换成新版",
      "completed",
      312,
      multiRepos
        ? [
            ["核对商品价格", 24],
            ["返回会员价", 110],
            ["更新前台", 126],
            ["检查两种价格", 52],
          ]
        : [
            ["认出图片里的价格", 24],
            ["把价目写进网页", 110],
            ["改成手机也能看", 126],
            ["打开网页检查一遍", 52],
          ],
      multiRepos
        ? [
            note("给前台和后台都加上会员价，普通用户还是看原价。", "user"),
            ...changes.map((f) => edit(f, 900)),
            note("后台现在会返回会员价。前台识别到会员时显示专享价格，其他人仍然看到原价。"),
          ]
        : [
            {
              ...note("把价目表换成新版，图在附件里", "user"),
              attachments: [{ type: "file", path: "图片/价目表.png" }],
            },
            operation("image", "图片/价目表.png", 1800, ["图片/价目表.png"]),
            ...changes.map((f, i) => edit(f, [7400, 5100, 4700, 900][i])),
            operation("web", "电脑和手机大小都正常", 3200),
            note(
              "新版价目表已经放上首页了：\n\n- 5 种饮品的名字和价格都按图片更新了\n- 手机上改成一列显示，不用左右滑\n- 「手冲」图片里没写价格，先写了「请询问」",
            ),
          ],
      changes,
      {},
      24,
    );
    if (
      ["batch", "batchd", "batchs", "cpdone", "cpback", "cpok", "s_wt", "multi", "wtp"].includes(
        scene,
      )
    ) {
      Object.assign(form.task, this.copy(cafe, {}, "seed"));
      if (scene.startsWith("batch")) {
        const winter = (
          taskId: string,
          agentId: string,
          seconds: number,
          text: string,
          stats: [string, number, number][],
        ) => {
          const title =
            failure === "untrusted"
              ? "<img src=x onerror=alert(1)>\u202e.txt"
              : "给首页换一套圣诞配色";
          const files = stats.map(([path, additions, deletions], i) => {
            if (i === 0 && failure === "untrusted") path = title;
            const file = patch(path, `${deletions ? "-原配色\n" : ""}+${text.split("\n")[0]}`);
            Object.assign(file.change, { additions, deletions });
            return file;
          });
          const waiting = agentId === "claude" ? failure : undefined;
          const state =
            waiting === "approval"
              ? "awaiting_approval"
              : waiting === "question"
                ? "awaiting_answer"
                : waiting === "failed" || waiting === "stopped" || waiting === "running"
                  ? waiting
                  : "completed";
          const decision =
            waiting === "plan"
              ? { kind: "plan", entryId: "winter-plan", steps: [], markdown: text }
              : waiting === "approval"
                ? {
                    kind: "approval",
                    approval: {
                      ...approval,
                      requestId: "winter-approval",
                      title: "要改样式文件",
                      toolKind: "edit",
                      command: undefined,
                      paths: ["样式/样式.css"],
                      options: [deny, { optionId: "once", kind: "allow_once", name: "允许一次" }],
                    },
                  }
                : waiting === "question"
                  ? { kind: "question", question: { ...question, requestId: "winter-question" } }
                  : undefined;
          const item = seed(
            taskId,
            cafe,
            agentId,
            title,
            state,
            seconds,
            [],
            [
              note(title, "user"),
              ...files.map((f) => edit(f, 3100)),
              decision ?? note(failure === "untrusted" ? title : text),
            ],
            files,
            {
              ...this.copy(cafe, {}, "seed"),
              batchId: "winter",
              planReady: waiting === "plan" ? "winter-plan" : undefined,
              pending:
                waiting === "approval"
                  ? "要改样式文件"
                  : waiting === "question"
                    ? question.message
                    : undefined,
              updatedAt: now,
            },
          );
          if (waiting === "plan") current(item).mode = "plan";
          if (failure !== "no_web" && state === "completed" && !item.task.planReady)
            this.previews.set(taskId, item.task.workDir);
          if (failure === "skipped")
            current(item).skipped.push({ path: "原片.mp4", reason: "too_large" });
        };
        winter(
          "winter-a",
          "codex",
          192,
          "换成了深绿配米白，按钮是红色。\n\n- 首图背景加了很淡的雪花\n- 价目和表单只换了颜色，位置没动\n- 1 月 2 日以后想换回来，改样式最上面一行就行",
          [
            ["首页.html", 9, 4],
            ["样式/样式.css", 31, 14],
            ["图片/雪花.svg", 2, 0],
          ],
        );
        winter(
          "winter-b",
          "claude",
          245,
          "用酒红和金色，整体偏暖。\n\n- 顶栏换成酒红，标题下面加了一条金线\n- 没有加图片，打开速度和原来一样",
          [
            ["首页.html", 5, 3],
            ["样式/样式.css", 31, 18],
          ],
        );
        if (failure === "three" || failure === "settle_partial")
          winter("winter-c", "anti", 123, "沿用米白的页面，标题换成红色。", [["首页.html", 2, 2]]);
      } else if (scene !== "multi") {
        Object.assign(done.task, this.copy(cafe, {}, "seed"));
        if (
          done.task.workspace.kind === "copy" &&
          (failure === "offline" || failure === "moved" || failure === "removed")
        ) {
          done.task.workspace.state = failure === "removed" ? "removed" : "missing";
          done.task.folderMissing = failure !== "removed";
        } else this.previews.set("done", done.task.workDir);
        if (scene === "cpback")
          this.originals.set(keyOf(cafe), new Map([["样式/样式.css", "用户的改动"]]));
        if (scene === "cpok") {
          this.updateCopy(done, { type: "put_back", commandId: id(), taskId: "done" });
          if (done.task.workspace.kind === "copy")
            done.task.workspace.putBackAt = demoEnd(now, 312);
        }
        if (failure === "skipped")
          current(done).skipped.push({ path: "原片.mp4", reason: "too_large" });
        if (scene === "s_wt")
          seed("clean", cafe, "claude", "整理页脚", "completed", 60, [], [note("已检查")], [], {
            ...this.copy(cafe, {}, "seed"),
            box: "settled",
          });
      }
    }
    if (multiRepos) {
      Object.assign(done.task, this.copy(cafe, {}, "seed"));
      if (done.task.workspace.kind === "copy") {
        done.task.workspace.method = "files";
        done.task.workspace.branch = undefined;
        done.task.workspace.repositories = ["前台", "后台"].map((path) => ({
          root: `${cafe}/${path}`,
          path,
          current: "main",
          branches: ["main"],
        }));
      }
    }
    if (scene === "no-backup") {
      Object.assign(current(done), {
        noBackup: true,
        before: undefined,
        after: undefined,
        backedUpAt: undefined,
      });
      done.task.summary = undefined;
    }
    if (scene === "trimmed") {
      for (const entry of done.entries)
        if (entry.kind === "tool") {
          entry.trimmed = true;
          entry.diffLines = entry.diffs.map(({ path }, i) => ({
            path,
            oldLines: i === 0 && path.endsWith(".html") ? 18597 : undefined,
            newLines: 21234,
          }));
          entry.diffs = [];
          entry.command = undefined;
          entry.rawInput = undefined;
        }
    }
    if (scene === "undone") {
      const turn = current(done);
      turn.undone = turn.canRedo = true;
      turn.undonePaths = changes.map((f) => f.change.path);
      this.redos.set(turn.turnId, [turn.undonePaths]);
      done.task.summary = this.remaining(turn);
    }
    seed(
      "pic2",
      folder("商品图"),
      "codex",
      "换掉图库里过期的图片",
      "interrupted",
      120,
      [["找出过期的图", 12], ["换上新图"]],
      [note("把图库里过期的活动图换掉，新图明天给你", "user"), note("找到 14 张过期的，等新图。")],
      [],
      { box: "snoozed", wakeAt: now + 1440 * minute },
    );
    seed(
      "mins",
      folder("会议"),
      "claude",
      "整理会议录音文字",
      "completed",
      96,
      [
        ["读录音文字", 8],
        ["写成纪要", 88],
      ],
      [
        note("把录音文字整理成会议纪要", "user"),
        note("整理好了，分成「决定的事」「谁来做」「下次再议」三部分。"),
      ],
      [{ change: { path: "会议纪要.docx", kind: "added", binary: true }, after: "UEs=" }],
      { box: "settled" },
    );
    seed(
      "pics",
      folder("商品图"),
      "codex",
      "商品图批量改名",
      "completed",
      520,
      [],
      [note("把商品图按「颜色_品名」改名，一共 320 张", "user"), note("320 张都改好了。")],
      [],
      { box: "settled" },
    );
    if (
      ["plan", "board", "team", "batch", "batchd", "batchs", "cpdone", "cpok", "cpback"].includes(
        scene,
      )
    ) {
      const proposal = seed(
        "plan",
        folder("记账"),
        "claude",
        "给记账加上预算提醒",
        "completed",
        28,
        [["看现在怎么存数据", 6], ["写方案", 22], ["等你同意"]],
        [
          note("给记账加一个预算提醒，超了要提示。先给我方案", "user"),
          operation("read", "app.js", 200, ["app.js"]),
          {
            kind: "plan",
            entryId: "budget",
            steps: [],
            markdown:
              failure === "html"
                ? `<img src=x onerror="alert(1)"> [示例](javascript:alert(1))\n\n${budgetPlan}`
                : budgetPlan,
          },
        ],
        [],
        { ...this.copy(folder("记账"), {}, "seed"), planReady: "budget" },
        11,
      );
      current(proposal).mode = "plan";
    }
    if (["team", "stuck", "goal-limit", "goal-paused"].includes(scene)) {
      const state =
        scene === "team"
          ? "active"
          : scene === "stuck"
            ? "stuck"
            : scene === "goal-limit"
              ? "limit"
              : "paused";
      const team = seed(
        "team",
        cafe,
        "claude",
        "检查整个网站的错字和坏链接",
        state === "active" ? "running" : "completed",
        96,
        [["分给几个帮手", 4], ["等帮手做完"], ["合在一起改"]],
        [
          note("检查整个网站的错字和坏链接", "user"),
          operation("read", "首页.html", 200, ["首页.html"]),
          note("分成三份同时查，查完我合在一起改。"),
        ],
        [],
        {
          ...this.copy(cafe, {}, "seed"),
          goal: {
            text: "没有坏链接、没有错字为止",
            round: state === "limit" ? 10 : state === "active" ? 1 : 2,
            maxRounds: 10,
            state,
          },
        },
        17,
      );
      current(team).goalRound = state === "limit" ? 10 : 2;
    }
    if (scene === "tside") {
      const side = seed(
        "side",
        cafe,
        "codex",
        "提交以后数据存在哪",
        "completed",
        3,
        [],
        [
          note("提交以后数据存在哪", "user"),
          note("现在会发到 `/api/booking`，还没有后台接着，得再做一步。"),
        ],
        [],
        { sideOf: "form", unread: false },
      );
      Object.assign(current(side), { before: undefined, after: undefined, backedUpAt: undefined });
    }
    if (scene === "boardnew") {
      const title = "做一个个人主页，带作品和联系方式";
      seed(
        "home",
        folder("个人主页"),
        "codex",
        title,
        "running",
        3,
        [],
        [note(title, "user")],
        [],
        { backingUp: true },
      );
    }
    if (scene === "s_threads") {
      for (const [taskId, title, days] of [
        ["old-catalog", "给资料目录补上页码", 48],
        ["old-bill", "核对上个月的报销单", 34],
      ] as const) {
        const dir = folder("往期记录");
        seed(taskId, dir, "codex", title, "completed", 60, [], [note(title, "user")], [], {
          unread: false,
          updatedAt: now - days * 86400000,
        });
      }
    }
    if (options.suggest) {
      const t = this.conversations.get("done")?.task;
      if (t) {
        t.endedAt = now - 5000;
        this.suggested.add(t.turnId);
      }
    }
    if (scene === "wake") this.conversation("inv").task.wakeReason = "awaiting_approval";
    helperScenes(originalScene, this.conversations, (dir) => this.copy(dir, {}, "seed"));
    if (scene === "webai") this.previews.set("form", form.task.workDir);
    if (scene === "run" && !still) this.play(form, this.booking(form));
  }
  finishSecret(taskId: string, turnId: string, requestId: string, ok: boolean) {
    const c = this.conversation(taskId);
    if (c.task.turnId !== turnId || c.task.secret?.requestId !== requestId)
      throw new Error("secret_expired");
    this.finish(c, ok ? "completed" : "stopped");
  }
  subscribe(listener: (event: EngineEvent) => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  setupAgent(item: SetupAgent) {
    const id = item.agentId;
    if (!item.enabled || item.state !== "ready") {
      if (this.agents.delete(id)) this.publish({ type: "agent_removed", agentId: id });
      return;
    }
    const fresh = !this.agents.has(id);
    const a = this.agents.get(id) ?? agent(id, []);
    a.status.name = item.name;
    if (fresh) {
      a.status.login = item.source === "custom" ? "unknown" : "unauthenticated";
      a.status.capabilities.plan = false;
      a.status.capabilities.readOnly = false;
      if (item.source === "custom") {
        a.status.loginMethods = [];
        a.status.capabilities.authStatus = false;
        a.status.capabilities.logout = false;
      }
    }
    a.status.models =
      item.models
        ?.filter((m) => !m.hidden && ["reported", "selected"].includes(m.verification))
        .sort((a, b) => Number(!!b.favorite) - Number(!!a.favorite))
        .map(({ id, name }) => ({ id, name })) ?? [];
    const rest = a.status.configOptions.filter((o) => o.category !== "model");
    const first = a.status.models[0];
    a.status.configOptions = first
      ? [
          {
            id: "model",
            type: "select",
            category: "model",
            name: "模型",
            currentValue: item.defaultModelId ?? first.id,
            options: a.status.models.map((m) => ({ value: m.id, name: m.name })),
          },
          ...rest,
        ]
      : rest;
    this.agents.set(id, a);
    this.publish({ type: "agent", ...a });
  }
  // As in a real sign-in, the UI observes the changed account only on inspect.
  signedIn(agentId: string) {
    this.agent(agentId).status.login = "authenticated";
  }
  private publish(event: NewEvent) {
    const full: EngineEvent = structuredClone({ ...event, seq: ++this.seq, at: Date.now() });
    this.events.push(full);
    if (this.events.length > 10000) this.events.shift();
    for (const l of this.listeners) l(structuredClone(full));
  }
  private agent(agentId: string) {
    return required(this.agents.get(agentId));
  }
  private conversation(taskId: string) {
    return required(this.conversations.get(taskId));
  }
  private project(projectDir: string) {
    return (
      this.projects.get(keyOf(projectDir)) ??
      Project.parse({ projectDir, trusted: false, recoveryPending: false })
    );
  }
  private saveProject(p: Project) {
    this.projects.set(keyOf(p.projectDir), p);
    this.publish({ type: "project", ...p });
  }
  private receipt(
    command: EngineCommand,
    status: Receipt["status"] = "done",
    extra: Partial<Receipt> = {},
  ) {
    const receipt: Receipt = {
      type: "receipt",
      status,
      commandId: command.commandId,
      taskId:
        "newTaskId" in command && command.newTaskId
          ? command.newTaskId
          : "taskId" in command
            ? command.taskId
            : undefined,
      ...extra,
    };
    this.receipts.set(command.commandId, { command, receipt });
    this.publish({ type: "receipt", receipt });
    return receipt;
  }
  private task(c: Conversation, patch: Partial<Task> = {}) {
    Object.assign(c.task, patch, { updatedAt: Date.now() });
    this.publish({ type: "task", task: c.task });
  }
  private turn(c: Conversation) {
    this.publish({ type: "turn", turn: current(c) });
  }
  private move(c: Conversation, state: TaskState) {
    current(c).state = state;
    this.task(c, {
      state,
      recording: undefined,
      pending: undefined,
      pendingUnclear: undefined,
      backingUp:
        state === "running" && !c.task.sideOf && !current(c).before && !current(c).noBackup
          ? true
          : undefined,
      waitingFor: undefined,
    });
    this.turn(c);
  }
  private entry(c: Conversation, data: object) {
    const entry = makeEntry(c.task, data);
    const i = c.entries.findLastIndex((e) => e.entryId === entry.entryId);
    if (i < 0) c.entries.push(entry);
    else c.entries[i] = entry;
    this.publish({ type: "entry", entry });
    return entry;
  }
  private queue(c: Conversation) {
    this.publish({ type: "queue", taskId: c.task.taskId, messages: c.queue });
  }
  private copying(c: Conversation, files: number, done = false) {
    this.publish({
      type: "snapshot_progress",
      taskId: c.task.taskId,
      turnId: c.task.turnId,
      progress: { phase: "before", copying: true, files, bytes: files * 12480, cached: 0, done },
    });
  }
  private snapshot(c: Conversation, phase: "before" | "after", done: boolean) {
    this.publish({
      type: "snapshot_progress",
      taskId: c.task.taskId,
      turnId: c.task.turnId,
      progress: { phase, files: done ? 12960 : 8214, bytes: 1280000000, cached: 7000, done },
    });
  }
  private options(projectDir: string): Extract<Response, { type: "copy_options" }> {
    const p = this.project(projectDir);
    if (!p.trusted) throw new Error("untrusted_project");
    if (p.missing) throw new Error("folder_missing");
    const reason =
      this.failure === "too_large" || this.failure === "no_space" || this.failure === "unsupported"
        ? this.failure
        : undefined;
    const git = /咖啡店网站|记账|git/i.test(projectDir);
    return {
      type: "copy_options",
      available: !reason,
      reason,
      git,
      current: git ? "main" : undefined,
      branches: git ? ["main", "dev", "feature/预约"] : [],
    };
  }
  private copy(
    projectDir: string,
    { base, baseCommit, branchStem }: { base?: string; baseCommit?: string; branchStem?: string },
    state: "ready" | "preparing" | "seed" = "preparing",
  ): Pick<Task, "workDir" | "workspace"> {
    const options = this.options(projectDir);
    if (!options.available && state !== "seed") throw new Error(options.reason);
    if (base && !baseCommit && !options.branches.includes(base)) throw new Error("unsupported");
    const name = id().slice(0, 8);
    return {
      workDir: projectDir.startsWith("/") ? `/OliverCode/c/${name}` : `C:\\OliverCode\\c\\${name}`,
      workspace: {
        kind: "copy",
        method: options.git ? "worktree" : "files",
        state: state === "seed" ? "ready" : state,
        branch: options.git
          ? branchStem
            ? `${branchStem}-${name}`
            : `olivercode/${name}`
          : undefined,
        base: base ?? options.current,
        leftOut: options.git ? ["node_modules"] : [],
        canUndoPutBack: false,
      },
    };
  }
  private updateWorkspace(c: Conversation, workspace: Task["workspace"]) {
    for (const item of this.conversations.values())
      if (item.task.workDir === c.task.workDir)
        this.task(item, {
          workspace,
          folderMissing:
            this.project(item.task.projectDir).missing ||
            (workspace.kind === "copy" && workspace.state === "missing"),
        });
  }
  private changed(c: Conversation) {
    const turns = [...this.conversations.values()]
      .filter((x) => x.task.workDir === c.task.workDir && !x.task.sideOf)
      .flatMap((x) => x.turns)
      .sort((a, b) => a.startedAt - b.startedAt);
    return new Map(
      turns.flatMap((t) =>
        (this.files.get(t.turnId) ?? [])
          .filter((f) => !t.undonePaths.includes(f.change.path))
          .map((f) => [f.change.path, f] as const),
      ),
    );
  }
  private preview(c: Conversation): Extract<Response, { type: "put_back_preview" }> {
    const { workspace, projectDir } = c.task;
    if (this.failure === "folder_missing" || this.project(projectDir).missing)
      throw new Error("folder_missing");
    if (workspace.kind === "copy" && workspace.state === "removed") throw new Error("copy_removed");
    if (
      workspace.kind === "copy" &&
      ((this.failure === "copy_missing" && !this.reconnected.has(c.task.taskId)) ||
        workspace.state === "missing")
    ) {
      if (workspace.state !== "missing")
        this.updateWorkspace(c, { ...workspace, state: "missing" });
      throw new Error("invalid_copy");
    }
    if (workspace.kind !== "copy" || workspace.state !== "ready") throw new Error("copy_missing");
    const original = this.originals.get(keyOf(projectDir));
    const files = Array.from(this.changed(c).values(), ({ change, after }) => {
      const value = original?.get(change.path);
      const same = value !== undefined && value === after;
      const prior = this.putBack
        .get(c.task.workDir)
        ?.findLast((m) => m.has(change.path))
        ?.get(change.path);
      const conflict = !same && (value !== prior?.written || this.failure === "conflict");
      return { change, conflict, same };
    });
    return { type: "put_back_preview", files, skipped: c.turns.flatMap((t) => t.skipped) };
  }
  private updateCopy(
    c: Conversation,
    cmd: Extract<Command, { type: "put_back" | "undo_put_back" | "remove_copy" }>,
  ) {
    const { workspace, projectDir, workDir, taskId } = c.task;
    if (workspace.kind !== "copy" || c.task.sideOf || c.task.delegate?.copy === false)
      throw new Error("not_a_copy");
    if (busy(c.task.state) || this.ahead(workDir, taskId)) throw new Error("project_busy");
    if (this.failure === cmd.type) throw new Error("io_error");
    if (cmd.type === "remove_copy" && workspace.state === "removed") return this.receipt(cmd);
    if (!this.project(projectDir).trusted) throw new Error("untrusted_project");
    if (this.project(projectDir).missing || this.failure === "folder_missing")
      throw new Error("folder_missing");
    if (
      cmd.type !== "remove_copy" &&
      (this.ahead(projectDir, taskId) ||
        (this.failure === "project_busy" &&
          (this.scene !== "cpok" || cmd.type === "undo_put_back")))
    )
      throw new Error("project_busy");
    this.receipt(cmd, "accepted");
    const { files, skipped } =
      cmd.type === "undo_put_back" ? { files: [], skipped: [] } : this.preview(c);
    if (cmd.type === "remove_copy") {
      if (
        [...this.conversations.values()].filter((v) => !v.task.sideOf && v.task.workDir === workDir)
          .length > 1
      )
        throw new Error("shared_copy");
      if (cmd.cleanup && this.copySettings) {
        const rule = effectiveSettings(this.copySettings(), projectDir, taskId).cleanup;
        if (cmd.force || (workspace.putBackAt ? rule.keepReturned : rule.keepUnchanged))
          throw new Error("protected_copy");
      }
      if (!cmd.force && (skipped.length || files.some((f) => !f.same)))
        throw new Error("unsaved_copy");
      this.updateWorkspace(c, { ...workspace, state: "removed" });
      return this.receipt(cmd);
    }
    const key = keyOf(projectDir);
    const original = this.originals.get(key) ?? new Map<string, string>();
    const changes = this.changed(c);
    const undo = cmd.type === "undo_put_back";
    const stack = this.putBack.get(workDir) ?? [];
    const previous = stack.at(-1);
    if (undo && !previous) throw new Error("no_put_back");
    const selection = cmd.type === "put_back" ? (cmd.paths ?? files.map((f) => f.change.path)) : [];
    const paths = undo
      ? [...required(previous).keys()]
      : selection.filter((path) => !files.some((f) => f.change.path === path && f.same));
    if (!paths.length || (!undo && paths.some((p) => !changes.has(p))))
      throw new Error("invalid_selection");
    const conflicts = paths.filter(
      (path) =>
        !cmd.overwrite?.includes(path) &&
        (undo
          ? original.get(path) !== previous?.get(path)?.written || this.failure === "undo_conflict"
          : files.some((f) => f.change.path === path && f.conflict) ||
            (this.failure === "late_conflict" && path === paths[0])),
    );
    if (conflicts.length) return this.receipt(cmd, "conflict", { conflicts });
    const records = this.records.get(workDir) ?? [];
    const record: PutBackRecord | undefined = undo
      ? records.at(-1)
      : {
          id: id(),
          taskId,
          batchId: c.task.batchId,
          peers: c.task.batchId
            ? [...this.conversations.values()]
                .map((v) => v.task)
                .filter(
                  (t) =>
                    !t.sideOf &&
                    t.taskId !== taskId &&
                    t.batchId === c.task.batchId &&
                    keyOf(t.projectDir) === key,
                )
                .map((t) => t.taskId)
            : undefined,
          at: Date.now(),
          partial: skipped.length > 0 || selection.length !== files.length,
          written: paths.length,
          settled: [],
          unchangedPeers: [],
        };
    if (cmd.type === "undo_put_back" && cmd.putBackId && cmd.putBackId !== record?.id)
      throw new Error("source_changed");
    if (record && cmd.type === "put_back" && cmd.pick) {
      const peers = cmd.pick.peers.map((peer) => {
        const item = this.conversation(peer.taskId);
        const t = item.task;
        if (
          t.taskId === taskId ||
          t.sideOf ||
          t.turnId !== peer.turnId ||
          t.updatedAt !== peer.updatedAt ||
          t.box !== "active" ||
          t.batchId !== cmd.pick?.batchId ||
          t.batchId !== c.task.batchId ||
          keyOf(t.projectDir) !== key ||
          t.state !== "completed" ||
          t.planReady
        )
          throw new Error("source_changed");
        return item;
      });
      for (const peer of peers) {
        const key = peer.task.taskId;
        if (
          this.failure === "settle" ||
          (this.failure === "settle_partial" && key === "winter-c")
        ) {
          record.unchangedPeers.push(key);
          continue;
        }
        record.settled.push(key);
        this.task(peer, { box: "settled", settledByPutBack: record.id, settledAt: record.at });
      }
    }
    if (undo) {
      records.pop();
      for (const peer of record?.settled ?? []) {
        const item = this.conversations.get(peer);
        if (
          item &&
          item.task.box === "settled" &&
          item.task.settledByPutBack === record?.id &&
          item.task.batchId === record?.batchId &&
          keyOf(item.task.projectDir) === key
        )
          this.task(item, { box: "active", settledByPutBack: undefined, settledAt: undefined });
      }
    } else if (record) records.push(record);
    this.records.set(workDir, records);
    if (undo) stack.pop();
    else
      stack.push(
        new Map(
          paths.map((path) => [
            path,
            { before: original.get(path), written: changes.get(path)?.after },
          ]),
        ),
      );
    this.putBack.set(workDir, stack);
    for (const path of paths) {
      const content = undo ? previous?.get(path)?.before : changes.get(path)?.after;
      if (content === undefined) original.delete(path);
      else original.set(path, content);
    }
    this.originals.set(key, original);
    this.updateWorkspace(c, {
      ...workspace,
      putBackAt:
        !undo && files.every((f) => selection.includes(f.change.path)) && !skipped.length
          ? Date.now()
          : undefined,
      canUndoPutBack: stack.length > 0,
      lastPutBack: records.at(-1),
    });
    return this.receipt(cmd, "done", { putBack: record });
  }
  private query(q: Query): Response {
    const { type } = q;
    switch (type) {
      case "context_info": {
        const c = this.conversation(q.taskId);
        return contextInfo(c.entries, c.turns, [], q.offset, q.entryId);
      }
      case "reply": {
        const { entries } = this.conversation(q.taskId);
        const e = entries.find((x) => x.entryId === q.entryId);
        if (e?.kind !== "message" || e.role !== "assistant") throw new Error("not_found");
        return {
          type,
          text: e.messageId
            ? entries
                .flatMap((x) =>
                  x.kind === "message" &&
                  x.role === e.role &&
                  x.turnId === e.turnId &&
                  x.messageId === e.messageId
                    ? [x.text]
                    : [],
                )
                .join("")
            : e.text,
        };
      }
      case "find":
        return {
          type,
          matches: this.conversation(q.taskId).entries.flatMap((e) => {
            const value =
              e.kind === "message"
                ? e.text
                : e.kind === "tool"
                  ? e.title
                  : e.kind === "question"
                    ? e.question.message
                    : e.kind === "plan"
                      ? e.markdown
                      : e.kind === "approval"
                        ? e.approval.title
                        : "";
            const count = (value ?? "").toLowerCase().split(q.text.toLowerCase()).length - 1;
            return count ? [{ entryId: e.entryId, count }] : [];
          }),
        };
      case "output":
        return {
          type,
          revision: 1,
          tail: q.revision === 1 ? undefined : "检查文件…\n未发现错误。",
        };
      case "tasks":
        return { type, tasks: Array.from(this.conversations.values(), (c) => c.task) };
      case "events": {
        const resetRequired =
          q.after > this.seq || q.after < (this.events[0]?.seq ?? this.seq + 1) - 1;
        return {
          type,
          latestSeq: this.seq,
          resetRequired,
          events: resetRequired
            ? []
            : this.events.filter((e) => e.seq > q.after).slice(0, q.limit ?? 500),
        };
      }
      case "usage": {
        const r = usageMock(q, this.scene);
        if (this.scene === "s_threads" && r.type === "usage")
          return {
            ...r,
            smallJobs: [
              {
                agentId: "codex",
                modelId: "default",
                calls: 3,
                purpose: "title",
                totalTokens: 1080,
                unknownCalls: 0,
              },
            ],
          };
        return r;
      }
      case "project_advice":
        return {
          type,
          advice: this.project(q.projectDir).trusted ? { icon: "web", place: "copy" } : undefined,
        };
      case "restore_copy_preview": {
        const { task } = this.conversation(q.taskId);
        if (task.workspace.kind !== "copy") throw new Error("not_a_copy");
        const cause =
          task.workspace.state === "removed"
            ? "removed"
            : this.failure === "offline"
              ? "offline"
              : this.failure === "moved"
                ? "moved"
                : "lost";
        return {
          type,
          cause,
          action: cause === "offline" ? "none" : cause === "moved" ? "reconnect" : "snapshot",
          version: task.turnId,
          path: task.workDir,
          tasks: 1,
          files: 4,
          savedAt: task.updatedAt,
          skipped: [],
        };
      }
      case "project_repos":
        return {
          type,
          repositories:
            typeof location !== "undefined" && new URLSearchParams(location.search).has("multiRepo")
              ? [
                  "前台",
                  "后台",
                  ...(this.scene === "diff" || this.scene === "cpdone" ? ["库存"] : []),
                ].map((path) => ({
                  path,
                  root: `${q.projectDir}/${path}`,
                  current: "main",
                  branches: ["main", "开发"],
                }))
              : [],
          suggestions: [],
          selection: this.project(q.projectDir).repositories,
        };
      case "copy_options":
        return this.options(q.projectDir);
      case "put_back_preview":
        return this.preview(this.conversation(q.taskId));
      case "copies": {
        const seen = new Set<string>();
        return {
          type,
          copies: Array.from(this.conversations.values()).flatMap((c) => {
            const { taskId, projectDir, workDir, workspace, updatedAt, sideOf } = c.task;
            if (
              sideOf ||
              workspace.kind !== "copy" ||
              workspace.state === "removed" ||
              seen.has(workDir)
            )
              return [];
            seen.add(workDir);
            const unavailable =
              workspace.state !== "ready" ||
              (this.failure === "copy_missing" && !this.reconnected.has(taskId)) ||
              this.failure === "folder_missing" ||
              this.project(projectDir).missing;
            const status = unavailable
              ? "unknown"
              : c.turns.some((t) => t.skipped.length) || this.preview(c).files.some((f) => !f.same)
                ? "unsaved"
                : workspace.putBackAt || this.changed(c).size
                  ? "returned"
                  : "unchanged";
            const rule =
              this.copySettings &&
              effectiveSettings(this.copySettings(), projectDir, taskId).cleanup;
            const keep =
              (status === "returned" && rule?.keepReturned) ||
              (status === "unchanged" && rule?.keepUnchanged);
            return [
              {
                taskId,
                projectDir,
                workDir,
                method: workspace.method,
                bytes:
                  this.failure === "unknown_size" ||
                  workspace.state !== "ready" ||
                  (this.failure === "copy_missing" && !this.reconnected.has(taskId)) ||
                  this.failure === "folder_missing"
                    ? undefined
                    : taskId === "clean"
                      ? 134217728
                      : 1280000,
                lastUsedAt: updatedAt,
                keep:
                  [...this.conversations.values()].filter(
                    (v) => !v.task.sideOf && v.task.workDir === workDir,
                  ).length > 1
                    ? ("shared" as const)
                    : keep
                      ? ("protected" as const)
                      : undefined,
                cache:
                  this.scene === "s_wt" && taskId === "done" && !this.cleanedCache.has(workDir)
                    ? { files: [".cache/index.pack"], bytes: 1048576, version: "v1" }
                    : undefined,
                status,
                unsaved: status === "unknown" || status === "unsaved",
              },
            ];
          }),
        };
      }
      case "agents":
        return { type, agents: [...this.agents.values()] };
      case "groups":
        return { type, groups: [...this.groups.values()] };
      case "storage":
        return {
          type,
          snapshotBytes: 134217728,
          databaseBytes: 2560000,
          oldestSnapshotAt: Date.now() - 86400000,
        };
      case "projects":
        return { type, projects: [...this.projects.values()] };
      case "project":
        return { type, ...this.project(q.projectDir) };
      case "conversation": {
        const c = this.conversation(q.taskId);
        if (c.task.workspace.kind === "copy" && c.task.workspace.state === "preparing")
          this.copying(c, 8214);
        if (c.task.recording) this.snapshot(c, "after", false);
        if (c.task.backingUp && c.task.state === "running" && !current(c).before)
          this.snapshot(c, "before", false);
        return { type, ...(q.page ? mockPage(c, q.page) : c) };
      }
      case "search": {
        const hits = [];
        const match = (text: string) => text.toLowerCase().includes(q.text.toLowerCase());
        for (const { task, entries } of this.conversations.values()) {
          if (task.sideOf) continue;
          const { taskId, title } = task;
          if (match(title)) hits.push({ taskId, title, snippet: title, at: task.updatedAt });
          for (const e of entries) {
            const snippet =
              e.kind === "message"
                ? e.text
                : e.kind === "plan" && !e.removed
                  ? e.markdown
                  : undefined;
            if (snippet && match(snippet))
              hits.push({ taskId, title, snippet, entryId: e.entryId, at: e.at });
          }
        }
        return { type, hits: hits.sort((a, b) => b.at - a.at).slice(0, q.limit ?? 50) };
      }
      default: {
        const c = this.conversation(q.taskId);
        const turns =
          "turnId" in q ? [required(c.turns.find((t) => t.turnId === q.turnId))] : c.turns;
        if (turns.some((t) => t.noBackup)) throw new Error("snapshots_unavailable");
        const files = new Map(
          turns.flatMap((t) =>
            (this.files.get(t.turnId) ?? [])
              .filter((f) => "turnId" in q || !t.undonePaths.includes(f.change.path))
              .map((f) => [f.change.path, f] as const),
          ),
        );
        if (type === "diff" || type === "task_diff")
          return { type, ...required(files.get(q.path)) };
        if (type === "undo_preview") {
          const turn = required(turns[0]);
          return {
            type,
            requiresConfirmation: turn.mayIncludeUserChanges,
            files: Array.from(files.values(), ({ change: { path, oldPath } }) => {
              const undone = turn.undonePaths.includes(path);
              return {
                path,
                oldPath,
                undone,
                canUndo: !undone,
                modified: path === docs && q.taskId === "done",
                reason: undone ? ("already_undone" as const) : undefined,
              };
            }),
          };
        }
        return {
          type,
          changes: Array.from(files.values(), (f) => f.change),
          skipped: turns.flatMap((t) => t.skipped),
        };
      }
    }
  }

  private savePlan(c: Conversation, steps: Step[]) {
    const turn = current(c);
    const old = c.entries.findLast((e) => e.turnId === turn.turnId && e.kind === "plan");
    const now = Date.now();
    for (const [i, step] of steps.entries()) {
      if (step.status === "pending") continue;
      const oldStep = turn.steps?.[i];
      const previous = oldStep?.content === step.content ? oldStep : undefined;
      step.startedAt = previous?.startedAt ?? now;
      if (step.status === "completed") step.endedAt = previous?.endedAt ?? now;
    }
    turn.steps = steps;
    this.task(c, { progress: progress(steps) });
    this.entry(c, { ...old, kind: "plan", steps });
    this.turn(c);
    if (this.agent(c.task.agentId).status.capabilities.steer) {
      for (const m of [...c.queue]) {
        if (m.paused) break;
        if (m.when !== "next_turn") this.deliver(c, m.queueId);
      }
    }
  }
  // A new script replaces the old timer. The captured turn can never finish a later one.
  private play(c: Conversation, script: Script) {
    const { taskId, turnId } = c.task;
    clearTimeout(this.jobs.get(taskId));
    const tick = () => {
      this.jobs.delete(taskId);
      if (c.task.turnId !== turnId || !busy(c.task.state)) return;
      const next = script.next();
      if (!next.done) this.jobs.set(taskId, setTimeout(tick, next.value));
    };
    this.jobs.set(taskId, setTimeout(tick, 0));
  }
  private *booking(c: Conversation): Script {
    const files = required(this.files.get(c.task.turnId));
    for (const path of [menuScript, styleFile]) {
      const source = required(formFiles[path]);
      const js = path === menuScript;
      let row = c.entries.findLast((e) => e.kind === "tool" && e.status === "in_progress");
      const toolCallId = id(),
        startedAt = Date.now();
      const index = js ? 1 : 2;
      const length = source.split("\n").length;
      for (let k = js ? 11 : 1; k <= length; k++) {
        yield js ? 420 : 160;
        const file = patch(path, source, k);
        files[index] = file;
        row = this.entry(c, {
          ...edit(file),
          startedAt,
          toolCallId,
          ...row,
          kind: "tool",
          diffs: edit(file).diffs,
          status: k === length ? "completed" : "in_progress",
          endedAt: k === length ? Date.now() : undefined,
        });
        this.task(c, { summary: summary(files) });
      }
      this.savePlan(c, plan(current(c).steps?.map((s) => s.content) ?? [], js ? 3 : 4));
      if (js) this.entry(c, note("提交和检查写好了，再把样式改成手机也能看。"));
    }
    files.push(patch(docs, required(formFiles[docs])));
    this.entry(c, {
      ...edit(required(files.at(-1)), 500),
      startedAt: Date.now() - 500,
      endedAt: Date.now(),
    });
    yield 2600;
    this.entry(c, {
      ...operation("web", "填一遍再提交，电脑和手机都正常", 2600),
      startedAt: Date.now() - 2600,
      endedAt: Date.now(),
    });
    this.entry(
      c,
      note(
        "预约表单做好了，在价目下面：\n\n- 能选日期、人数，要留电话\n- 不能选过去的日子，没填完会提醒\n- 手机上排成一列",
      ),
    );
    this.finish(c, "completed");
  }
  private *work(c: Conversation): Script {
    if (c.task.state === "queued") {
      if (c.task.workspace.kind === "copy" && c.task.workspace.state === "preparing") {
        this.copying(c, 0);
        yield 950;
        this.copying(c, 12960);
        this.copying(c, 12960, true);
        this.task(c, { workspace: { ...c.task.workspace, state: "ready" } });
      }
      const ahead = c.task.sideOf ? undefined : this.ahead(c.task.workDir, c.task.taskId);
      if (ahead) {
        this.task(c, { waitingFor: ahead.task.taskId });
        return;
      }
      const turn = current(c);
      turn.startedAt = Date.now();
      c.task.startedAt = turn.startedAt;
      this.move(c, "running");
      if (c.task.sideOf) {
        yield 900;
        this.entry(
          c,
          note("可以。表单提交后会存到网站后台，想要发短信得接一个短信平台，大概要多改两个文件。"),
        );
        this.finish(c, "completed");
        return;
      }
      this.snapshot(c, "before", false);
      yield 750;
      if (!turn.noBackup) {
        this.snapshot(c, "before", true);
        turn.before = `before-${turn.turnId}`;
        turn.backedUpAt = Date.now();
        this.turn(c);
      }
      const a = this.agent(c.task.agentId);
      this.publish({ type: "agent", ...a });
      this.task(c, { backingUp: undefined, quota: a.quota, commands });
      if (this.intents.get(turn.turnId)?.type === "compact") {
        const usage = c.turns.at(-2)?.usage;
        if (usage) {
          turn.usage = { ...usage, used: Math.floor(usage.used / 4) };
          this.entry(c, { kind: "usage", usage: turn.usage });
          this.turn(c);
        }
        this.finish(c, "completed");
        return;
      }
      if (turn.mode === "plan") {
        this.savePlan(c, plan(["看现在怎么存数据", "写方案"], 0));
        yield 650;
        this.entry(c, operation("read", "app.js", 200, ["app.js"]));
        const write = this.failure === "write";
        if (write)
          this.entry(c, {
            kind: "approval",
            approval: {
              requestId: id(),
              status: "answered",
              title: "要改 app.js",
              toolKind: "edit",
              paths: ["app.js"],
              options: [{ kind: "reject_once", name: "不允许", optionId: "no" }],
              selected: "no",
              automatic: true,
            },
          });
        this.savePlan(c, plan(["看现在怎么存数据", "写方案"], 1));
        yield 850;
        this.finish(c, "completed");
        return;
      }
      this.savePlan(c, plan(["看懂文件夹里有什么", "按要求处理", "检查一遍"], 0));
    }
    yield 650;
    for (const e of c.entries)
      if (e.kind === "tool" && e.status === "in_progress")
        this.entry(c, { ...e, status: "completed", endedAt: Date.now() });
    const steps = current(c).steps ?? [];
    const next = steps.findIndex((s) => s.status === "in_progress") + 1;
    this.savePlan(
      c,
      plan(
        steps.map((s) => s.content),
        next,
      ),
    );
    const turn = current(c);
    const intent = this.intents.get(turn.turnId);
    if (c.task.workspace.kind === "copy" && !turn.goalRound && !this.files.has(turn.turnId)) {
      const file = patch("说明.md", " # 说明\n+已更新");
      this.files.set(turn.turnId, [file]);
      this.entry(c, { ...edit(file, 300), startedAt: Date.now() - 300, endedAt: Date.now() });
      this.task(c, {
        workspace: { ...c.task.workspace, putBackAt: undefined },
        summary: summary([file]),
      });
    }
    const messageId = id();
    const quiet =
      intent && "report" in intent && intent.report === "if_needed" && this.failure !== "report";
    if (quiet) turn.nothingToReport = true;
    for (const text of quiet
      ? []
      : turn.goalRound
        ? [this.failure === "stuck" ? "检查过了，没能继续。" : "已对照目标检查。"]
        : ["已经按要求", "处理好了，", "也检查过了。"]) {
      yield 250;
      this.entry(c, { ...note(text), messageId });
    }
    if (turn.before) {
      turn.agentEndedAt = turn.endedAt = Date.now();
      this.task(c, { recording: true, endedAt: turn.agentEndedAt, progress: undefined });
      this.turn(c);
      this.snapshot(c, "after", false);
      yield 300;
    }
    this.finish(c, "completed");
  }
  private pause(c: Conversation) {
    if (c.queue.some((m) => !m.paused)) {
      c.queue = c.queue.map((m) => ({ ...m, paused: true }));
      this.queue(c);
    }
  }
  private finish(c: Conversation, state: "stopped" | "completed", advance = false) {
    const { task } = c,
      turn = current(c);
    task.secret = undefined;
    clearTimeout(this.jobs.get(task.taskId));
    this.jobs.delete(task.taskId);
    if (state === "completed" && turn.steps)
      this.savePlan(
        c,
        plan(
          turn.steps.map((s) => s.content),
          turn.steps.length,
        ),
      );
    if (turn.before) {
      this.snapshot(c, "after", true);
      turn.after = `after-${turn.turnId}`;
      this.task(c, { summary: summary(this.files.get(turn.turnId) ?? []) });
      this.turn(c);
    } else if (task.backingUp) this.snapshot(c, "before", true);
    else if (task.workspace.kind === "copy" && task.workspace.state === "preparing")
      this.copying(c, 0, true);
    for (const e of c.entries) {
      if (e.kind === "approval" && e.approval.status === "pending")
        this.entry(c, { ...e, approval: { ...e.approval, status: "cancelled" } });
      if (e.kind === "question" && e.question.status === "pending")
        this.entry(c, { ...e, question: { ...e.question, status: "cancelled" } });
      if (e.kind === "tool" && ["pending", "in_progress"].includes(e.status))
        this.entry(c, { ...e, status: "cancelled", endedAt: Date.now() });
    }
    if (state === "stopped" && !advance) this.pause(c);
    turn.endedAt = turn.agentEndedAt ?? Date.now();
    if (state === "completed" && current(c).noBackup && task.goal?.state === "active")
      task.goal.state = "paused";
    if (state === "completed" && turn.mode === "plan") {
      const ready = this.entry(c, { kind: "plan", steps: [], markdown: budgetPlan });
      task.planReady = ready.entryId;
    }
    if (task.goal && state === "stopped" && task.goal.state === "active")
      task.goal.state = "paused";
    if (task.goal && turn.goalRound && state === "completed") {
      const goal = task.goal;
      goal.round = turn.goalRound;
      if (goal.state === "active") {
        if (this.failure !== "stuck" && this.failure !== "limit") goal.state = "met";
        else if (goal.round >= goal.maxRounds) goal.state = "limit";
        else if (goal.round >= 2 && this.failure === "stuck") goal.state = "stuck";
      }
    }
    if (task.workspace.kind === "copy" && task.workspace.state === "preparing")
      task.workspace.state = "missing";
    Object.assign(task, {
      endedAt: turn.endedAt,
      nothingToReport: turn.nothingToReport,
      unread: !task.sideOf && !turn.nothingToReport,
      summary: turn.noBackup ? undefined : summary(this.files.get(turn.turnId) ?? []),
    });
    const intent = this.intents.get(turn.turnId);
    if (intent?.type === "compact" && state === "completed")
      this.entry(c, { kind: "divider", divider: "context_compacted" });
    this.move(c, state);
    if (intent) this.receipt(intent);
    if (task.sideOf) this.scheduleSides();
    const queued = c.queue[0]?.paused ? undefined : c.queue[0];
    if (queued && !advance) this.deliver(c, queued.queueId);
    else if (
      state === "completed" &&
      task.goal?.state === "active" &&
      !task.planReady &&
      task.box === "active" &&
      !advance
    ) {
      try {
        this.goalTurn(c, task.goal);
      } catch {
        this.task(c, { goal: { ...task.goal, state: "paused" } });
      }
    }
    for (const candidate of this.conversations.values())
      if (candidate.task.waitingFor === task.taskId) {
        const ahead = this.ahead(candidate.task.workDir, candidate.task.taskId);
        if (ahead) this.task(candidate, { waitingFor: ahead.task.taskId });
        else this.play(candidate, this.work(candidate));
      }
  }
  private scheduleSides() {
    const sides = [...this.conversations.values()].filter((c) => c.task.sideOf);
    const occupied = (c: Conversation) => active(c.task.state) || this.jobs.has(c.task.taskId);
    let slots = 2 - sides.filter(occupied).length;
    for (const c of sides) {
      if (!slots) break;
      if (c.task.state !== "queued" || occupied(c)) continue;
      this.play(c, this.work(c));
      slots--;
    }
  }
  private checkWorkspace(task: Task) {
    if (task.workspace.kind !== "copy") return;
    if (task.workspace.state === "preparing") throw new Error("task_busy");
    if (task.workspace.state === "removed") throw new Error("copy_removed");
    if (task.workspace.state === "missing") throw new Error("invalid_copy");
  }
  private ahead(dir: string, except: string) {
    return Array.from(this.conversations.values()).find(
      (c) =>
        c.task.taskId !== except &&
        !c.task.sideOf &&
        keyOf(c.task.workDir) === keyOf(dir) &&
        active(c.task.state),
    );
  }
  private start(
    cmd: Extract<Command, { type: "send" | "create" | "continue" | "compact" }>,
    queueId?: string,
    intent: Command = cmd,
    patch: Partial<Task> = {},
    goalRound?: number,
  ) {
    const { taskId } = cmd;
    const old = this.conversations.get(taskId);
    if (cmd.type === "create" ? old : !old || busy(old.task.state))
      throw new Error("invalid_transition");
    if (cmd.type === "continue" && cmd.sessionDecision) {
      if (old?.task.turnId !== cmd.sessionDecision.turnId) throw new Error("stale_request");
      patch = {
        ...patch,
        permission: "ask",
        ...(cmd.sessionDecision.action === "handoff" ? { sessionId: undefined, commands: [] } : {}),
      };
    }
    if (cmd.type === "continue" && old?.task.state === "completed" && old.task.sessionId)
      throw new Error("invalid_transition");
    if (old?.task.box === "archived") throw new Error("archived");
    const dir = cmd.type === "create" ? cmd.projectDir : required(old).task.projectDir;
    const p = this.project(dir);
    if (!p.trusted) throw new Error("untrusted_project");
    if (p.recoveryPending) throw new Error("recovery_pending");
    if (p.missing) throw new Error("folder_missing");
    const agentId = cmd.type === "create" ? cmd.agentId : required(old).task.agentId;
    const a = this.agent(agentId);
    const mode = "mode" in cmd && cmd.mode ? cmd.mode : "do";
    if (mode === "plan" && !a.status.capabilities.plan) throw new Error("unsupported");
    if (cmd.type === "create" && cmd.batchId && this.failure === agentId)
      throw new Error("startup_timeout");
    const sideOf = patch.sideOf ?? old?.task.sideOf;
    if (sideOf && (mode === "plan" || !a.status.capabilities.readOnly))
      throw new Error("unsupported");
    if (old) this.checkWorkspace(old.task);
    const settings = { ...old?.task.settings, ...("settings" in cmd ? cmd.settings : undefined) };
    const configOptions = configured(a.status.configOptions, settings);
    if (cmd.type === "compact" && !a.status.capabilities.compact) throw new Error("unsupported");
    const text =
      cmd.type === "compact"
        ? "/compact"
        : (cmd.text ?? "请从上次中断的地方继续，先检查已完成的工作。");
    let place: Pick<Task, "workDir" | "workspace"> | undefined;
    if (cmd.type === "create" && cmd.copy) {
      if (cmd.copy.setupPlanId && (mode !== "do" || cmd.batchId || cmd.scheduleId))
        throw new Error("unsupported");
      if (cmd.copy.fromTaskId) {
        const source = this.conversation(cmd.copy.fromTaskId).task;
        if (
          keyOf(source.projectDir) !== keyOf(dir) ||
          source.sideOf ||
          source.workspace.kind !== "copy" ||
          source.workspace.state !== "ready" ||
          cmd.copy.base ||
          cmd.copy.setupPlanId ||
          cmd.copy.draftId ||
          cmd.batchId
        )
          throw new Error("invalid_copy");
        place = { workDir: source.workDir, workspace: source.workspace };
      } else place = this.copy(dir, cmd.copy);
    }
    const workDir = place?.workDir ?? patch.workDir ?? old?.task.workDir ?? dir;
    const ahead = sideOf ? undefined : this.ahead(workDir, taskId);
    const task = Task.parse({
      ...old?.task,
      taskId,
      turnId: id(),
      createdAt: old?.task.createdAt ?? Date.now(),
      updatedAt: Date.now(),
      agentId,
      projectDir: dir,
      workDir,
      settings,
      configOptions,
      commands: old?.task.sessionId ? old.task.commands : [],
      quota: { kind: "unknown" },
      box: "active",
      settledBy: undefined,
      settledAt: undefined,
      wakeReason: old?.task.box === "snoozed" ? "new_turn" : old?.task.wakeReason,
      backupSkipped: undefined,
      backingUp: undefined,
      recording: undefined,
      wakeAt: undefined,
      wakeOnQuota: false,
      title:
        cmd.type === "create"
          ? (cmd.title ??
            Array.from(text.split(/[。！？\r\n]/)[0] ?? text)
              .slice(0, 80)
              .join(""))
          : old?.task.title,
      ...(cmd.type === "create" && {
        ...place,
        goal: cmd.goal
          ? { text: cmd.goal.text, maxRounds: cmd.goal.maxRounds ?? 10, state: "active", round: 0 }
          : undefined,
        batchId: cmd.batchId,
        scheduleId: cmd.scheduleId,
        permission: cmd.permission,
        groupId: cmd.groupId,
        modelId: cmd.modelId ?? a.status.models[0]?.id,
      }),
      ...patch,
      planReady: undefined,
      nothingToReport: undefined,
      state: "queued",
      waitingFor: ahead?.task.taskId,
      unread: false,
      progress: undefined,
      startedAt: undefined,
      endedAt: undefined,
      summary: undefined,
      resetsAt: undefined,
      reason: undefined,
    });
    if (task.permission === "auto" && !a.status.capabilities.autoReview)
      throw new Error("unsupported_permission");
    if (intent.type === "accept_plan" && intent.newTaskId)
      this.task(this.conversation(intent.taskId), { planReady: undefined, unread: false });
    const c = old ?? { task, turns: [], entries: [], queue: [] };
    c.task = task;
    c.turns.push({ ...baseTurn(task), mode, goalRound });
    this.conversations.set(taskId, c);
    this.intents.set(task.turnId, intent);
    if ("suggest" in cmd && cmd.suggest && !sideOf && mode === "do" && !cmd.attachments?.length)
      this.suggested.add(task.turnId);
    if (!task.sideOf) this.saveProject({ ...p, lastUsedAt: Date.now() });
    this.task(c);
    this.turn(c);
    if (queueId) {
      c.queue = c.queue.filter((m) => m.queueId !== queueId);
      this.queue(c);
    }
    this.entry(c, {
      ...note(text, "user"),
      attachments: "attachments" in cmd ? cmd.attachments : undefined,
    });
    const r = this.receipt(intent, "accepted");
    if (sideOf) this.scheduleSides();
    else if (!ahead) this.play(c, this.work(c));
    else if (ahead.task.state === "running" && !this.jobs.has(ahead.task.taskId))
      this.play(ahead, this.work(ahead));
    return r;
  }
  private deliver(c: Conversation, queueId: string) {
    const m = required(c.queue.find((m) => m.queueId === queueId));
    const { task } = c;
    if (task.state === "queued" || task.box === "archived" || m.paused) return;
    const data = { taskId: task.taskId, text: m.text, attachments: m.attachments };
    if (
      active(task.state) &&
      (task.state !== "running" ||
        m.when === "next_turn" ||
        this.intents.get(task.turnId)?.type === "compact" ||
        (m.targetTurnId && m.targetTurnId !== task.turnId))
    )
      return;
    if (
      active(task.state) &&
      m.when !== "interrupt" &&
      this.agent(task.agentId).status.capabilities.steer
    ) {
      const cmd = { type: "steer" as const, commandId: id(), ...data };
      this.receipt(cmd, "accepted");
      m.paused = true;
      this.queue(c);
      c.queue = c.queue.filter((x) => x !== m);
      this.queue(c);
      this.entry(c, { kind: "message", role: "steering", ...data });
      this.receipt(cmd);
      return;
    }
    if (active(task.state)) {
      if (m.when !== "now" && m.when !== "interrupt") return;
      this.finish(c, "stopped", true);
    }
    try {
      this.start({ type: "send", commandId: id(), ...data }, queueId);
    } catch {
      this.pause(c);
    }
  }
  private respond(
    c: Conversation,
    cmd: Extract<Command, { type: "approve" | "answer" }>,
    automatic = false,
  ) {
    for (const e of c.entries) {
      if (
        cmd.type === "approve" &&
        e.kind === "approval" &&
        e.approval.status === "pending" &&
        e.approval.requestId === cmd.requestId
      ) {
        if (!e.approval.options.some((o) => o.optionId === cmd.optionId))
          throw new Error("unknown_option");
        this.entry(c, {
          ...e,
          approval: { ...e.approval, status: "answered", selected: cmd.optionId, automatic },
        });
      } else if (
        cmd.type === "answer" &&
        e.kind === "question" &&
        e.question.status === "pending" &&
        e.question.requestId === cmd.requestId
      ) {
        this.entry(c, {
          ...e,
          question: {
            ...e.question,
            status: "answered",
            answer: cmd.answer ?? undefined,
            attachments: cmd.attachments,
          },
        });
      } else continue;
      this.move(c, "running");
      this.receipt(cmd, "accepted");
      this.play(c, this.work(c));
      return this.receipt(cmd);
    }
    throw new Error("stale_request");
  }
  private remaining(turn: Turn) {
    return summary(
      (this.files.get(turn.turnId) ?? []).filter((f) => !turn.undonePaths.includes(f.change.path)),
    );
  }
  private restore(c: Conversation, cmd: Extract<Command, { type: "undo" | "redo" | "rewind" }>) {
    if (busy(c.task.state)) throw new Error("task_busy");
    const project = this.project(c.task.projectDir);
    if (project.recoveryPending) throw new Error("recovery_pending");
    if (cmd.type === "rewind" && !cmd.files) return this.applyRestore(c, cmd);
    if (!project.trusted) throw new Error("untrusted_project");
    this.receipt(cmd, "accepted");
    this.saveProject({ ...project, recoveryPending: true });
    try {
      return this.applyRestore(c, cmd);
    } catch {
      return this.receipt(cmd, "failed", { error: "restore_failed" });
    } finally {
      this.saveProject({ ...project, recoveryPending: false });
    }
  }
  private applyRestore(
    c: Conversation,
    cmd: Extract<Command, { type: "undo" | "redo" | "rewind" }>,
  ) {
    const index =
      cmd.type === "rewind"
        ? c.entries.findIndex(
            (e) => e.kind === "message" && e.role === "user" && e.entryId === cmd.entryId,
          )
        : -1;
    const turnId = cmd.type === "rewind" ? required(c.entries[index]).turnId : cmd.turnId;
    const turn = required(c.turns.find((t) => t.turnId === turnId));
    const affected = cmd.type === "rewind" ? c.turns.slice(c.turns.indexOf(turn)) : [turn];
    if ((cmd.type !== "rewind" || cmd.files) && affected.some((t) => t.noBackup))
      return this.receipt(cmd, "failed", { error: "snapshots_unavailable" });
    const batches = this.redos.get(turnId) ?? [];
    const paths =
      cmd.type === "redo"
        ? required(batches.at(-1))
        : cmd.type === "undo" && cmd.paths
          ? cmd.paths
          : affected.flatMap(
              (t) =>
                this.files
                  .get(t.turnId)
                  ?.map((f) => f.change.path)
                  .filter((p) => !t.undonePaths.includes(p)) ?? [],
            );
    if (cmd.type !== "redo" && (cmd.type !== "rewind" || cmd.files)) {
      if (affected.some((t) => t.mayIncludeUserChanges) && !cmd.confirmMixedChanges)
        return this.receipt(cmd, "failed", { error: "mixed_changes_confirmation_required" });
      if (c.task.taskId === "done" && paths.includes(docs) && !cmd.overwrite?.includes(docs))
        return this.receipt(cmd, "conflict", { conflicts: [docs] });
    }
    if (cmd.type === "rewind") {
      const gone = c.entries.splice(index);
      this.publish({
        type: "entries_removed",
        taskId: c.task.taskId,
        entryIds: gone.map((e) => e.entryId),
      });
      for (const t of c.turns.splice(c.turns.indexOf(turn))) {
        this.files.delete(t.turnId);
        this.redos.delete(t.turnId);
      }
      const last = c.turns.at(-1);
      this.pause(c);
      this.task(c, {
        planReady: undefined,
        turnId: last?.turnId ?? id(),
        state: last?.state ?? "stopped",
        startedAt: last?.startedAt,
        endedAt: last?.endedAt,
        reason: last?.reason,
        progress: undefined,
        summary: last ? this.remaining(last) : undefined,
        sessionId: undefined,
        commands: [],
        autoResume: false,
        resetsAt: undefined,
        pending: undefined,
        pendingUnclear: undefined,
        backingUp: undefined,
        backupSkipped: last?.backupSkipped,
        unread: false,
      });
    } else {
      if (cmd.type === "undo") {
        const valid = this.files.get(turnId) ?? [];
        if (
          !paths.length ||
          paths.some((p) => !valid.some((f) => f.change.path === p) || turn.undonePaths.includes(p))
        )
          return this.receipt(cmd, "failed", { error: "invalid_selection" });
        batches.push(paths);
        turn.undonePaths = [...turn.undonePaths, ...paths];
      } else {
        batches.pop();
        turn.undonePaths = turn.undonePaths.filter((p) => !paths.includes(p));
      }
      this.redos.set(turnId, batches);
      turn.undone = turn.undonePaths.length === this.files.get(turnId)?.length;
      turn.canRedo = batches.length > 0;
      this.publish({ type: "turn", turn });
      this.task(c, {
        sessionId: undefined,
        summary: turnId === c.task.turnId ? this.remaining(turn) : c.task.summary,
      });
    }
    return this.receipt(cmd);
  }

  private login(cmd: Extract<Command, { type: "login" }>): Promise<Receipt> {
    const agent = this.agent(cmd.agentId);
    this.receipt(cmd, "accepted");
    const finish = () => {
      this.pendingLogins.delete(cmd.commandId);
      if (this.loginError) {
        const error = this.loginError;
        this.loginError = undefined;
        return this.receipt(cmd, "failed", { error });
      }
      agent.status.login = "authenticated";
      this.publish({ type: "agent", ...agent });
      return this.receipt(cmd);
    };
    if (!this.slowLogin) return Promise.resolve(finish());
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(finish()), 15000);
      this.pendingLogins.set(cmd.commandId, () => {
        clearTimeout(timer);
        this.pendingLogins.delete(cmd.commandId);
        resolve(this.receipt(cmd, "interrupted", { error: "cancelled" }));
      });
    });
  }

  private goalTurn(c: Conversation, goal: Goal, intent?: Command) {
    const cmd = {
      type: "send" as const,
      taskId: c.task.taskId,
      commandId: intent?.commandId ?? id(),
      text: goal.text,
    };
    return this.start(cmd, undefined, intent ?? cmd, { goal }, goal.round + 1);
  }
  private changeGoal(c: Conversation, cmd: Extract<Command, { type: "set_goal" | "pause_goal" }>) {
    if (c.task.sideOf) throw new Error("unsupported");
    let goal: Goal | undefined;
    if (cmd.type === "set_goal") {
      if (cmd.goal)
        goal = {
          text: cmd.goal.text,
          maxRounds: cmd.goal.maxRounds ?? 10,
          round: 0,
          state: "active",
        };
    } else {
      const prev = required(c.task.goal);
      const reset = prev.state === "limit" || prev.state === "stuck";
      goal = {
        ...prev,
        state: cmd.paused ? "paused" : "active",
        round: reset && !cmd.paused ? 0 : prev.round,
      };
    }
    if (goal?.state === "active" && !busy(c.task.state)) return this.goalTurn(c, goal, cmd);
    this.task(c, { goal });
    return this.receipt(cmd);
  }
  private branch(c: Conversation, cmd: Extract<Command, { type: "branch" }>) {
    const { task: t } = c;
    if (!!t.sideOf !== !!cmd.sideProject) throw new Error("unsupported");
    if (
      cmd.sideProject &&
      (!this.project(cmd.sideProject).trusted ||
        t.state !== "completed" ||
        !cmd.entryId ||
        cmd.copy)
    )
      throw new Error("untrusted_project");
    if (!cmd.copy && !t.sideOf) this.checkWorkspace(t);
    if (this.conversations.has(cmd.newTaskId)) throw new Error("invalid_transition");
    const end = cmd.entryId
      ? c.entries.findIndex((e) => e.entryId === cmd.entryId)
      : cmd.completedOnly
        ? c.entries.findLastIndex(
            (e) =>
              e.kind === "message" &&
              e.role === "assistant" &&
              c.turns.some((r) => r.turnId === e.turnId && r.state === "completed" && !r.undone),
          )
        : c.entries.length - 1;
    if (end < 0 && (cmd.entryId || cmd.completedOnly)) throw new Error("not_found");
    const now = Date.now();
    const task = Task.parse({
      taskId: cmd.newTaskId,
      turnId: id(),
      createdAt: now,
      updatedAt: now,
      state: "completed",
      agentId: t.agentId,
      modelId: t.modelId,
      settings: t.settings,
      configOptions: t.configOptions,
      quota: t.quota,
      title: `${t.title}（另一份）`,
      forkedFrom: t.sideOf ?? t.taskId,
      projectDir: cmd.sideProject ?? t.projectDir,
      workDir: cmd.sideProject ?? t.workDir,
      workspace: cmd.sideProject ? { kind: "folder" } : t.workspace,
      ...(cmd.copy ? this.copy(t.projectDir, cmd.copy, "ready") : {}),
    });
    const entries = c.entries
      .slice(0, end + 1)
      .filter(
        (e) =>
          (e.kind === "message" && e.role !== "thought") ||
          (e.kind === "plan" && e.markdown && !e.removed),
      );
    const next: Conversation = { task, turns: [], entries: [], queue: [] };
    this.conversations.set(task.taskId, next);
    this.task(next);
    for (const e of entries)
      this.entry(next, {
        ...e,
        taskId: task.taskId,
        turnId: task.turnId,
        entryId: id(),
        attachments: undefined,
      });
    return this.receipt(cmd);
  }
  private answerPlan(
    c: Conversation,
    cmd: Extract<Command, { type: "accept_plan" | "dismiss_plan" }>,
  ) {
    const t = c.task;
    const entry = c.entries.find((e) => e.entryId === cmd.entryId);
    if (
      t.planReady !== cmd.entryId ||
      t.state !== "completed" ||
      entry?.kind !== "plan" ||
      entry.removed ||
      !entry.markdown?.trim()
    )
      throw new Error("stale_plan");
    if (cmd.type === "dismiss_plan") {
      this.task(c, { planReady: undefined, progress: undefined });
      return this.receipt(cmd);
    }
    this.checkWorkspace(t);
    const text = `请按以下已经同意的方案执行。\n\n${entry.markdown}`;
    const permission = cmd.permission ?? (cmd.newTaskId ? "ask" : t.permission);
    if (!cmd.newTaskId)
      return this.start(
        { type: "send", taskId: t.taskId, text, commandId: cmd.commandId },
        undefined,
        cmd,
        { permission },
      );
    return this.start(
      {
        type: "create",
        taskId: cmd.newTaskId,
        projectDir: t.projectDir,
        agentId: t.agentId,
        settings: t.settings,
        modelId: t.modelId,
        title: `${t.title}（另一份）`,
        text,
        commandId: cmd.commandId,
        permission,
      },
      undefined,
      cmd,
      { forkedFrom: t.taskId, workDir: t.workDir, workspace: t.workspace },
    );
  }
  private execute(cmd: Exclude<Command, { type: "login" }>): Receipt {
    switch (cmd.type) {
      case "create":
      case "send":
      case "continue":
      case "compact":
        return this.start(cmd);
      case "fork":
        throw new Error("unsupported");
      case "branch":
        return this.branch(this.conversation(cmd.taskId), cmd);
      case "ask_side": {
        const { task } = this.conversation(cmd.taskId);
        if (task.sideOf || !this.agent(task.agentId).status.capabilities.readOnly)
          throw new Error("unsupported");
        if (task.box === "archived") throw new Error("archived");
        this.checkWorkspace(task);
        return this.start(
          {
            type: "create",
            commandId: cmd.commandId,
            taskId: cmd.newTaskId,
            agentId: task.agentId,
            modelId: task.modelId,
            projectDir: task.projectDir,
            text: cmd.quote ? `${cmd.text}\n> ${cmd.quote}` : cmd.text,
          },
          undefined,
          cmd,
          { sideOf: task.taskId, workDir: task.workDir, workspace: task.workspace },
        );
      }
      case "accept_plan":
      case "dismiss_plan":
        return this.answerPlan(this.conversation(cmd.taskId), cmd);
      case "set_goal":
      case "pause_goal":
        return this.changeGoal(this.conversation(cmd.taskId), cmd);
      case "cancel_prepare_copy":
      case "prepare_copy":
        return this.receipt(cmd);
      case "attach_repo": {
        const { task } = this.conversation(cmd.taskId);
        if (task.workspace.kind !== "copy") throw new Error("invalid_copy");
        task.workspace.repositories = [
          ...(task.workspace.repositories ?? []),
          {
            root: cmd.projectDir,
            path: cmd.projectDir.split(/[\\/]/).at(-1) ?? "",
            branches: [],
            current: cmd.base,
          },
        ];
        this.publish({ type: "task", task });
        return this.receipt(cmd);
      }
      case "restore_copy": {
        const c = this.conversation(cmd.taskId);
        if (
          c.task.workspace.kind !== "copy" ||
          cmd.version !== c.task.turnId ||
          this.failure === "offline" ||
          !this.project(c.task.projectDir).trusted
        )
          throw new Error("source_changed");
        this.reconnected.add(cmd.taskId);
        this.updateWorkspace(c, { ...c.task.workspace, state: "ready" });
        return this.receipt(cmd);
      }
      case "clean_copy_cache": {
        const c = this.conversation(cmd.taskId);
        if (cmd.version !== "v1" || this.cleanedCache.has(c.task.workDir))
          throw new Error("source_changed");
        this.cleanedCache.add(c.task.workDir);
        return this.receipt(cmd);
      }
      case "put_back":
      case "undo_put_back":
      case "remove_copy":
        return this.updateCopy(this.conversation(cmd.taskId), cmd);
      case "trust":
      case "untrust":
      case "save_project":
      case "recover": {
        const p = this.project(cmd.projectDir);
        if (cmd.type === "recover") {
          this.receipt(cmd, "accepted");
          this.saveProject({ ...p, recoveryPending: true });
          const receipt = this.receipt(cmd);
          this.saveProject({ ...p, recoveryPending: false });
          return receipt;
        } else if (cmd.type === "save_project") {
          if (cmd.repositories !== undefined) p.repositories = cmd.repositories ?? undefined;
          p.pinned = cmd.pinned ?? p.pinned;
          if (cmd.displayName !== undefined) p.displayName = cmd.displayName ?? undefined;
          p.actions = cmd.actions ?? p.actions;
        } else p.trusted = cmd.type === "trust";
        this.saveProject(p);
        return this.receipt(cmd);
      }
      case "save_group": {
        const group = {
          ...this.groups.get(cmd.groupId),
          groupId: cmd.groupId,
          name: cmd.name,
          createdAt: this.groups.get(cmd.groupId)?.createdAt ?? Date.now(),
        };
        this.groups.set(cmd.groupId, group);
        this.publish({ type: "group", group });
        return this.receipt(cmd);
      }
      case "delete_group": {
        this.groups.delete(cmd.groupId);
        for (const c of this.conversations.values())
          if (c.task.groupId === cmd.groupId)
            this.sidebarChange(c.task, { groupId: undefined, manualOrder: undefined });
        this.publish({ type: "group_deleted", groupId: cmd.groupId });
        return this.receipt(cmd);
      }
      case "inspect":
      case "logout":
      case "refresh_quota": {
        const a = this.agent(cmd.agentId);
        this.receipt(cmd, "accepted");
        if (cmd.type === "logout") a.status.login = "unauthenticated";
        this.publish({ type: "agent", ...a });
        return this.receipt(cmd);
      }
      case "cancel_login":
        this.pendingLogins.get(cmd.loginCommandId)?.();
        return this.receipt(cmd);
      case "cleanup":
        this.receipt(cmd, "accepted");
        return this.receipt(cmd);
    }
    const c = this.conversation(cmd.taskId);
    const { task } = c;
    const preset =
      cmd.type === "set_box" && cmd.presetId
        ? this.presetTimes().find((p) => p.presetId === cmd.presetId)
        : undefined;
    if (cmd.type === "set_box" && cmd.presetId) {
      if (cmd.box !== "snoozed" || cmd.wakeAt !== undefined) throw new Error("invalid_snooze_time");
      if (!preset) throw new Error("unknown_preset");
    }
    if (cmd.type === "set_group" && cmd.groupId && !this.groups.has(cmd.groupId))
      throw new Error("unknown_group");
    if (
      cmd.type === "set_box" ||
      cmd.type === "pin" ||
      cmd.type === "set_group" ||
      cmd.type === "mark_read" ||
      cmd.type === "rename"
    ) {
      const revision = task.sidebarRevision ?? 0;
      if (cmd.expectedRevision !== undefined && cmd.expectedRevision !== revision)
        throw new Error("changed");
      task.sidebarRevision = revision + 1;
    }
    switch (cmd.type) {
      case "undo":
      case "redo":
      case "rewind":
        return this.restore(c, cmd);
      case "rename":
        this.task(c, { title: cmd.title.trim() });
        break;
      case "pin":
        this.task(c, {
          pinned: cmd.pinned,
          pinnedAt: cmd.pinned ? (cmd.pinnedAt ?? Date.now()) : undefined,
        });
        break;
      case "mark_read":
        this.task(c, { unread: cmd.unread });
        break;
      case "set_group":
        this.task(c, {
          groupId: cmd.groupId ?? undefined,
          manualOrder: task.groupId === (cmd.groupId ?? undefined) ? task.manualOrder : undefined,
        });
        break;
      case "set_box": {
        if (
          (cmd.box === "settled" &&
            (this.failure === "settle" ||
              (this.failure === "settle_partial" && task.taskId === "winter-c"))) ||
          (cmd.box === "active" && this.failure === "restore")
        )
          throw new Error("io_error");
        this.task(c, {
          box: cmd.box,
          settledBy: undefined,
          settledByPutBack: undefined,
          settledAt: cmd.box === "settled" ? Date.now() : undefined,
          wakeReason: undefined,
          wakeAt: cmd.box === "snoozed" ? (preset?.wakeAt ?? cmd.wakeAt) : undefined,
          wakeOnQuota: cmd.box === "snoozed" && !!cmd.wakeOnQuota,
        });
        break;
      }
      case "set_auto_resume":
        this.task(c, { autoResume: cmd.enabled });
        break;
      case "delete": {
        if (busy(task.state)) throw new Error("task_busy");
        this.events.length = 0;
        for (const { task: side } of this.conversations.values())
          if (side.sideOf === task.taskId) {
            clearTimeout(this.jobs.get(side.taskId));
            this.jobs.delete(side.taskId);
            this.conversations.delete(side.taskId);
            this.publish({ type: "task_deleted", taskId: side.taskId });
          }
        this.conversations.delete(task.taskId);
        this.publish({ type: "task_deleted", taskId: task.taskId });
        this.scheduleSides();
        break;
      }
      case "relocate": {
        const p = this.project(cmd.projectDir);
        if (!p.trusted) throw new Error("untrusted_project");
        this.saveProject({ ...p, missing: false });
        const old = task.projectDir;
        for (const x of this.conversations.values())
          if (x === c || (cmd.scope === "folder" && keyOf(old) === keyOf(x.task.projectDir)))
            this.task(x, {
              projectDir: p.projectDir,
              workDir: x.task.workspace.kind === "copy" ? x.task.workDir : p.projectDir,
              folderMissing: false,
            });
        break;
      }
      case "skip_backup": {
        if (!task.backingUp || task.recording || task.state !== "running")
          throw new Error("backup_not_running");
        this.snapshot(c, "before", true);
        Object.assign(current(c), {
          noBackup: true,
          backupSkipped: "user",
          before: undefined,
          backedUpAt: undefined,
        });
        this.task(c, { backingUp: undefined, backupSkipped: "user" });
        this.turn(c);
        if (!this.jobs.has(task.taskId)) this.play(c, this.work(c));
        break;
      }
      case "stop_command":
        throw new Error("unsupported");
      case "stop":
        for (const child of this.conversations.values())
          if (child.task.delegate?.rootTaskId === task.taskId && busy(child.task.state))
            this.finish(child, "stopped");
        this.pause(c);
        if (task.state === "quota_exhausted") {
          this.task(c, { autoResume: false });
          break;
        }
        if (!busy(task.state)) throw new Error("invalid_transition");
        if (task.state !== "queued") this.receipt(cmd, "accepted");
        this.finish(c, "stopped");
        break;
      case "approve":
      case "answer":
        return this.respond(c, cmd);
      case "steer":
        if (!active(task.state) || !this.agent(task.agentId).status.capabilities.steer)
          throw new Error("unsupported");
        this.receipt(cmd, "accepted");
        this.entry(c, {
          kind: "message",
          role: "steering",
          text: cmd.text,
          attachments: cmd.attachments,
        });
        break;
      case "enqueue":
      case "edit_queued":
      case "remove_queued":
      case "send_queued": {
        if (task.box === "archived" && cmd.type !== "remove_queued") throw new Error("archived");
        const { queueId, taskId } = cmd;
        const m = c.queue.find((x) => x.queueId === queueId);
        if (cmd.type === "enqueue") {
          if (m) throw new Error("duplicate_queue_id");
          const { text, attachments, when } = cmd;
          if (cmd.targetTurnId && cmd.targetTurnId !== task.turnId) throw new Error("changed");
          c.queue.push({
            taskId,
            queueId,
            text,
            attachments,
            when,
            targetTurnId: task.turnId,
            at: Date.now(),
            paused: false,
          });
        } else {
          if (!m) throw new Error("unknown_queue_id");
          if (cmd.type === "remove_queued") c.queue = c.queue.filter((x) => x !== m);
          else if (cmd.type === "edit_queued") {
            m.text = cmd.text;
            if (cmd.attachments !== undefined) m.attachments = cmd.attachments;
          } else {
            m.targetTurnId = task.turnId;
            m.when = "now";
            m.paused = false;
          }
        }
        this.queue(c);
        const receipt = this.receipt(cmd);
        const barrier = c.queue.findIndex((x) => x.paused);
        const ready = barrier < 0 ? c.queue : c.queue.slice(0, barrier);
        const next = ready.find((x) => x.when === "now" || x.when === "interrupt") ?? ready[0];
        if (next && (next.when === "now" || next.when === "interrupt" || !busy(task.state)))
          this.deliver(c, next.queueId);
        else if (cmd.type === "enqueue" && task.state === "running" && !this.jobs.has(taskId))
          this.play(c, this.work(c));
        return receipt;
      }
      case "set_permission": {
        if (cmd.permission === "auto" && !this.agent(task.agentId).status.capabilities.autoReview)
          throw new Error("unsupported_permission");
        this.task(c, { permission: cmd.permission });
        const result = this.receipt(cmd);
        const pending = c.entries.find(
          (e) => e.kind === "approval" && e.approval.status === "pending",
        );
        if (cmd.permission === "all" && pending?.kind === "approval") {
          const allow = pending.approval.options.find((o) => o.kind === "allow_once");
          if (allow)
            this.respond(
              c,
              {
                type: "approve",
                commandId: id(),
                taskId: cmd.taskId,
                requestId: pending.approval.requestId,
                optionId: allow.optionId,
              },
              true,
            );
        }
        return result;
      }
      case "set_config": {
        const configOptions = configured(task.configOptions, cmd.settings);
        const model = configOptions.find((o) => o.category === "model");
        this.receipt(cmd, "accepted");
        this.task(c, {
          configOptions,
          settings: { ...task.settings, ...cmd.settings },
          modelId: model?.type === "select" ? model.currentValue : task.modelId,
        });
        break;
      }
      case "switch_agent":
      case "clear_context": {
        if (this.project(task.projectDir).recoveryPending) throw new Error("recovery_pending");
        if (cmd.type === "clear_context" && busy(task.state)) throw new Error("task_busy");
        const switching = cmd.type === "switch_agent";
        const permissionReset = switching && task.permission !== "ask" ? true : undefined;
        const a = switching ? this.agent(cmd.agentId) : undefined;
        this.receipt(cmd, "accepted");
        this.pause(c);
        if (busy(task.state)) this.finish(c, "stopped");
        if (switching && a)
          Object.assign(task, {
            agentId: cmd.agentId,
            modelId: cmd.modelId,
            settings: cmd.settings ?? {},
            configOptions: a.status.configOptions,
            quota: { kind: "unknown" },
            permission: "ask",
          });
        this.entry(c, {
          kind: "divider",
          divider: switching
            ? "agent_changed"
            : cmd.disconnect
              ? "session_disconnected"
              : "context_cleared",
          permissionReset,
          agentId: switching ? cmd.agentId : undefined,
          modelId: switching ? cmd.modelId : undefined,
        });
        this.task(c, {
          commands: [],
          planReady: undefined,
          autoResume: false,
          resetsAt: undefined,
          sessionId: undefined,
        });
        break;
      }
    }
    return this.receipt(cmd);
  }
  private readonly writing?: (id: string, model: string) => boolean;
  private readonly preferences: () => AppSettings;
  private confirmedDays = 0;
  private readonly candidates = new Map<
    string,
    { days: number; expires: number; revisions: Map<string, string> }
  >();
  private readonly dismissed = new Set<string>();
  private readonly suggested = new Set<string>();
  private readonly copiedEntries = new Set<string>();
  private sidebarChange(t: Task, patch: Partial<Task>) {
    const changed =
      ("groupId" in patch && patch.groupId !== t.groupId) ||
      ("box" in patch && patch.box !== t.box);
    Object.assign(t, patch, { sidebarRevision: (t.sidebarRevision ?? 0) + Number(changed) });
    this.publish({ type: "task", task: t });
  }
  private eligible(days: number) {
    const all = [...this.conversations.values()];
    const occupied = new Set(
      all.filter((c) => busy(c.task.state)).map((c) => keyOf(c.task.workDir)),
    );
    return all
      .filter(
        ({ task: t, queue }) =>
          !t.sideOf &&
          !t.delegate &&
          !t.scheduleId &&
          t.box === "active" &&
          t.state === "completed" &&
          !t.pinned &&
          !t.neverSettle &&
          !t.unread &&
          !t.pending &&
          !t.planReady &&
          t.goal?.state !== "active" &&
          !t.autoResume &&
          !t.recording &&
          t.updatedAt <= Date.now() - 86400000 * days &&
          !occupied.has(keyOf(t.workDir)) &&
          !queue.length &&
          (t.workspace.kind === "folder" ||
            t.workspace.state === "removed" ||
            (t.workspace.state === "ready" && !this.unsaved(t))),
      )
      .map((c) => c.task);
  }
  private unsaved(task: Task) {
    const info = this.query({ type: "copies" });
    return (
      info.type !== "copies" ||
      !info.copies.some((c) => keyOf(c.workDir) === keyOf(task.workDir) && !c.unsaved)
    );
  }
  private presetTimes() {
    return this.preferences().snoozePresets.map(({ presetId, label, days, time }) => {
      const d = new Date();
      d.setDate(d.getDate() + days);
      d.setHours(Number(time.slice(0, 2)), Number(time.slice(3)), 0, 0);
      if (!days && d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
      return { presetId, label, wakeAt: d.getTime() };
    });
  }
  private flowQuery(
    q: Exclude<EngineQuery, Query | { type: "step_estimate" | "cancel_step_estimate" }>,
  ): Response {
    const { type } = q;
    switch (q.type) {
      case "snooze_times":
        return { type: q.type, times: this.presetTimes() };
      case "settlement_preview": {
        const previewId = id();
        const { days } = q;
        const tasks = this.eligible(days);
        const revisions = new Map(tasks.map((t) => [t.taskId, revisionOf(t)]));
        this.candidates.set(previewId, { days, revisions, expires: Date.now() + 10 * minute });
        return {
          type: q.type,
          days,
          previewId,
          candidates: tasks.map((t) => ({
            taskId: t.taskId,
            title: t.title,
            lastActivityAt: t.updatedAt,
            reason: "idle_completed",
          })),
        };
      }
      case "settlement_batches": {
        const groups = new Map<string, { batchId: string; at: number; taskIds: string[] }>();
        for (const { task: t } of this.conversations.values()) {
          if (!t.settledBy || t.box !== "settled") continue;
          const b = groups.get(t.settledBy) ?? {
            batchId: t.settledBy,
            at: t.settledAt ?? t.updatedAt,
            taskIds: [],
          };
          b.taskIds.push(t.taskId);
          groups.set(b.batchId, b);
        }
        return {
          type: q.type,
          confirmedDays: this.confirmedDays,
          batches: [...groups.values()].sort((a, b) => b.at - a.at),
        };
      }
      case "suggest_prompt": {
        const { turnId, taskId, revision } = q;
        if (!q.empty || q.dismiss) this.dismissed.add(turnId);
        const c = this.conversation(taskId);
        const mode = this.preferences().textModels.suggestion?.mode;
        const visible =
          mode &&
          mode !== "off" &&
          this.suggested.has(turnId) &&
          !this.dismissed.has(turnId) &&
          c.task.turnId === turnId &&
          maySuggest(c.task) &&
          !c.queue.length;
        return {
          type: q.type,
          taskId,
          turnId,
          revision,
          ...(visible
            ? {
                text: "把刚才改过的地方再检查一遍，列出还需要我确认的事。",
                source: "native" as const,
              }
            : {}),
        };
      }
      case "prompt_history": {
        const rows = [...this.conversations.values()]
          .filter((c) => !q.taskId || c.task.taskId === q.taskId)
          .flatMap((c) =>
            c.entries.flatMap((e) => {
              if (
                e.kind !== "message" ||
                !(e.role === "user" || e.role === "steering") ||
                this.copiedEntries.has(e.entryId) ||
                !e.text ||
                c.task.delegate ||
                c.task.scheduleId
              )
                return [];
              const origin = this.intents.get(e.turnId);
              if (
                origin &&
                ["set_goal", "accept_plan", "compact", "continue"].includes(origin.type)
              )
                return [];
              const attachments = (e.attachments ?? []).filter(
                (a) =>
                  a.type === "image" ||
                  (this.project(c.task.projectDir).trusted &&
                    !c.task.folderMissing &&
                    !/^([\\/]|[a-z]:)/i.test(a.path) &&
                    !a.path.split(/[\\/]/).includes("..")),
              );
              return [
                {
                  entryId: e.entryId,
                  taskId: e.taskId,
                  text: e.text,
                  at: e.at,
                  attachments,
                  unavailable:
                    (e.attachments?.length ?? 0) -
                    attachments.length +
                    (this.failure === "history" && e.taskId === "done" ? 1 : 0),
                },
              ];
            }),
          )
          .sort((a, b) => b.at - a.at);
        const start = q.beforeEntryId
          ? rows.findIndex((r) => r.entryId === q.beforeEntryId) + 1
          : 0;
        const items = rows.slice(start, start + (q.limit ?? 20));
        return {
          type: q.type,
          items,
          nextBeforeEntryId: start + items.length < rows.length ? items.at(-1)?.entryId : undefined,
        };
      }
      case "generate_text": {
        const model = this.preferences().textModels[q.purpose];
        if (
          q.purpose === "title" &&
          model?.mode === "service" &&
          this.writing?.(model.serviceId, model.modelId)
        ) {
          return {
            type: q.type,
            requestId: q.requestId,
            source: "model",
            text: `优化${q.input.replace(/^(帮我|请)/, "").slice(0, 22)}`,
          };
        }
        return {
          type: q.type,
          requestId: q.requestId,
          source: "local",
          text: q.input.slice(0, 80),
        };
      }
      default:
        throw new Error(`mock_missing_${type}`);
    }
  }
  private flowCommand(cmd: Exclude<EngineCommand, Command>): Receipt {
    switch (cmd.type) {
      case "set_auto_settle": {
        this.task(this.conversation(cmd.taskId), { neverSettle: !cmd.enabled });
        return this.receipt(cmd);
      }
      case "confirm_settlement": {
        const row = this.candidates.get(cmd.previewId);
        this.candidates.delete(cmd.previewId);
        if (
          !row ||
          row.days !== this.preferences().autoSettleDays ||
          row.expires <= Date.now() ||
          this.failure === "stale_preview"
        )
          throw new Error("stale_preview");
        const settlementId = id(),
          affected: string[] = [];
        this.confirmedDays = row.days;
        for (const t of this.eligible(row.days)) {
          if (row.revisions.get(t.taskId) !== revisionOf(t)) continue;
          this.sidebarChange(t, { box: "settled", settledBy: settlementId, settledAt: Date.now() });
          affected.push(t.taskId);
        }
        return this.receipt(cmd, "done", {
          affected,
          settlementId: affected.length ? settlementId : undefined,
        });
      }
      case "undo_settlement": {
        const affected: string[] = [];
        for (const { task: t } of this.conversations.values()) {
          if (t.box !== "settled" || t.settledBy !== cmd.batchId) continue;
          this.sidebarChange(t, { box: "active", settledBy: undefined, settledAt: undefined });
          affected.push(t.taskId);
        }
        return this.receipt(cmd, "done", { affected });
      }
      case "move_task":
        return this.rehome(cmd);
      case "move_group": {
        const group = this.groups.get(cmd.groupId);
        if (!group) throw new Error("unknown_group");
        const others = [...this.groups.values()].filter((g) => g !== group).sort(byOrder);
        const pos = cmd.anchor
          ? others.findIndex((g) => g.groupId === cmd.anchor?.id)
          : others.length;
        if (pos < 0) throw new Error("stale_anchor");
        others.splice(pos + Number(cmd.anchor?.side === "after"), 0, group);
        others.forEach((g, manualOrder) => {
          if (g.manualOrder === manualOrder) return;
          g.manualOrder = manualOrder;
          this.publish({ type: "group", group: g });
        });
        return this.receipt(cmd);
      }
      case "move_tasks": {
        const groupId = cmd.groupId ?? undefined;
        const selected = new Set(cmd.taskIds);
        const anchor = cmd.anchor && this.conversations.get(cmd.anchor.id)?.task;
        const invalid =
          groupId && !this.groups.has(groupId)
            ? "unknown_group"
            : cmd.anchor &&
                (!anchor ||
                  anchor.sideOf ||
                  anchor.delegate ||
                  anchor.groupId !== groupId ||
                  selected.has(anchor.taskId))
              ? "stale_anchor"
              : undefined;
        const moved: Task[] = [];
        const results = cmd.taskIds.map((taskId, i) => {
          const t = this.conversations.get(taskId)?.task;
          if (!t) return { taskId, error: "not_found" };
          if (t.sideOf || t.delegate) return { taskId, error: "unsupported" };
          if (invalid) return { taskId, error: invalid };
          if (i === 1 && this.failure === "partial_move") return { taskId, error: "task_busy" };
          moved.push(t);
          return { taskId };
        });
        if (moved.length) {
          const dest = [...this.conversations.values()]
            .map((c) => c.task)
            .filter((t) => !t.sideOf && !t.delegate && !moved.includes(t) && t.groupId === groupId)
            .sort(byOrder);
          dest.splice(
            anchor ? dest.indexOf(anchor) + Number(cmd.anchor?.side === "after") : dest.length,
            0,
            ...moved,
          );
          dest.forEach((t, manualOrder) => {
            if (t.manualOrder !== manualOrder || t.groupId !== groupId)
              this.sidebarChange(t, { manualOrder, groupId });
          });
        }
        return this.receipt(cmd, moved.length ? "done" : "failed", { results });
      }
    }
  }
  private rehome(cmd: Extract<EngineCommand, { type: "move_task" }>) {
    const { taskId, newTaskId, projectDir } = cmd;
    const c = this.conversation(taskId);
    const t = c.task;
    if (t.sideOf || t.delegate) throw new Error("unsupported");
    if (t.turnId !== cmd.turnId) throw new Error("changed");
    if (t.scheduleId) throw new Error("schedule_in_use");
    if (keyOf(t.projectDir) === keyOf(projectDir)) throw new Error("same_project");
    if (t.box !== "active") throw new Error("inactive_task");
    if (this.conversations.has(newTaskId)) throw new Error("duplicate_task");
    const sides = [...this.conversations.values()].filter((s) => s.task.sideOf === taskId);
    if (
      [c, ...sides].some(
        ({ task, queue }) =>
          busy(task.state) ||
          task.pending ||
          task.planReady ||
          task.goal?.state === "active" ||
          task.autoResume ||
          queue.length,
      )
    )
      throw new Error("task_busy");
    if (t.workspace.kind === "copy" && t.workspace.state !== "removed" && this.unsaved(t))
      throw new Error("unsaved_copy");
    const p = this.project(projectDir);
    if (!p.trusted || p.missing) throw new Error("not_trusted");
    const now = Date.now();
    const skipped = new Set(
      c.turns.filter((turn) => turn.undone || turn.undonePaths.length).map((turn) => turn.turnId),
    );
    const copies = new Map<string, Turn>();
    const entries = c.entries.flatMap((e) => {
      if (
        skipped.has(e.turnId) ||
        !(
          (e.kind === "message" && e.role !== "thought") ||
          (e.kind === "plan" && e.markdown && !e.removed) ||
          e.kind === "divider"
        )
      )
        return [];
      const turn =
        copies.get(e.turnId) ??
        Turn.parse({
          turnId: id(),
          taskId: newTaskId,
          startedAt: e.at,
          state: "completed",
          skipped: [],
          undone: false,
        });
      turn.endedAt = e.at;
      copies.set(e.turnId, turn);
      const entryId = id();
      this.copiedEntries.add(entryId);
      return [
        Entry.parse({
          ...e,
          entryId,
          taskId: newTaskId,
          turnId: turn.turnId,
          attachments: undefined,
        }),
      ];
    });
    const task = Task.parse({
      taskId: newTaskId,
      turnId: entries.at(-1)?.turnId ?? id(),
      state: "completed",
      title: t.title,
      agentId: t.agentId,
      modelId: t.modelId,
      groupId: t.groupId,
      projectDir,
      workDir: projectDir,
      createdAt: now,
      updatedAt: now,
      pinned: t.pinned,
      pinnedAt: t.pinnedAt,
      manualOrder: t.manualOrder,
      batchId: t.batchId,
      neverSettle: t.neverSettle,
      quota: { kind: "unknown" },
      forkedFrom: taskId,
    });
    const next = { task, turns: [...copies.values()], entries, queue: [] };
    this.conversations.set(newTaskId, next);
    for (const s of sides) this.sidebarChange(s.task, { box: "archived" });
    this.sidebarChange(t, {
      box: "archived",
      pinned: false,
      pinnedAt: undefined,
      manualOrder: undefined,
      batchId: undefined,
    });
    this.saveProject({ ...p, lastUsedAt: now });
    this.task(next);
    for (const turn of next.turns) this.publish({ type: "turn", turn });
    for (const entry of entries) this.publish({ type: "entry", entry });
    return this.receipt(cmd);
  }
  settingsChanged(previous: AppSettings, next: AppSettings) {
    if (previous.autoSettleDays !== next.autoSettleDays) this.confirmedDays = 0;
  }
  private estimates = new Set<string>();
  private async estimate(
    message: Extract<EngineRequest, { type: "step_estimate" | "cancel_step_estimate" }>,
  ): Promise<Response> {
    WorkflowQuery.parse(message);
    const { requestId } = message;
    if (this.failure === "not_implemented") throw new Error("not_implemented");
    if (message.type === "cancel_step_estimate")
      return { type: message.type, requestId, cancelled: this.estimates.delete(requestId) };
    this.estimates.add(requestId);
    if (message.days) await new Promise((resolve) => setTimeout(resolve, 180));
    const cancelled = !this.estimates.delete(requestId);
    if (!cancelled && this.failure === "estimate" && message.days) throw new Error("io_error");
    const days = message.days ?? 0;
    const count = cancelled || !days ? 0 : days === 30 ? 1286 : 264;
    return { type: "step_estimate", requestId, days, count, bytes: count * 16384, cancelled };
  }
  private drafts = mockDrafts();
  async request(message: EngineRequest): Promise<Response> {
    if (message.type === "step_estimate" || message.type === "cancel_step_estimate")
      return this.estimate(message);
    const cmd = EngineRequest.parse(message);
    if (cmd.type === "draft") return this.drafts(cmd);
    if (!("commandId" in cmd)) {
      switch (cmd.type) {
        case "step_estimate":
        case "cancel_step_estimate":
          return this.estimate(cmd);
        case "snooze_times":
        case "settlement_batches":
        case "settlement_preview":
        case "prompt_history":
        case "suggest_prompt":
        case "generate_text":
          return structuredClone(this.flowQuery(cmd));
        default:
          return structuredClone(this.query(cmd));
      }
    }
    if ("text" in cmd) {
      const error = inputError(cmd.text, "attachments" in cmd ? cmd.attachments : undefined);
      if (error) throw new Error(error);
    }
    if ("goal" in cmd && cmd.goal && tooLong(cmd.goal.text)) throw new Error("message_too_long");
    const prior = this.receipts.get(cmd.commandId);
    if (prior && JSON.stringify(prior.command) !== JSON.stringify(cmd))
      throw new Error("command_id_reused");
    if (prior) return structuredClone(prior.receipt);
    switch (cmd.type) {
      case "set_auto_settle":
      case "move_tasks":
      case "move_group":
      case "move_task":
      case "undo_settlement":
      case "confirm_settlement":
        return structuredClone(this.flowCommand(cmd));
    }
    if (cmd.type === "put_back" || cmd.type === "undo_put_back" || cmd.type === "remove_copy") {
      try {
        return structuredClone(this.execute(cmd));
      } catch (e) {
        return structuredClone(
          this.receipt(cmd, "failed", { error: e instanceof Error ? e.message : "io_error" }),
        );
      }
    }
    return structuredClone(cmd.type === "login" ? await this.login(cmd) : this.execute(cmd));
  }
}
function progress(steps: Step[]) {
  const i = steps.findIndex((s) => s.status === "in_progress");
  const step = steps[i];
  return step ? { current: i + 1, total: steps.length, label: step.content } : undefined;
}

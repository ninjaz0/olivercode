import {
  type AppClient,
  type ForgeAction,
  type ForgeApi,
  type ForgeDetail,
  type ForgeDraft,
  type ForgeFilter,
  type ForgeLink,
  type ForgePull,
  type ForgeReceipt,
  type ForgeRepo,
  ServiceError,
} from "@olivercode/contracts";

const oid = (i: number) => ((i * 2654435761) >>> 0).toString(16).padStart(8, "0").repeat(5);
const repo = { host: "github.com", owner: "olive-studio", name: "coffee" };
const account = "olive";
const access: ForgeDetail["access"] = {
  id: "coffee",
  defaultBranch: "main",
  private: true,
  methods: ["squash", "merge", "rebase"],
  abilities: [
    "read",
    "open",
    "comment",
    "review",
    "request",
    "edit",
    "view",
    "run",
    "merge",
    "queue",
    "auto",
    "deleteBranch",
    "revert",
    "upload",
  ],
};
function samples(): ForgePull[] {
  return (
    [
      [42, "首页加预约表单", "olivercode/预约表单", account, "running"],
      [41, "价目表换成新版", "olivercode/价目表", account, "passed"],
      [39, "菜单页图片压缩", "图片压缩", "zhou", "failed"],
      [38, "升级地图组件", "地图", "zhou", "passed"],
      [35, "换掉旧字体", "字体", "lin", "passed"],
    ] as const
  ).map(([number, title, headBranch, author, checks], i) => ({
    number,
    title,
    headBranch,
    author,
    checks,
    id: String(number),
    state: number === 35 ? "merged" : "open",
    head: oid(number),
    base: oid(number === 38 ? 41 : 0),
    baseBranch: number === 38 ? "olivercode/价目表" : "main",
    draft: false,
    updatedAt: Date.now() - ([0, 8400000, 86400000, 172800000, 604800000][i] ?? 0),
    source: repo,
    review: number === 41 ? "approved" : "required",
    ready: number === 41,
    requested: author === "zhou",
    labels: [i === 0 ? "功能" : "改进"],
  }));
}
export function forgeBranch(scene: string) {
  if (scene === "tpr" || scene === "prcommit") return "olivercode/价目表";
  if (["pr", "prcode", "prck", "prmg", "prgd"].includes(scene)) return "olivercode/预约表单";
}
export function forgeMock(
  params: URLSearchParams,
  git: AppClient["git"],
  engine: AppClient["engine"],
  sites: import("@olivercode/contracts").ForgeSite[] = [],
): AppClient["forge"] {
  const custom: import("@olivercode/contracts").ForgeSite | undefined = params.has("siteDemo")
    ? {
        repo: {
          host: "git.example.invalid",
          owner: "门店/商城",
          name: "咖啡店网站",
          site: { id: crypto.randomUUID(), origin: "https://git.example.invalid", kind: "gitlab" },
        },
        account,
        write: true,
        publish: true,
        auth: "cli",
        issues: false,
      }
    : undefined;
  const activeRepo = custom?.repo ?? repo;
  const pulls = samples(),
    items = new Map<number, ForgeDetail>(),
    plans = new Map<string, ForgeAction>();
  const drafts = new Map<string, ForgeDraft>(),
    views = new Map<string, ForgeFilter>();
  let active = account,
    installed = params.get("failure") !== "gh",
    selected: string | undefined;
  const pending = new Map<string, { kind: string; host: string; account?: string }>();
  const links: ForgeLink[] = pulls.slice(0, 2).map((p) => ({
    repo: activeRepo,
    account,
    number: p.number,
    taskId: p.number === 42 ? "form" : "done",
    state: p.state,
    head: p.head,
    checks: p.checks,
  }));
  const listeners = new Set<(e: ReturnType<typeof ForgeApi.events.parse>) => void>();
  function changed() {
    for (const f of listeners) f({ type: "links" });
  }
  function invalid(): never {
    throw new ServiceError("stale_plan");
  }
  function detail(n: number): ForgeDetail {
    const existing = items.get(n);
    if (existing) return existing;
    const p = pulls.find((x) => x.number === n) ?? invalid(),
      form = n === 42;
    const files = [
      [
        "首页.html",
        form
          ? '@@ -18,2 +18,7 @@\n </section>\n+<form id="预约">\n+  <input type="date" required>\n+  <input type="number" min="1">\n+  <button>预约座位</button>\n+</form>\n </main>'
          : '@@ -12,4 +12,5 @@\n <section class="menu">\n   <h2>今日价目</h2>\n-  <img src="价目表.jpg">\n+  <ul id="价目表"></ul>\n+  <script src="脚本/价目.js"></script>\n </section>',
      ],
      [
        form ? "脚本/预约表单.js" : "脚本/价目.js",
        form
          ? '@@ -36,0 +36,3 @@\n+const today = new Date();\n+const date = document.querySelector("[type=date]");\n+date.min = today.toISOString().slice(0, 10);'
          : '@@ -0,0 +1,8 @@\n+const items = [\n+  ["美式", 22], ["拿铁", 28], ["手冲", 36]\n+];\n+for (const [name, price] of items) {\n+  const row = document.createElement("li");\n+  row.textContent = name + "  ¥" + price;\n+  document.getElementById("价目表").append(row);\n+}',
      ],
      [
        "样式/样式.css",
        "@@ -32,3 +32,4 @@\n .menu {\n-  width: 960px;\n+  max-width: 960px;\n+  margin: 0 auto;\n }",
      ],
    ] as const;
    const d: ForgeDetail = {
      ...p,
      access,
      body: form
        ? "首页的价目表下方增加了预约表单，顾客可以选择日期、填写人数和电话。\n\n•  改了 3 个文件\n•  电脑和手机大小都打开看过"
        : `${p.title}。\n\n•  改了 3 个文件\n•  电脑和手机大小都打开看过`,
      additions: form ? 10 : 12,
      deletions: form ? 1 : 2,
      mergeable: p.checks === "passed" ? "clean" : n === 39 ? "conflict" : "blocked",
      auto: false,
      queued: false,
      reviewers: ["zhou"],
      commits: [form ? "加上日期和人数" : "把价目表改成文字", "写提交和检查", "适配手机"].map(
        (subject, i) => ({ subject, oid: i ? oid(i) : p.head, author: p.author }),
      ),
      files: files.map(([path, patch], i) => ({
        path,
        patch,
        additions: patch.split("\n").filter((x) => x.startsWith("+")).length,
        deletions: patch.split("\n").filter((x) => x.startsWith("-")).length,
        fingerprint: String(i),
        viewed: "unviewed",
      })),
      runs: ["类型检查", "自动测试", "打包"].map((name, i) => ({
        id: i + 1,
        name,
        attempt: 1,
        state: i === 1 ? p.checks : "passed",
        source: "olive-studio/coffee",
      })),
      artifacts: [{ id: 1, name: "网站预览.zip", bytes: 1256200, expired: false }],
      threads: form
        ? [
            {
              id: "T1",
              version: "v1",
              path: files[1][0],
              side: "RIGHT",
              line: 38,
              context: files[1][1],
              resolved: false,
              outdated: false,
              canResolve: true,
              canReopen: false,
              canReply: true,
              incomplete: false,
              comments: [
                {
                  id: "C1",
                  author: "zhou",
                  at: Date.now() - 1000000,
                  body: "这里要防止空值，找不到日期输入框时先返回。",
                },
              ],
            },
            {
              id: "T2",
              version: "v2",
              path: files[0][0],
              side: "LEFT",
              line: 16,
              context: "-  <input type=number>",
              resolved: false,
              outdated: true,
              canResolve: true,
              canReopen: false,
              canReply: true,
              incomplete: false,
              comments: [
                { id: "C2", author: "lin", at: Date.now() - 86400000, body: "人数最少是 1 位。" },
              ],
            },
          ]
        : [],
      timeline: form
        ? []
        : [
            {
              id: "1",
              author: "zhou",
              body: "「手冲」要不要写个大概价格？",
              kind: "commented",
              at: Date.now() - 1000000,
            },
          ],
      incomplete: [],
      stack: n === 38 || n === 41 ? pulls.filter((x) => x.number === 41 || x.number === 38) : [],
      canPushBack: "allowed",
      checkedAt: Date.now(),
    };
    items.set(n, d);
    return d;
  }
  const scope = (s: { repo: ForgeRepo; account: string; number: number }) =>
    [s.repo.host, s.repo.owner, s.repo.name, s.account, s.number].join("/");
  const draftKey = (s: Parameters<AppClient["forge"]["draft"]>[0]) =>
    [scope(s), s.kind, s.head, s.base, s.threadId].join("/");
  const id = () => ({
    planId: crypto.randomUUID(),
    expiresAt: Date.now() + 300000,
    version: "demo",
  });
  if (custom) sites.push(custom);
  const api: AppClient["forge"] = {
    async sites() {
      return { sites };
    },
    async connectSite(input) {
      const origin = new URL(input.origin);
      const row: import("@olivercode/contracts").ForgeSite = {
        repo: {
          host: origin.hostname,
          owner: input.owner,
          name: input.name,
          site: {
            kind: input.kind,
            origin: origin.href.replace(/\/+$/, ""),
            id: crypto.randomUUID(),
          },
        },
        auth: input.secret ? "token" : "cli",
        account: "qing",
        write: input.write,
        publish: input.publish,
        issues: input.issues,
      };
      sites.push(row);
      return row;
    },
    async forgetSite({ id }) {
      const index = sites.findIndex((s) => s.repo.site.id === id);
      if (index >= 0) sites.splice(index, 1);
      return { ok: true };
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async target({ taskId }) {
      const rows = await engine.request({ type: "tasks" });
      const workDir =
        rows.type === "tasks" ? rows.tasks.find((x) => x.taskId === taskId)?.workDir : undefined;
      return {
        repo: activeRepo,
        url: `https://${repo.host}/${repo.owner}/${repo.name}.git`,
        workDir: "D:\\咖啡店网站",
        branch: forgeBranch(params.get("scene") ?? "") ?? "main",
        head: (await git.commits({ workDir: workDir ?? "demo" })).head ?? oid(2),
      };
    },
    async connection({ host }) {
      return {
        host,
        installed,
        active,
        selected,
        version: installed ? "2.85.0" : undefined,
        accounts: installed
          ? [account, "olive-lab"].map((login) => ({
              login,
              valid: true,
              active: login === active,
              storage: login === account ? "secure" : "plaintext",
            }))
          : [],
        api: !installed ? "missing" : selected && selected !== active ? "mismatch" : "ok",
        git: installed ? "verified" : "unknown",
        access,
      };
    },
    async setupPlan(input) {
      const k = id();
      pending.set(k.planId, input);
      return { ...k, ...input, release: "2.85.0" };
    },
    async setup(input) {
      const op = pending.get(input.planId) ?? invalid();
      pending.delete(input.planId);
      if (op.kind === "login") {
        for (const f of listeners)
          f({ type: "device", code: "4F2A-9C7D", actionId: input.actionId });
        await new Promise((done) => setTimeout(done, 6000));
      }
      installed = true;
      active = op.account ?? active;
      return api.connection({ host: op.host });
    },
    async cancel() {
      return { ok: true };
    },
    async select(s) {
      selected = s.account;
      return { ok: true };
    },
    async list(s) {
      if (params.get("failure") === "forge") throw new ServiceError("offline");
      return {
        pulls: s.page === 1 ? structuredClone(pulls) : [],
        checkedAt: Date.now(),
        more: false,
      };
    },
    async detail(s) {
      const d = structuredClone(detail(s.number));
      if (s.repo.site) {
        d.access.abilities = ["read", "comment"];
        d.access.methods = [];
        d.stack = [];
        d.threads = [];
        d.source = null;
        d.commits = [];
        d.artifacts = [];
        d.webUrl = `${s.repo.site.origin}/${s.repo.owner}/${s.repo.name}/-/merge_requests/${s.number}`;
      }
      return d;
    },
    async commit(s) {
      return { files: detail(s.number).files.slice(0, 1), incomplete: false };
    },
    async log() {
      return {
        text: "自动测试 · 预约表单\n✓ 不能选过去的日子\n× 提交失败时，应显示重试按钮\n\n共 18 项，通过 17 项。",
        truncated: false,
      };
    },
    async plan(s) {
      const k = id(),
        a = s.action;
      plans.set(k.planId, a.kind === "publish" ? { ...a, public: !!a.public } : a);
      const d = detail("number" in a ? a.number : 42);
      return {
        ...k,
        ...s,
        action: a.kind === "publish" ? { ...a, public: !!a.public } : a,
        threadTargets:
          a.kind === "threads"
            ? a.edits.map((e) => {
                const t =
                  d.threads.find((t) => t.id === e.threadId && t.version === e.version) ??
                  invalid();
                return { ...t, excerpt: t.comments[0]?.body ?? "" };
              })
            : undefined,
        private: a.kind !== "publish" || !a.public,
        copyConnection:
          a.kind === "copy" && params.has("gitAuth")
            ? {
                ...id(),
                host: repo.host,
                method: "https",
                helper: "GitHub CLI",
                fingerprints: [],
                approved: false,
              }
            : undefined,
        branch: d.headBranch,
        baseBranch: d.baseBranch,
        base: d.base,
        source: repo,
        canPushBack: "allowed",
        mergeMessage:
          (a.kind === "merge" || a.kind === "auto") && a.removeCredits ? d.body : undefined,
        replayBranches:
          a.kind === "replay" ? ["main", ...d.stack.map((x) => x.headBranch)] : undefined,
        commits: a.kind === "publish" || a.kind === "upload" ? d.commits : [],
        sensitive: [],
      };
    },
    async execute(input) {
      const a = plans.get(input.planId) ?? invalid();
      plans.delete(input.planId);
      if (a.kind === "publish") return { outcome: "created" };
      if (a.kind === "upload") return { outcome: "uploaded" };
      if (a.kind === "open") return { outcome: "opened", number: 42, linked: true };
      const d = detail(a.number);
      let outcome: ForgeReceipt["outcome"] = "done";
      switch (a.kind) {
        case "stack": {
          const layers = a.layers.map(({ number }) => {
            const item = detail(number);
            if (a.operation === "merge" || a.operation === "close")
              item.state = a.operation === "merge" ? "merged" : "closed";
            else item.auto = a.operation === "auto";
            const row = pulls.find((x) => x.number === number);
            if (row) row.state = item.state;
            for (const l of links) if (l.number === number) l.state = item.state;
            return { number, outcome: "done" as const };
          });
          changed();
          return { outcome: "done", layers };
        }
        case "maintainers":
          d.maintainerCanModify = a.allow;
          break;
        case "edit":
          d.title = a.title;
          d.body = a.body;
          break;
        case "ready":
        case "draft":
          d.draft = a.kind === "draft";
          break;
        case "merge":
          d.state = "merged";
          outcome = "merged";
          break;
        case "auto":
        case "cancelAuto":
          d.auto = a.kind === "auto";
          break;
        case "queue":
        case "dequeue":
          d.queued = a.kind === "queue";
          break;
        case "close":
        case "reopen":
          d.state = a.kind === "close" ? "closed" : "open";
          break;
        case "view":
          for (const file of d.files)
            if (file.path === a.path) file.viewed = a.viewed ? "viewed" : "unviewed";
          break;
        case "request":
          d.reviewers.push(...a.reviewers);
          break;
        case "threads":
          for (const edit of a.edits) {
            const t =
              d.threads.find((t) => t.id === edit.threadId && t.version === edit.version) ??
              invalid();
            if (edit.body)
              t.comments.push({
                id: crypto.randomUUID(),
                author: account,
                body: edit.body,
                at: Date.now(),
              });
            t.resolved = edit.resolved ?? t.resolved;
            t.canResolve = !t.resolved;
            t.canReopen = t.resolved;
            t.version = crypto.randomUUID();
          }
          break;
        case "comment":
        case "review":
          d.timeline.push({
            id: crypto.randomUUID(),
            at: Date.now(),
            kind: "commented",
            author: account,
            body: a.body,
          });
          break;
        case "copy":
          links.unshift({
            head: d.head,
            repo,
            account,
            number: d.number,
            taskId: "done",
            state: d.state,
            checks: d.checks,
            branch: d.headBranch,
            title: d.title,
            reviewTask: a.reviewTask,
          });
          changed();
          return { outcome: "copied", taskId: "done", linked: true, number: d.number };
        case "deleteBranch":
          d.canPushBack = "deleted";
          break;
        case "approveRun":
        case "rerun":
          for (const run of d.runs)
            if (run.id === a.runId) {
              run.state = "running";
              run.attempt++;
            }
          break;
      }
      const row = pulls.find((x) => x.number === d.number);
      if (row) {
        row.title = d.title;
        row.state = d.state;
        row.draft = d.draft;
      }
      for (const l of links) if (l.number === d.number) l.state = d.state;
      changed();
      return { outcome, number: d.number };
    },
    async views() {
      return { views: [...views].map(([name, filter]) => ({ name, filter })) };
    },
    async saveView({ name, filter }) {
      if (filter) views.set(name, filter);
      else views.delete(name);
      return { ok: true };
    },
    async draft(s) {
      return { draft: drafts.get(draftKey(s)) };
    },
    async saveDraft(s) {
      if (s.draft) drafts.set(draftKey(s), s.draft);
      else drafts.delete(draftKey(s));
      return { ok: true };
    },
    async links() {
      return { links: structuredClone(links) };
    },
    async link(s) {
      const i = links.findIndex((x) => x.taskId === s.taskId && scope(x) === scope(s));
      if (i >= 0) links.splice(i, 1);
      if (!s.remove) {
        const d = detail(s.number);
        links.push({ ...s, state: d.state, checks: d.checks, head: d.head });
      }
      changed();
      return { ok: true };
    },
    async watch(s) {
      const l = links.find((x) => x.taskId === s.taskId && scope(x) === scope(s));
      if (l) l.watch = s.watch ?? undefined;
      changed();
      return { ok: true };
    },
    async guide() {
      return {};
    },
    async assist(s) {
      return {
        head: s.head,
        source: "model",
        text: "先看表单长什么样 · 首页.html\n加了日期、人数和电话三个空，放在价目下面。\n\n再看怎么检查和提交 · 脚本/预约表单.js\n不能选过去的日子，提交失败会提示。\n\n最后看手机上的样子 · 样式/样式.css\n窄屏时排成一列。",
      };
    },
  };
  return api;
}

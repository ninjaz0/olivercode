// In-memory scenes. No shell commands, disk writes or connections.
import {
  type AppClient,
  type FileDiff,
  type GitApi,
  type GitCommit,
  type GitCommitPlan,
  type GitMove,
  ServiceError,
} from "@olivercode/contracts";

const oid = (n: number) => ((n * 2654435761) >>> 0).toString(16).padStart(8, "0").repeat(5);
const uuid = () => crypto.randomUUID();
const key = () => ({ planId: uuid(), version: uuid() });
const main = "refs/heads/main";
const file = (path: string, before: string | undefined, after: string): FileDiff => ({
  change: { path, kind: before ? "modified" : "added", binary: false },
  before,
  after,
});
const sample = [
  file("首页.html", '<img src="价目表.jpg">\n', '<ul id="价目表"></ul>\n'),
  file("脚本/价目.js", undefined, "const items = [['美式',22],['拿铁',28]]\n"),
  file("样式/样式.css", ".menu { width: 960px; }\n", ".menu { display: grid; gap: 12px; }\n"),
  file("说明.md", "价目表是图片\n", "价目改这里 · 脚本/价目.js\n"),
];
function scene(empty = false) {
  const commits: GitCommit[] = empty
    ? []
    : [
        {
          oid: oid(2),
          author: "协作者",
          subject: "补上门店营业时间",
          at: Date.now() - 600000,
          identity: "other",
        },
        {
          oid: oid(1),
          author: "我",
          subject: "建好首页",
          at: Date.now() - 2400000,
          identity: "mine",
        },
      ];
  return {
    files: empty ? [] : [...sample],
    branch: "main",
    branches: ["main", "menu/mobile"],
    commits,
    uploaded: Math.min(commits.length, 1),
    refreshedAt: undefined as number | undefined,
  };
}
export function gitMock(params: URLSearchParams, initialBranch?: string): AppClient["git"] {
  let failRead = params.get("failure") === "git-read";
  const large = params.has("gitLfs")
    ? file(
        "图片/价目表.psd",
        undefined,
        "version https://git-lfs.github.com/spec/v1\noid sha256:" +
          "a".repeat(64) +
          "\nsize 32768000\n",
      )
    : undefined;
  const listeners = new Set<(event: ReturnType<typeof GitApi.events.parse>) => void>();
  const repos = new Map<string, ReturnType<typeof scene>>();
  const plain = new Set<string>();
  let pending = params.has("gitReceipt");
  const lastUpload = () => ({
    id: uuid(),
    head: oid(2),
    previous: oid(1),
    branch: "main",
    count: 1,
    at: Date.now(),
    outcome: pending ? ("unknown" as const) : ("verified" as const),
  });
  const cancelled = new Set<string>();
  const plans = new Map<string, GitMove>();
  const changed = (workDir: string) => {
    for (const fn of listeners) fn({ type: "changed", workDir });
  };
  const repo = (workDir: string) => {
    const cached = repos.get(workDir);
    if (cached) return cached;
    const data = scene();
    if (params.has("multiRepo") && /前台|后台/.test(workDir))
      data.files = workDir.endsWith("前台")
        ? [file("商品卡片.tsx", "原价", "会员价"), file("价格.css", undefined, ".member-price {}")]
        : [
            file("商品.ts", "price", "price, memberPrice"),
            file("商品.test.ts", undefined, "expect(product.memberPrice).toBe(18)"),
          ];
    if (initialBranch) {
      data.branch = initialBranch;
      data.branches.push(initialBranch);
    }
    if (large) data.files.push(large);
    repos.set(workDir, data);
    return data;
  };
  const target = (workDir: string) => {
    const { branch, commits } = repo(workDir);
    return {
      ...key(),
      head: commits[0]?.oid ?? oid(0),
      source: branch,
      branch,
      url: params.has("multiRepo")
        ? workDir.endsWith("前台")
          ? "https://git.example.invalid/shop/web.git"
          : "https://git.example.invalid/shop/api.git"
        : initialBranch || params.has("gitAuth")
          ? "https://github.com/olive-studio/coffee.git"
          : "https://example.invalid/cafe/site",
      remote: "origin",
    };
  };
  async function transfer(
    actionId: string,
    phase: "receiving" | "sending" | "connecting" | "preparing",
  ) {
    for (const percent of [10, 40, 75, 100]) {
      for (const fn of listeners) fn({ type: "progress", actionId, phase, percent });
      await new Promise((resolve) => setTimeout(resolve, params.has("slow") ? 850 : 125));
      if (cancelled.delete(actionId)) throw new ServiceError("cancelled");
    }
    if (params.get("failure") === "git") throw new ServiceError("remote_failed");
  }
  const make = (parent: string, name: string, git: boolean, empty: boolean) => {
    const projectDir = parent + (parent.startsWith("/") ? "/" : "\\") + name;
    if (plain.has(projectDir) || repos.has(projectDir)) throw new ServiceError("folder_exists");
    if (git) repos.set(projectDir, scene(empty));
    else plain.add(projectDir);
    return { projectDir, git };
  };
  const api: AppClient["git"] = {
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    async connection({ url }) {
      const ssh = !url.startsWith("https:");
      return {
        ...key(),
        host: url.includes("://")
          ? new URL(url).host
          : (url.split("@").at(-1)?.split(":")[0] ?? ""),
        method: ssh ? "ssh" : "https",
        helper: ssh ? "OpenSSH" : params.has("gitAuth") ? "Git Credential Manager" : undefined,
        fingerprints: ssh ? ["ssh-ed25519 SHA256:mock"] : [],
        approved: false,
      };
    },
    async permissions() {
      return { permissions: [] };
    },
    async revoke() {
      return { ok: true };
    },
    async status({ workDir }) {
      if (
        (params.has("multiRepo") && !/前台|后台|库存/.test(workDir)) ||
        plain.has(workDir) ||
        (!repos.has(workDir) && !/咖啡店网站|记账|git|OliverCode[/\\]c[/\\]/i.test(workDir))
      )
        return { kind: "folder" };
      const r = repo(workDir);
      return {
        kind: "git",
        root: workDir,
        branch: r.branch,
        head: r.commits[0]?.oid,
        dirty: !!r.files.length,
        conflicted: false,
        readOnly: params.has("gitReadOnly") ? "external_worktree" : undefined,
        upstream: `origin/${r.branch}`,
        main,
        ahead: r.commits.length - r.uploaded,
        behind: 0,
        checkedAt: Date.now(),
        lastUpload: params.has("gitReceipt") ? lastUpload() : undefined,
        refreshedAt: r.refreshedAt,
      };
    },
    async branches({ workDir, query }) {
      const r = repo(workDir);
      return {
        branches: [...r.branches, "origin/main"]
          .filter((name) => name.includes(query ?? ""))
          .map((name) => ({
            ref: (name === "origin/main" ? "refs/remotes/" : "refs/heads/") + name,
            name,
            current: name === r.branch,
            remote: name === "origin/main",
            occupied: false,
            oid: r.commits[0]?.oid ?? oid(0),
          })),
        more: false,
      };
    },
    async commits({ workDir, uniqueTo }) {
      const { commits, branch } = repo(workDir);
      return {
        head: commits[0]?.oid,
        commits: uniqueTo ? (branch === "main" ? [] : commits.slice(0, 1)) : commits,
        more: false,
      };
    },
    async changes({ workDir, source }) {
      const r = repo(workDir),
        head = r.commits[0]?.oid;
      const includeWorking =
        source.kind === "working" || (source.kind === "main" && source.includeWorking);
      const files = includeWorking
        ? r.files
        : source.kind === "commit"
          ? sample.slice(0, 2)
          : r.branch === "main"
            ? []
            : sample.slice(0, 1);
      return {
        viewId: uuid(),
        changes: files.map((f) => f.change),
        truncated: false,
        includeWorking,
        base: source.kind === "main" ? (source.base ?? main) : undefined,
        left: source.kind === "commit" ? (source.oid === oid(1) ? undefined : oid(1)) : head,
        right: source.kind === "commit" ? source.oid : head,
      };
    },
    async file({ path }) {
      if (large?.change.path === path) return large;
      const found = sample.find((f) => f.change.path === path);
      if (!found) throw new ServiceError("stale_plan");
      return found;
    },
    async commitPlan({ workDir }) {
      if (failRead) {
        failRead = false;
        throw new ServiceError("git_busy");
      }
      const r = repo(workDir);
      const files: GitCommitPlan["files"] = r.files.map(({ change }) => ({
        path: change.path,
        kind: change.kind === "added" ? "added" : "modified",
        picked: change.path === "说明.md",
        working: true,
        origin:
          change.path === "说明.md"
            ? "unknown"
            : change.path === "样式/样式.css"
              ? "previous"
              : "task",
      }));
      const staged = params.has("gitEol") && files.find((f) => f.path === "首页.html");
      if (staged) {
        staged.picked = true;
        staged.working = false;
        staged.keepEndings = "LF";
      }
      const asset = files.find((f) => f.path === large?.change.path);
      if (asset) {
        asset.origin = "unknown";
        asset.filter = "lfs";
      }
      return {
        ...key(),
        root: workDir,
        branch: r.branch,
        head: r.commits[0]?.oid,
        files,
        lfs: asset
          ? params.get("os") === "mac"
            ? "/opt/homebrew/bin/git-lfs"
            : "C:\\Program Files\\Git\\mingw64\\bin\\git-lfs.exe"
          : undefined,
        hooks: params.has("gitHooks")
          ? [
              {
                name: "pre-commit",
                path: `${workDir}/.husky/pre-commit`,
                content: "pnpm lint",
                digest: "mock",
                approved: false,
                dependencies: [],
              },
            ]
          : [],
        signing: params.has("gitSign"),
        author: params.has("noAuthor") ? undefined : { name: "我", email: "me@example.invalid" },
      };
    },
    async commitFile({ workDir, planId, pick }) {
      const data = await api.file({ workDir, path: pick.path, viewId: planId });
      if (params.has("gitEol") && pick.path === "首页.html") {
        return pick.useDiskEndings || pick.version === "picked"
          ? { ...data, after: data.after?.replaceAll("\n", "\r\n") }
          : data;
      }
      return pick.version === "picked" ? { ...data, after: "价目表已更新\n" } : data;
    },
    async commit({ workDir, picks, message }) {
      const r = repo(workDir),
        committedOid = oid(r.commits.length + 1);
      r.files = r.files.filter(
        (f) => !picks.some((p) => p.path === f.change.path && p.version === "whole"),
      );
      r.commits.unshift({
        oid: committedOid,
        author: "我",
        subject: message,
        at: Date.now(),
        identity: "mine",
      });
      changed(workDir);
      return { committedOid, indexState: "synced", checkPaths: [] };
    },
    async checkUpload({ workDir, actionId }) {
      await transfer(actionId, "connecting");
      pending = false;
      changed(workDir);
      return lastUpload();
    },
    async pushTarget({ workDir }) {
      return { ...target(workDir), unconfirmed: pending ? lastUpload() : undefined };
    },
    async pushPlan({ workDir, actionId }) {
      await transfer(actionId, "connecting");
      const r = repo(workDir);
      if (r.uploaded === r.commits.length) throw new ServiceError("up_to_date");
      return {
        ...target(workDir),
        previous: oid(r.uploaded),
        commits: r.commits.slice(0, r.commits.length - r.uploaded),
      };
    },
    async push({ workDir, actionId }) {
      await transfer(actionId, "sending");
      const r = repo(workDir);
      r.uploaded = r.commits.length;
      changed(workDir);
      return { outcome: "verified", head: target(workDir).head };
    },
    async startPlan({ workDir, remoteRef }) {
      return { ...target(workDir), branch: remoteRef?.split("/").slice(3).join("/") || "main" };
    },
    async fetchStart({ workDir, actionId }) {
      await transfer(actionId, "receiving");
      return { base: "origin/main", baseCommit: target(workDir).head };
    },
    async autoUpdate() {
      return { result: "up_to_date" };
    },
    async remotes({ workDir }) {
      return { remotes: [{ name: "origin", url: target(workDir).url }] };
    },
    async writingContext() {
      return { template: "## 做了什么\n\n## 怎么验证", titles: ["更新营业时间"] };
    },
    async submodules() {
      return { modules: [] };
    },
    async downloadModule() {
      return { ok: true };
    },
    async refreshPlan({ workDir }) {
      return { ...target(workDir), autoKey: "a".repeat(64) };
    },
    async refresh({ workDir, actionId }) {
      await transfer(actionId, "receiving");
      repo(workDir).refreshedAt = Date.now();
      changed(workDir);
      return api.status({ workDir });
    },
    async branchPlan({ workDir, move }) {
      if (move.kind === "forward") throw new ServiceError("up_to_date");
      const r = repo(workDir),
        plan = key();
      plans.set(plan.planId, move);
      return {
        ...plan,
        root: workDir,
        move,
        head: target(workDir).head,
        branch: r.branch,
        target: target(workDir).head,
        dirty: !!r.files.length,
        unmerged: move.kind === "delete" ? 1 : undefined,
        affected:
          move.kind === "create" && !move.switchTo
            ? []
            : [{ taskId: "done", title: "把价目表换成新版", busy: false }],
      };
    },
    async applyBranch({ workDir, planId }) {
      const r = repo(workDir),
        move = plans.get(planId);
      if (move?.kind === "delete") r.branches = r.branches.filter((b) => b !== move.name);
      if (move?.kind === "create") r.branches.push(move.name);
      if (move?.kind === "switch" || (move?.kind === "create" && move.switchTo))
        r.branch = move.name;
      changed(workDir);
      return api.status({ workDir });
    },
    async create({ parent, name, git }) {
      return make(parent, name, git, true);
    },
    async clone({ parent, name, url, actionId }) {
      if (!/^(?:https:\/\/|ssh:\/\/|git@)[^?#]+$/i.test(url)) throw new ServiceError("invalid_url");
      await transfer(actionId, "receiving");
      return make(parent, name, true, false);
    },
    async preparations({ workDir, copy }) {
      return {
        candidates: [
          {
            ...key(),
            directory: workDir,
            copy,
            command: "pnpm install --frozen-lockfile",
            source: "t3.json",
            shell: params.get("os") === "mac" ? "/bin/sh" : "PowerShell",
          },
          {
            ...key(),
            directory: workDir,
            copy,
            command: 'husky install && node "准备 项目.js"',
            source: "package.json · setup",
            shell: params.get("os") === "mac" ? "/bin/sh" : "cmd.exe",
          },
        ],
      };
    },
    async prepare({ actionId }) {
      await transfer(actionId, "preparing");
      return { exitCode: 0 };
    },
    async cancel({ actionId }) {
      cancelled.add(actionId);
      return { ok: true };
    },
  };
  return api;
}

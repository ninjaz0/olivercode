import {
  type AppClient,
  type EnginePort,
  type ForgeSite,
  type IssueCatalog,
  type IssueConnection,
  type IssueDetail,
  type IssueOption,
  type IssueScope,
  issueId,
  ServiceError,
} from "@olivercode/contracts";
import {
  accountOf,
  capabilities,
  createIssueService,
  type Drivers,
  emptyData,
  scopeOf,
  temporaryVault,
} from "@olivercode/issues/core";

const option = (name: string, id = name) => ({ id, name });
const projects = ["要做", "在做", "做完了"].map((s) => option(s));
const priorities = ["急", "一般", "不急"].map((s) => option(s));
const catalog: IssueCatalog = {
  labels: ["手机", "体验", "需求", "预约"].map((s) => option(s)),
  assignees: ["小周", "店长", "小林"].map((s) => option(s)),
  templates: [],
  types: [],
};
const examples = [
  [
    "58",
    "手机上点菜单没反应",
    "用手机打开首页，点右上角的菜单，什么都没有弹出来。安卓和苹果都这样。",
    "小周",
  ],
  ["57", "预约后想收到短信", "客人预约完，希望能收到一条短信，写清时间和地址。", "店长"],
  ["KF-12", "节假日营业时间单独设置", "春节和国庆的营业时间和平时不一样，要能单独填。", "小林"],
  ["SHOP-7", "外卖入口放到首页", "首页加一个外卖按钮，点了跳到小程序。", "店长"],
] as const;
export function issuesMock(
  engine: EnginePort,
  params: URLSearchParams,
  sites: ForgeSite[] = [],
): AppClient["issues"] {
  const vault = temporaryVault();
  const projectDir = params.get("os") === "mac" ? "/文稿/咖啡店网站" : "D:\\咖啡店网站";
  const initial = emptyData();
  const rows = new Map<string, IssueDetail>();
  const connections: IssueConnection[] = [
    {
      tracker: "github",
      host: "github.com",
      account: "cafe",
      label: "咖啡店",
      storage: "forge",
      scopes: [{ id: "cafe/shop", name: "咖啡店网站", code: "cafe/shop", writable: true }],
      capabilities,
    },
    {
      tracker: "linear",
      host: "linear.app",
      workspace: "cafe",
      account: "service",
      label: "门店 · 设计",
      storage: "memory",
      scopes: [
        { id: "service", code: "KF", name: "客服", writable: true },
        { id: "team", code: "APP", name: "应用", writable: true },
      ],
      capabilities: { ...capabilities, priority: true, reactions: ["👍", "❤️", "🎉", "👀", "🚀"] },
    },
    {
      tracker: "jira",
      host: "shop.invalid",
      account: "support",
      label: "门店服务台",
      storage: "memory",
      scopes: [{ id: "SHOP", code: "SHOP", name: "商城", writable: true }],
      capabilities,
    },
  ];
  if (params.has("siteDemo")) {
    const trackers = ["gitlab", "gitea", "azure"] as const;
    for (const [i, tracker] of trackers.entries()) {
      const scope = i === 2 ? "门店/库存" : `门店/商城/${i ? "后台" : "前台"}`;
      connections.push({
        tracker,
        host: "git.example.invalid",
        account: crypto.randomUUID(),
        label: "小周",
        storage: "forge",
        scopes: [{ id: scope, name: scope, code: scope, writable: false }],
        capabilities,
      });
    }
  }
  function make(
    scope: IssueScope,
    key: string,
    title: string,
    body: string,
    author: string,
    i: number,
  ): IssueDetail {
    const now = Date.now();
    const jira = scope.tracker === "jira";
    const linear = scope.tracker === "linear";
    return {
      ref: { ...scope, key },
      title,
      body,
      author,
      updatedAt: now - ([1800000, 86400000, 259200000, 604800000][i] ?? 0),
      version: crypto.randomUUID(),
      state: option(i === 2 ? "在做" : "要做"),
      labels: i === 0 ? [option("手机"), option("体验")] : [option("需求")],
      assignees: [option(author)],
      kind: jira ? "service" : "normal",
      typeName: jira ? "服务请求" : undefined,
      actions: jira
        ? [
            { id: "solve", name: "解决", to: "完成" },
            { id: "cancel", name: "取消", to: "完成" },
          ]
        : projects.filter((p) => linear || p.id !== "在做").map((p) => ({ ...p, to: p.id })),
      priorities: linear ? priorities : [],
      priority: linear ? option(i === 2 ? "急" : "一般") : undefined,
      comments:
        i === 1
          ? Array.from({ length: 14 }, (_, j) => ({
              id: String(j),
              author: "店长",
              body: `第 ${j + 1} 次预约测试`,
            }))
          : [],
      pulls:
        i === 2
          ? [{ title: "按日期设置营业时间", url: "https://example.invalid/cafe/shop/pull/12" }]
          : [],
      reacted: [],
      warnings: [],
    };
  }
  if (!params.has("empty")) {
    for (const c of connections) {
      const slot = crypto.randomUUID();
      initial.accounts.push({ ...c, slot });
      const input =
        c.tracker === "linear"
          ? { tracker: "linear", secret: crypto.randomUUID() }
          : {
              tracker: "jira",
              secret: crypto.randomUUID(),
              site: "https://shop.invalid",
              email: "demo@example.invalid",
            };
      if (c.storage !== "forge")
        void vault({ action: "put", name: `issues/${slot}`, value: JSON.stringify(input) });
      initial.bindings.push({
        ...accountOf(c),
        projectDir,
        scopes: c.scopes.map((s) => s.id),
        defaultScope: c.scopes[0]?.id ?? "",
      });
    }
    for (const [i, [key, title, body, author]] of examples.entries()) {
      const conn = connections[Math.max(0, i - 1)];
      if (!conn) continue;
      const item = make(
        { ...accountOf(conn), scope: conn.scopes[0]?.id ?? "" },
        key,
        title,
        body,
        author,
        i,
      );
      rows.set(issueId(item.ref), item);
      if (!i) initial.links.push({ taskId: "menu", ref: item.ref });
    }
    for (const [i, c] of connections.slice(3).entries()) {
      const item = make(
        { ...accountOf(c), scope: c.scopes[0]?.id ?? "" },
        "27",
        ["会员价在小屏上换行", "商品接口返回会员价", "库存不足时提醒店长"][i] ?? "商品",
        "请核对显示和计价。",
        "小周",
        0,
      );
      rows.set(issueId(item.ref), item);
    }
    initial.views = [
      { name: "还没开始", filter: { state: "要做" } },
      { name: "手机上的问题", filter: { label: "手机" } },
    ];
  }
  const drivers: Drivers = {
    githubAvailable: true,
    open(input) {
      let conn = structuredClone(
        connections.find(
          (c) =>
            c.tracker === input.tracker && (!("siteId" in input) || input.siteId === c.account),
        ),
      );
      if ("siteId" in input) {
        const site = sites.find(
          (s) => s.repo.site.id === input.siteId && s.repo.site.kind === input.tracker,
        );
        if (site) {
          const { owner, name, host } = site.repo;
          const scope = input.tracker === "azure" ? owner : [owner, name].join("/");
          conn = {
            tracker: input.tracker,
            account: input.siteId,
            host,
            label: site.account,
            storage: "forge",
            scopes: [{ id: scope, code: scope, name: scope, writable: site.issues }],
            capabilities,
          };
        }
      }
      if (!conn) throw new ServiceError("not_found");
      if (input.tracker === "jira") conn.host = new URL(input.site).host;
      if (input.tracker === "github") {
        conn.account = input.account;
        conn.host = input.host;
        conn.scopes = [
          { id: input.repository, code: input.repository, name: input.repository, writable: true },
        ];
      }
      return {
        identify: async () => conn,
        async list(scope) {
          if (params.has("slow")) await new Promise((r) => setTimeout(r, 700));
          if (params.get("failure") === scope.tracker) throw new ServiceError("rate_limited");
          return {
            issues: [...rows.values()]
              .filter((x) => issueId(scopeOf(x.ref)) === issueId(scope))
              .map(({ ref, title, author, state, labels, assignees, priority, updatedAt }) => ({
                ref,
                title,
                author,
                state,
                labels,
                assignees,
                priority,
                updatedAt,
              })),
            truncated: false,
          };
        },
        async detail(ref) {
          const item = rows.get(issueId(ref));
          if (!item) throw new ServiceError("not_found");
          return structuredClone(item);
        },
        async catalog(scope) {
          return {
            ...catalog,
            types: scope.tracker === "jira" ? [option("服务请求"), option("任务")] : [],
          };
        },
        async write(c) {
          const find = (items: IssueOption[], ids: string[]) =>
            items.filter((x) => ids.includes(x.id));
          const code = conn.scopes.find(
            (s) => s.id === (c.kind === "create" ? c.scope : c.ref).scope,
          )?.code;
          const key =
            c.kind === "create"
              ? `${conn.tracker === "github" ? "" : `${code}-`}${rows.size + 60}`
              : c.ref.key;
          const item =
            c.kind === "create"
              ? make(c.scope, key, c.title, c.body ?? "", "店长", 1)
              : rows.get(issueId(c.ref));
          if (!item) throw new ServiceError("not_found");
          if (c.kind === "create") {
            item.comments = [];
            item.labels = [];
            item.assignees = [];
            item.typeName = c.typeId;
          }
          if (c.kind === "edit" || c.kind === "create") {
            if (c.title) item.title = c.title;
            if (c.body !== undefined) item.body = c.body;
            if (c.assignees) item.assignees = find(catalog.assignees, c.assignees);
            if (c.labels) item.labels = find(catalog.labels, c.labels);
            if (c.kind === "edit" && c.priority) item.priority = option(c.priority);
          }
          if (c.kind === "transition")
            item.state = option(item.actions.find((x) => x.id === c.actionId)?.to ?? "");
          if (c.kind === "react") item.reacted.push(c.reaction);
          const commentId = c.kind === "comment" ? crypto.randomUUID() : undefined;
          if (c.kind === "comment" && commentId)
            item.comments.push({ id: commentId, body: c.body, author: "你", audience: c.audience });
          item.updatedAt = Date.now();
          item.version = crypto.randomUUID();
          rows.set(issueId(item.ref), item);
          return { key, commentId };
        },
      };
    },
  };
  const service = createIssueService({
    engine,
    drivers,
    vault,
    storage: { load: async () => initial, save: async () => {} },
  });
  return { ...service.handlers, subscribe: service.subscribe };
}

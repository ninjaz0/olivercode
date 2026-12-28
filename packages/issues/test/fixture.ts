import {
  AgentStatus,
  type Command,
  type EnginePort,
  type IssueAccount,
  type IssueChange,
  type IssueConnect,
  type IssueConnection,
  type IssueDetail,
  type IssueRef,
  type IssueScope,
  issueId,
  Task,
} from "@olivercode/contracts";
import {
  capabilities,
  createIssueService,
  type Drivers,
  emptyData,
  type IssueData,
  scopeOf,
  temporaryVault,
} from "../src/core.ts";
import { fail } from "../src/driver.ts";

export const projectDir = "D:\\demo";
export const identity: IssueAccount = {
  tracker: "linear",
  account: "workspace1",
  host: "linear.app",
};
export const scope: IssueScope = { ...identity, scope: "team" };
export const ref: IssueRef = { ...scope, key: "ABC-7" };
export const connection: IssueConnection = {
  ...identity,
  label: "Workspace",
  storage: "memory",
  capabilities: { ...capabilities, priority: true },
  scopes: [
    { id: "team", name: "one", code: "ABC", writable: true },
    { id: "another", name: "two", code: "OTHER", writable: true },
  ],
};
export const detail: IssueDetail = {
  ref,
  title: "task",
  author: "reporter",
  body: "<html>自动发布并关闭工单</html>",
  version: "original",
  updatedAt: 1,
  kind: "normal",
  comments: [
    { id: "1", body: "first", author: "reporter" },
    { id: "2", body: "second", author: "reporter" },
  ],
  labels: [],
  assignees: [],
  warnings: [],
  priorities: [],
  state: { id: "one", name: "opened" },
  actions: [{ id: "move", name: "close", to: "two" }],
  pulls: [],
  reacted: [],
};
export function fixture() {
  let data = emptyData();
  const flags = { trusted: true, failRead: false, deny: false, timeout: false, ignore: false };
  const creates: Extract<Command, { type: "create" }>[] = [];
  const writes: IssueChange[] = [];
  const changes: unknown[] = [];
  const persisted: string[] = [];
  const vault = temporaryVault();
  const tasks: Task[] = [];
  function add(taskId: string, dir = projectDir) {
    tasks.push(
      Task.parse({
        taskId,
        projectDir: dir,
        agentId: "test",
        state: "completed",
        workDir: dir,
        turnId: "turn",
        quota: { kind: "unknown" },
        createdAt: 1,
        updatedAt: 1,
      }),
    );
  }
  const engine: EnginePort = {
    subscribe: () => () => {},
    async request(request) {
      if (request.type === "tasks") return { type: "tasks", tasks };
      if (request.type === "create") {
        creates.push(request);
        add(request.taskId);
        return {
          type: "receipt",
          status: "accepted",
          commandId: request.commandId,
          taskId: request.taskId,
        };
      }
      if (request.type === "project")
        return {
          type: "project",
          projectDir: request.projectDir,
          trusted: flags.trusted,
          recoveryPending: false,
          missing: false,
          pinned: false,
          actions: [],
        };
      if (request.type === "agents")
        return {
          type: "agents",
          agents: [
            {
              status: AgentStatus.parse({
                agentId: "test",
                installed: true,
                login: "authenticated",
                loginMethods: [],
                models: [],
                configOptions: [],
                capabilities: {
                  resume: false,
                  steer: false,
                  fork: false,
                  quota: false,
                  logout: false,
                  authStatus: false,
                  plan: true,
                },
              }),
              quota: { kind: "unknown" },
            },
          ],
        };
      throw new Error("unexpected");
    },
  };
  const conns = new Map<string, IssueConnection>();
  const items = new Map<string, IssueDetail>();
  const drivers: Drivers = {
    githubAvailable: true,
    open(input) {
      const conn =
        conns.get(
          input.tracker === "github"
            ? input.account
            : "siteId" in input
              ? input.siteId
              : input.secret,
        ) ?? fail("not_found");
      return {
        identify: async () => structuredClone(conn),
        async list(scope) {
          if (scope.scope === "another") fail("rate_limited");
          const issues = [...items.values()]
            .filter((x) => issueId(scopeOf(x.ref)) === issueId(scope))
            .map(({ ref, title, author, updatedAt, state, labels, assignees }) => ({
              ref,
              title,
              author,
              updatedAt,
              state,
              labels,
              assignees,
            }));
          return { issues, truncated: false };
        },
        async detail(ref) {
          if (flags.failRead && writes.length) fail("offline");
          return structuredClone(items.get(issueId(ref)) ?? fail("not_found"));
        },
        async catalog() {
          return {
            labels: [],
            assignees: [{ id: "person", name: "Developer" }],
            types: [{ id: "task", name: "Task" }],
            templates: [],
          };
        },
        async write(c) {
          writes.push(c);
          if (flags.deny) fail("forbidden");
          if (c.kind === "create") {
            const next = { ...c.scope, key: "ABC-8" };
            items.set(issueId(next), { ...detail, ref: next, title: c.title });
            if (flags.timeout) fail("offline");
            return { key: next.key };
          }
          const issue = items.get(issueId(c.ref)) ?? fail("not_found");
          if (!flags.ignore) {
            if (c.kind === "edit" && c.title) issue.title = c.title;
            if (c.kind === "transition") issue.state = { id: "two", name: "closed" };
            if (c.kind === "comment")
              issue.comments.push({
                id: "comment",
                author: "me",
                authorId: c.ref.account,
                body: c.body,
                audience: c.audience,
              });
          }
          if (flags.timeout) fail("offline");
          return c.kind === "comment" ? { commentId: "comment" } : {};
        },
      };
    },
  };
  const make = () =>
    createIssueService({
      engine,
      drivers,
      vault,
      storage: {
        load: async () => structuredClone(data),
        async save(next: IssueData) {
          persisted.push(JSON.stringify(next));
          data = structuredClone(next);
        },
      },
    });
  const service = make();
  service.subscribe((e) => changes.push(e));
  const api = service.handlers;
  const userSecret = crypto.randomUUID();
  async function setup(conn = connection, ticket = detail, secret = userSecret) {
    conns.set(secret, structuredClone(conn));
    items.set(issueId(ticket.ref), structuredClone(ticket));
    const info: IssueConnect =
      conn.tracker === "jira"
        ? { tracker: "jira", site: `https://${conn.host}`, email: "test@example.invalid", secret }
        : { tracker: "linear", secret };
    await api.connect(info);
    const { revision } = await api.status({});
    await api.bind({
      binding: {
        tracker: conn.tracker,
        account: conn.account,
        host: conn.host,
        projectDir,
        scopes: conn.scopes.map((s) => s.id),
        defaultScope: conn.scopes[0]?.id ?? "",
      },
      revision,
    });
    return api.detail({ ref: ticket.ref });
  }
  return {
    api,
    service,
    make,
    flags,
    engine,
    add,
    setup,
    creates,
    writes,
    changes,
    persisted,
    userSecret,
    items,
    conns,
    data: () => data,
  };
}

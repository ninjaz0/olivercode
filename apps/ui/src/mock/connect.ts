import type {
  AppClient,
  ConnectChange,
  ConnectContext,
  ConnectDraft,
  ConnectPreferences,
  ConnectServer,
  ConnectSwitch,
  SkillDescriptor,
} from "@olivercode/contracts";

const done = { ok: true } as const;
const tools = [
  {
    name: "find",
    description: "查找指定的内容",
    schema: '{"type":"object","properties":{"query":{"type":"string"}}}',
    app: false,
  },
];
const defaults = { start: "onDemand", remind: true, fields: [] } as const;
function sample(name: string, note: string): ConnectDraft {
  return {
    ...defaults,
    fields: [],
    name,
    note,
    target:
      name === "playwright"
        ? { kind: "local", command: "npx", args: ["example-browser"] }
        : { kind: "url", url: `https://${name}.invalid/mcp` },
  };
}
export function connectMock(): AppClient["connect"] {
  const listeners = new Set<() => void>();
  function changed() {
    for (const notify of listeners) notify();
    return done;
  }
  const cancel = new Map<string, () => void>();
  const rules = new Map<string, boolean>();
  const plans = new Map<string, { draft: ConnectDraft; replace?: { serverId: string } }>();
  let prefs: ConnectPreferences = { priority: "project", menu: true, scanHome: false };
  const servers: ConnectServer[] = [
    sample("github", "读写仓库和工单"),
    sample("playwright", "操作浏览器"),
    sample("feishu", "读飞书文档和表格"),
  ].map((draft, i) => ({
    draft,
    serverId: draft.name,
    version: "1",
    login: i === 0 ? "signedIn" : i === 1 ? "none" : "required",
    loginSite: i === 2 ? "https://accounts.invalid" : undefined,
    needsClient: i === 2,
    storage: i === 0 ? "encrypted" : "none",
    choice: i < 2 ? "on" : "off",
    enabled: i < 2,
    changed: false,
    tools: tools.map((t) => ({ ...t, choice: "inherit", enabled: true })),
  }));
  const skills = ["写公众号", "读 PDF", "做表格", "找毛病再修"];
  const targetKey = (t: ConnectChange["target"]) =>
    t.kind === "server" ? [t.serverId, t.tool] : [t.kind, t.name];
  const rule = (t: ConnectChange["target"], ctx: ConnectContext) =>
    JSON.stringify([...targetKey(t), ctx.projectDir, ctx.taskId]);
  function setting(t: ConnectChange["target"], ctx: ConnectContext, fallback = true) {
    const here = rules.get(rule(t, ctx));
    const inherited =
      rules.get(rule(t, { projectDir: ctx.projectDir })) ?? rules.get(rule(t, {})) ?? fallback;
    const choice: ConnectSwitch = here === undefined ? "inherit" : here ? "on" : "off";
    return { choice, enabled: here ?? inherited };
  }
  const server = (id: string) => {
    const s = servers.find((t) => t.serverId === id);
    if (!s) throw new Error("connect_expired");
    return s;
  };
  return {
    subscribe(listener) {
      const notify = () => listener({ type: "changed" });
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    async status(ctx) {
      return {
        preferences: prefs,
        servers: servers.map((s) => {
          const target = { kind: "server" as const, version: s.version, serverId: s.serverId };
          return {
            ...s,
            ...setting(target, ctx, s.enabled),
            tools: s.tools.map((t) => ({ ...t, ...setting({ ...target, tool: t.name }, ctx) })),
          };
        }),
        builtins: [
          "delegate",
          "stop",
          "answer",
          "status",
          "history",
          "agents",
          "request_secret",
          "html_render",
          "device_list",
          "device_open",
          "device_act",
          "device_screenshot",
          "device_close",
          "app",
        ].map((name) => ({ name, ...setting({ kind: "builtin", name }, ctx) })),
      };
    },
    async discover() {
      return [
        {
          source: "Claude Code",
          draft: {
            ...sample("docs", ""),
            target: { kind: "url", url: "https://docs.invalid/api/{MCP_PATH_1}/mcp" },
            fields: [{ name: "MCP_PATH_1" }],
          },
          incomplete: true,
          privateNames: ["MCP_PATH_1"],
        },
      ];
    },
    async preview(p) {
      const planId = crypto.randomUUID();
      plans.set(planId, p);
      return {
        planId,
        draft: p.draft,
        expiresAt: Date.now() + 300000,
        executable: p.draft.target.kind === "local" ? p.draft.target.command : undefined,
      };
    },
    async save({ planId }) {
      const p = plans.get(planId);
      if (!p) throw new Error("plan_expired");
      plans.delete(planId);
      const id = p.replace?.serverId ?? crypto.randomUUID(),
        version = crypto.randomUUID();
      const { draft } = p;
      const row: ConnectServer = {
        draft,
        serverId: id,
        version,
        tools: [],
        login: draft.target.kind === "url" && draft.target.oauth ? "required" : "none",
        changed: false,
        storage: draft.fields.length ? "memory" : "none",
        enabled: false,
        choice: "inherit",
      };
      if (p.replace) Object.assign(server(id), row);
      else servers.push(row);
      changed();
      return { serverId: id, version };
    },
    async change({ context, target, choice }) {
      const id = rule(target, context);
      if (choice === "inherit") rules.delete(id);
      else rules.set(id, choice === "on");
      return changed();
    },
    async cancelProbe({ serverId }) {
      cancel.get(serverId)?.();
      return done;
    },
    async probe({ serverId }) {
      const s = server(serverId);
      if (s.draft.target.kind === "local") {
        try {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, 3500);
            cancel.set(serverId, () => {
              clearTimeout(timer);
              reject(new Error("cancelled"));
            });
          });
        } finally {
          cancel.delete(serverId);
        }
      }
      return {
        reviewId: crypto.randomUUID(),
        tools,
        skipped: s.draft.target.kind === "local" ? 1 : 0,
      };
    },
    async accept({ serverId }) {
      server(serverId).tools = tools.map((t) => ({ ...t, enabled: true, choice: "inherit" }));
      return changed();
    },
    async login({ serverId }) {
      server(serverId).login = "signedIn";
      changed();
      return {};
    },
    async logout({ serverId }) {
      server(serverId).login = "required";
      return changed();
    },
    async remove({ serverId }) {
      servers.splice(servers.indexOf(server(serverId)), 1);
      return changed();
    },
    async preferences(p) {
      prefs = p;
      return changed();
    },
    async skills(ctx) {
      if (ctx.menuOnly && !prefs.menu) return [];
      return skills.map(
        (name, i): SkillDescriptor => ({
          ...setting({ kind: "skill", name }, ctx),
          name,
          source: i < 3 ? "内置" : "我加的",
          kind: i < 3 ? "personal" : "added",
          control: "menu",
          preferred: true,
          skillId: name,
        }),
      );
    },
    async addFolder({ folder }) {
      skills.push(folder.split(/[\\/]/).at(-1) ?? "新技能");
      return changed();
    },
    async expand({ skillId }) {
      return { text: `使用「${skillId}」整理以下内容。` };
    },
    async appLive() {
      return { live: !new URLSearchParams(location.search).has("ended") };
    },
    async appAction() {
      return { text: "已预订", isError: false };
    },
    async showApp({ dark }) {
      const html = `<html lang="zh"><meta charset="utf-8"><style>body{font:15px system-ui;color:CanvasText;background:Canvas;color-scheme:${dark ? "dark" : "light"};margin:24px}button{font:inherit;border-radius:16px;background:Highlight;color:HighlightText;border:0;padding:9px 22px}article{display:flex;align-items:center;justify-content:space-between}svg{width:100%;height:110px;border-radius:12px;background:ButtonFace}</style><svg viewBox="0 0 500 110"><path stroke="GrayText" d="M0 60L180 60L315 18L500 18M62 0V110M350 0L395 110M176 0L176 110" fill="none" stroke-width="8" opacity=".26"/><path stroke="Highlight" stroke-width="18" opacity=".35" fill="none" d="M0 87Q200 112 235 78T500 57"/><circle cx="242" cy="39" r="12" fill="Highlight"/></svg><article><div><h3>河畔咖啡</h3><p>靠窗双人座　今天 15:00</p></div><button disabled>订这个</button></article><script>
      function send(id,method,params){parent.postMessage({jsonrpc:"2.0",id,method,params},"*")}
      addEventListener("keydown",e=>{if(e.key==="Escape")send(undefined,"ui/notifications/escape")});
      const btn=document.querySelector("button");
      onmessage=e=>{if(e.data.id===1){btn.disabled=${new URLSearchParams(location.search).has("ended")};send(undefined,"ui/notifications/initialized")}if(e.data.id===2)btn.textContent=e.data.result?"已预订":"订这个"};
      btn.onclick=()=>send(2,"tools/call",{name:"reserve",arguments:{店名:"河畔咖啡",人数:2,时间:"15:00"}});
      send(1,"ui/initialize",{protocolVersion:"2026-01-26"})</script></html>`;
      return {
        live: !new URLSearchParams(location.search).has("ended"),
        url: `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
        tool: "reserve",
        server: "城市地图",
        initial: "河畔咖啡",
        input: "{}",
      };
    },
  };
}

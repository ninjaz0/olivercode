import {
  type ActionPlan,
  type Client,
  type EnginePort,
  type ProjectAction,
  ServiceError,
  type TerminalApi,
  type TerminalInfo,
} from "@olivercode/contracts";

type Terminal = Client<typeof TerminalApi>;
const color = (s: string, n: number) => `\x1b[${n}m${s}\x1b[0m`;
const prompt = (dir: string) =>
  `${color(
    new URLSearchParams(location.search).get("os") === "mac"
      ? `${dir.split(/[\\/]/).at(-1)} %`
      : `PS ${dir}>`,
    94,
  )} `;
const address = "http://localhost:5173/";
function sample(dir: string, run: boolean) {
  return [
    `${prompt(dir)}npm run dev`,
    `${color("ready", 32)}  本机网页已启动，用时 ${run ? 412 : 398} 毫秒`,
    ...(run
      ? [
          `${color("地址", 90)}   http://localhost:5173`,
          "",
          `${color("14:31:58", 90)} ${color("更新", 32)} 首页.html`,
          `${color("14:32:41", 90)} ${color("提示", 33)} 脚本/预约表单.js:10:4  还没写完`,
        ]
      : [
          `${color("地址", 90)}   ${address}`,
          "",
          `${color("10:23:51", 90)} ${color("更新", 32)} 说明.md`,
          `${color("10:24:03", 90)} ${color("检查", 32)} 脚本/预约表单.js:10:4`,
        ]),
    prompt(dir),
  ].join("\r\n");
}
interface MockSession {
  info: TerminalInfo;
  data: string;
  seq: number;
  line: string;
  timer?: ReturnType<typeof setTimeout>;
}
const loginLink = (id: string) =>
  `https://example.invalid/authorize?session=${encodeURIComponent(id)}`;
export function terminalMock(
  options: {
    engine?: EnginePort;
    defaults?: () => ProjectAction[];
    slow?: boolean;
    failOnce?: boolean;
    signedIn?: (agentId: string) => void;
  } = {},
): Terminal & { openLoginLink: (url: string) => boolean } {
  let fail = options.failOnce;
  const listeners = new Set<Parameters<Terminal["subscribe"]>[0]>();
  const sessions = new Map<string, MockSession>();
  const initialized = new Set<string>();
  function publish(event: Parameters<Parameters<Terminal["subscribe"]>[0]>[0]) {
    for (const l of listeners) l(event);
  }
  function get(id: string, instance?: string) {
    const session = sessions.get(id);
    if (!session) throw new ServiceError("terminal_missing");
    if (instance && instance !== session.info.instance) throw new ServiceError("terminal_replaced");
    return session;
  }
  function finishLogin(session: MockSession, interrupted = false) {
    const { terminalId, loginAgentId, running } = session.info;
    if (!loginAgentId || !running || sessions.get(terminalId) !== session) return;
    clearTimeout(session.timer);
    const success = !interrupted && !fail;
    fail = false;
    if (success) options.signedIn?.(loginAgentId);
    const data = success ? "\r\nSigned in.\r\n" : "\r\nSign-in failed.\r\n";
    session.data += data;
    session.info = { ...session.info, running: false, exitCode: success ? 0 : 1 };
    publish({ type: "output", terminalId, data, seq: ++session.seq });
    publish({ type: "terminal", terminal: session.info });
  }
  const plans = new Map<string, { taskId: string; plan: ActionPlan }>();
  const histories = new Map<string, string>();
  const mac = () => new URLSearchParams(location.search).get("os") === "mac";
  const imports: ProjectAction[] = [
    {
      actionId: "build",
      name: "构建网站",
      command: "npm run build",
      icon: "cube",
      openPreview: false,
      source: { file: "package.json", key: "build" },
    },
    {
      actionId: "demo",
      name: "预览作品",
      command: "npm run preview",
      icon: "web",
      openPreview: true,
      previewUrl: "http://localhost:4173/demo",
      stopOnSettle: true,
      source: { file: ".olivercode.json", key: "demo" },
    },
  ];
  async function saved(taskId: string, projectDir: string, id: string) {
    const result = await options.engine?.request({ type: "tasks" });
    const task =
      result?.type === "tasks" &&
      result.tasks.find((t) => t.taskId === taskId && t.workDir === projectDir);
    if (!task) throw new ServiceError("task_missing");
    const project = await options.engine?.request({ type: "project", projectDir: task.projectDir });
    if (project?.type !== "project" || !project.trusted)
      throw new ServiceError("untrusted_project");
    const action = (project.actions.length ? project.actions : options.defaults?.())?.find(
      (a) => a.actionId === id,
    );
    if (!action) throw new ServiceError("action_changed");
    return action;
  }
  function record(info: TerminalInfo, data: string) {
    const id = info.taskId;
    if (!id || info.loginAgentId || !histories.has(id)) return;
    const text = data
      .replaceAll("\x1b[32m", "")
      .replaceAll("\x1b[94m", "")
      .replaceAll("\x1b[0m", "");
    histories.set(id, (histories.get(id) + text).slice(-128 * 1024));
  }
  function remove(id: string, instance?: string) {
    const session = sessions.get(id);
    if (!session) return;
    if (instance && session.info.instance !== instance) throw new ServiceError("terminal_replaced");
    clearTimeout(session.timer);
    sessions.delete(id);
    publish({ type: "closed", terminalId: id, instance: session.info.instance });
  }
  options.engine?.subscribe((event) => {
    const deleted = event.type === "task_deleted";
    if (!deleted && (event.type !== "task" || !["settled", "archived"].includes(event.task.box)))
      return;
    const id = deleted ? event.taskId : event.task.taskId;
    if (deleted) histories.delete(id);
    for (const [key, session] of sessions) {
      if (
        session.info.taskId === id &&
        (deleted || session.info.stopOnSettle || !session.info.running)
      )
        remove(key);
    }
  });
  function seed(projectDir: string) {
    if (initialized.has(projectDir) || !projectDir.endsWith("咖啡店网站")) return;
    initialized.add(projectDir);
    const scene = new URLSearchParams(location.search).get("scene");
    for (const taskId of ["form", "done"]) {
      if (scene === "backup" && taskId === "form") continue;
      const terminalId = `${projectDir}/${taskId}`;
      const info: TerminalInfo = {
        instance: crypto.randomUUID(),
        shellId: mac() ? "zsh" : "powershell",
        services: [
          { port: 5173, source: "output", state: "listening", url: address, owned: true },
          { port: 4321, source: "listener", state: "listening", owned: true },
          {
            port: 3000,
            source: "output",
            state: "unconfirmed",
            url: "http://localhost:3000/admin",
            owned: false,
          },
        ],
        projectDir,
        taskId,
        terminalId,
        title: "npm run dev",
        command: "npm run dev",
        running: true,
        urls: [address],
        startedAt: Date.now(),
      };
      sessions.set(terminalId, {
        info,
        data: sample(projectDir, taskId === "form"),
        seq: 1,
        line: "",
      });
      if (scene === "tsplit") {
        const second = `${terminalId}/2`;
        sessions.set(second, {
          info: {
            ...info,
            instance: crypto.randomUUID(),
            services: [],
            terminalId: second,
            title: "终端 2",
            command: undefined,
            urls: [],
          },
          data: prompt(projectDir),
          seq: 1,
          line: "",
        });
      }
    }
  }
  return {
    openLoginLink(url) {
      for (const [id, session] of sessions) {
        if (session.info.loginAgentId && session.info.running && url === loginLink(id)) {
          finishLogin(session);
          return true;
        }
      }
      return false;
    },
    async list({ projectDir }) {
      if (projectDir) seed(projectDir);
      return {
        terminals: [...sessions.values()]
          .map((s) => s.info)
          .filter((x) => !projectDir || x.projectDir === projectDir),
      };
    },
    async shells() {
      return {
        shells: mac()
          ? ["zsh", "bash", "sh", "fish"]
          : ["powershell", "pwsh", "cmd", "git-bash", "wsl"],
      };
    },
    async history({ taskId }) {
      return { enabled: histories.has(taskId), text: histories.get(taskId) ?? "" };
    },
    async keepHistory({ taskId, enabled }) {
      if (enabled) histories.set(taskId, histories.get(taskId) ?? "");
      else histories.delete(taskId);
      return { ok: true };
    },
    async candidates() {
      return { actions: imports, invalid: false };
    },
    async planAction({ taskId, projectDir, actionId }) {
      const action = await saved(taskId, projectDir, actionId);
      const plan = {
        planId: crypto.randomUUID(),
        workDir: projectDir,
        action,
        scripts:
          action.source?.file === "package.json"
            ? [{ name: "build", command: "vite build" }]
            : undefined,
      };
      if (plans.size >= 64) plans.delete(plans.keys().next().value ?? "");
      plans.set(plan.planId, { taskId, plan });
      return plan;
    },
    async runAction({ terminalId, planId }) {
      const entry = plans.get(planId);
      plans.delete(planId);
      if (!entry || sessions.has(terminalId)) throw new ServiceError("action_changed");
      const {
        taskId,
        plan: { workDir: projectDir, action },
      } = entry;
      const current = await saved(taskId, projectDir, action.actionId);
      if (JSON.stringify(current) !== JSON.stringify(action))
        throw new ServiceError("action_changed");
      const url = action.previewUrl ?? (action.command === "npm run dev" ? address : undefined);
      const info: TerminalInfo = {
        projectDir,
        taskId,
        terminalId,
        title: action.name,
        instance: crypto.randomUUID(),
        command: action.command,
        actionId: action.actionId,
        stopOnSettle: action.stopOnSettle,
        startedAt: Date.now(),
        running: !!url,
        exitCode: url ? undefined : 0,
        urls: url ? [url] : [],
        services: url
          ? [
              {
                source: action.previewUrl ? "action" : "output",
                port: Number(new URL(url).port) || 80,
                owned: true,
                state: "listening",
                stopId: crypto.randomUUID(),
                url,
              },
            ]
          : [],
      };
      const data =
        prompt(projectDir) +
        action.command +
        "\r\n" +
        color(url ?? (action.command === "npm test" ? "全部通过  18 项" : "构建完成"), 32) +
        "\r\n";
      record(info, data);
      sessions.set(terminalId, { info, data, seq: 1, line: "" });
      publish({ type: "terminal", terminal: info });
      return info;
    },
    async stopService({ terminalId, instance, stopId }) {
      if (!get(terminalId, instance).info.services?.some((s) => s.stopId === stopId))
        throw new ServiceError("service_changed");
      remove(terminalId, instance);
      return { ok: true };
    },
    async create({ terminalId, title, taskId, command, projectDir, shellId }) {
      if (sessions.has(terminalId)) throw new ServiceError("terminal_exists");
      const info = {
        terminalId,
        title: title || command || "终端",
        instance: crypto.randomUUID(),
        shellId: shellId ?? (mac() ? ("zsh" as const) : ("powershell" as const)),
        taskId,
        projectDir,
        command,
        startedAt: Date.now(),
        running: true,
        urls: command === "npm run dev" ? [address] : [],
      };
      const output = command === "npm test" ? "全部通过  18 项" : "完成";
      const data =
        command === "npm run dev"
          ? sample(projectDir, false)
          : prompt(projectDir) +
            (command ? `${command}\r\n${color(output, 32)}\r\n${prompt(projectDir)}` : "");
      sessions.set(terminalId, { info, data, seq: 1, line: "" });
      publish({ type: "terminal", terminal: info });
      return info;
    },
    async login({ terminalId, agentId }) {
      if (sessions.has(terminalId)) throw new ServiceError("terminal_exists");
      const info = {
        terminalId,
        title: agentId,
        loginAgentId: agentId,
        projectDir: "login",
        startedAt: Date.now(),
        running: true,
        urls: [],
      };
      const data = [
        "Opening browser to sign in…",
        "",
        color(loginLink(terminalId), 94),
        "",
        "Paste code here if prompted > ",
      ].join("\r\n");
      const session: MockSession = { info, data, seq: 1, line: "" };
      sessions.set(terminalId, session);
      if (!options.slow) session.timer = setTimeout(() => finishLogin(session), 6000);
      publish({ type: "terminal", terminal: info });
      return info;
    },
    async input({ terminalId, data, instance }) {
      const s = get(terminalId, instance);
      if (s.info.loginAgentId) {
        const interrupted = data.includes("\x03");
        if (interrupted || /[\r\n]/.test(data)) finishLogin(s, interrupted);
        return { ok: true };
      }
      let output = "";
      for (const c of data.replaceAll("\x1b[200~", "").replaceAll("\x1b[201~", "")) {
        if (c === "\r" || c === "\n" || c === "\x03") {
          output += "\r\n";
          if (s.line === "exit") {
            s.info = { ...s.info, running: false, exitCode: 0, urls: [], services: [] };
          } else {
            if (c === "\x03") s.info = { ...s.info, urls: [], services: [] };
            else if (s.line === "npm run dev") {
              s.info = {
                ...s.info,
                urls: [address],
                services: [
                  { source: "output", state: "listening", port: 5173, url: address, owned: true },
                ],
              };
              output += `${address}\r\n`;
            } else if (s.line === "npm test") output += "全部通过  18 项\r\n";
            output += prompt(s.info.projectDir);
          }
          s.line = "";
          publish({ type: "terminal", terminal: s.info });
        } else if (c === "\x7f" && s.line) {
          s.line = s.line.slice(0, -1);
          output += "\b \b";
        } else if (c >= " " && c !== "\x7f") {
          s.line += c;
          output += c;
        }
      }
      if (output) {
        s.data = (s.data + output).slice(-128 * 1024);
        record(s.info, output);
        publish({
          type: "output",
          terminalId,
          instance: s.info.instance,
          data: output,
          seq: ++s.seq,
        });
      }
      return { ok: true };
    },
    async resize({ terminalId, instance }) {
      get(terminalId, instance);
      return { ok: true };
    },
    async replay({ terminalId, instance, after }) {
      const { seq, data, info } = get(terminalId);
      if (info.loginAgentId) return { seq, data };
      if (instance && info.instance !== instance)
        return { seq, instance: info.instance, data: "", kind: "replaced" };
      if (after === seq) return { seq, instance: info.instance, data: "", kind: "delta" };
      return { seq, data, instance: info.instance, kind: "snapshot" };
    },
    async close({ terminalId, instance }) {
      remove(terminalId, instance);
      return { ok: true };
    },
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}

import {
  type Client,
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
          `${color("14:32:41", 90)} ${color("提示", 33)} 预约表单.js 第 10 行还没写完`,
        ]
      : [`${color("10:23:51", 90)} ${color("更新", 32)} 说明.md`]),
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
  options: { slow?: boolean; failOnce?: boolean; signedIn?: (agentId: string) => void } = {},
): Terminal & { openLoginLink: (url: string) => boolean } {
  let fail = options.failOnce;
  const listeners = new Set<Parameters<Terminal["subscribe"]>[0]>();
  const sessions = new Map<string, MockSession>();
  const initialized = new Set<string>();
  function publish(event: Parameters<Parameters<Terminal["subscribe"]>[0]>[0]) {
    for (const l of listeners) l(event);
  }
  function get(id: string) {
    const session = sessions.get(id);
    if (!session) throw new ServiceError("terminal_missing");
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
  function seed(projectDir: string) {
    if (initialized.has(projectDir) || !projectDir.endsWith("咖啡店网站")) return;
    initialized.add(projectDir);
    const scene = new URLSearchParams(location.search).get("scene");
    for (const taskId of ["form", "done"]) {
      if (scene === "backup" && taskId === "form") continue;
      const terminalId = `${projectDir}/${taskId}`;
      const info = {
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
          info: { ...info, terminalId: second, title: "终端 2", command: undefined, urls: [] },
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
    async create({ terminalId, title, taskId, command, projectDir }) {
      if (sessions.has(terminalId)) throw new ServiceError("terminal_exists");
      const info = {
        terminalId,
        title: title || command || "终端",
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
    async input({ terminalId, data }) {
      const s = get(terminalId);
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
            s.info = { ...s.info, running: false, exitCode: 0, urls: [] };
          } else {
            if (c === "\x03") s.info = { ...s.info, urls: [] };
            else if (s.line === "npm run dev") {
              s.info = { ...s.info, urls: [address] };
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
        publish({ type: "output", terminalId, data: output, seq: ++s.seq });
      }
      return { ok: true };
    },
    async resize({ terminalId }) {
      get(terminalId);
      return { ok: true };
    },
    async replay({ terminalId }) {
      const { seq, data } = get(terminalId);
      return { seq, data };
    },
    async close({ terminalId }) {
      clearTimeout(sessions.get(terminalId)?.timer);
      sessions.delete(terminalId);
      publish({ type: "closed", terminalId });
      return { ok: true };
    },
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}

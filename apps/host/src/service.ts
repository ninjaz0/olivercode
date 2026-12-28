import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import {
  type BackgroundAction,
  type BackgroundPlan,
  type BackgroundStatus,
  ServiceError,
} from "@olivercode/contracts";
import { atomic } from "../../desktop/src/storage.ts";
import { version } from "./channel.ts";
import { xml } from "./policy.ts";

type Platform = BackgroundStatus["platform"];
export interface Target {
  platform: Platform;
  home: string;
  root: string;
  executable: string;
  available: boolean;
  uid?: number;
  transition?(restart: boolean, change: () => Promise<void>): Promise<void>;
}
export const flag = "--olivercode-background";
type Command = (program: string, args: string[]) => Promise<string>;
async function execute(program: string, args: string[]) {
  const bin =
    process.platform === "win32"
      ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", `${program}.exe`)
      : `/${program === "launchctl" ? "bin" : "usr/bin"}/${program}`;
  const { stdout } = await promisify(execFile)(bin, args, { windowsHide: true, timeout: 30000 });
  return stdout;
}
export function target(root: string, available: boolean): Target {
  return {
    root,
    available,
    platform:
      process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux",
    home: homedir(),
    uid: process.getuid?.(),
    executable: process.execPath,
  };
}

function definition(t: Target, name: string) {
  const exe = xml(t.executable);
  if (t.platform === "win32")
    return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
<RegistrationInfo><Description>OliverCode · ${name}</Description></RegistrationInfo>
<Triggers><LogonTrigger><Repetition><Interval>PT5M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition><Enabled>true</Enabled><UserId>__USER__</UserId></LogonTrigger></Triggers>
<Principals><Principal id="user"><UserId>__USER__</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><Hidden>true</Hidden><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure></Settings>
<Actions Context="user"><Exec><Command>${exe}</Command><Arguments>${flag}</Arguments></Exec></Actions></Task>`;
  if (t.platform === "darwin")
    return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>Label</key><string>${name}</string>
<key>ProgramArguments</key><array><string>${exe}</string><string>${flag}</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>30</integer><key>ProcessType</key><string>Background</string></dict></plist>\n`;
  const quoted = t.executable
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "%%")
    .replaceAll("$", "$$$$");
  return `[Unit]
Description=OliverCode · ${name}
After=graphical-session.target
StartLimitIntervalSec=60
StartLimitBurst=3
[Service]
ExecStart="${quoted}" ${flag}
Restart=on-failure
RestartSec=10
TimeoutStopSec=90
[Install]
WantedBy=default.target
`;
}

export async function serviceEnvironment(root: string) {
  const path = join(root, "service.env");
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const result: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const pair = /^(PATH|LANG|LC_ALL|NO_PROXY)=(.*)$/.exec(line);
    if (!pair?.[1] || !pair[2] || pair[2].includes("\0"))
      throw new ServiceError("service_environment");
    result[pair[1]] = pair[2];
  }
  return result;
}

export function serviceManager(t: Target, running: () => Promise<boolean>, run: Command = execute) {
  const windows = t.platform === "win32";
  const mac = t.platform === "darwin";
  const name = `com.olivercode.host.${createHash("sha256").update(t.root).digest("hex").slice(0, 12)}`;
  const location = windows
    ? join(t.root, `${name}.xml`)
    : mac
      ? join(t.home, "Library", "LaunchAgents", `${name}.plist`)
      : join(t.home, ".config", "systemd", "user", `${name}.service`);
  const unit = `${name}.service`;
  const domain = `gui/${t.uid}`;
  const job = `${domain}/${name}`;
  const env = join(t.root, "service.env");
  let pending: BackgroundPlan | undefined;
  let busy = false;
  async function owned() {
    const file = await lstat(location).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
    });
    if (!file) return false;
    if (
      !file.isFile() ||
      file.size > 65536 ||
      !(await readFile(location, windows ? "utf16le" : "utf8")).includes(name)
    )
      throw new ServiceError("service_conflict");
    return true;
  }
  async function status(): Promise<BackgroundStatus> {
    let installed = await owned();
    let paused = false;
    if (installed && t.available && !mac) {
      installed = await (windows
        ? run("schtasks", ["/Query", "/TN", name, "/XML"])
        : run("systemctl", ["--user", "is-enabled", unit])
      ).then(
        (value) => {
          paused =
            windows &&
            /<Settings>[\s\S]*?<Enabled>false<\/Enabled>/.test(value.replaceAll("\0", ""));
          return true;
        },
        () => false,
      );
    }
    return {
      platform: t.platform,
      name,
      location,
      installed,
      paused,
      running: await running(),
      available: t.available,
      version,
    };
  }
  async function plan({ action }: { action: BackgroundAction }) {
    if (!t.available) throw new ServiceError("service_unavailable");
    const before = await status();
    const operation = windows
      ? "Windows 任务计划程序"
      : mac
        ? "macOS 登录代理"
        : "systemd 用户服务";
    const steps = {
      install: `在${operation}中登记，当前用户下次登录后在后台运行，不打开窗口。`,
      repair: `按当前软件位置重新写入${operation}，下次登录生效。`,
      restart: "重新启动后台，执行中的任务可能中断。桌面会重新连接。",
      stop: windows
        ? "停止后台并暂停登录启动项，执行中的任务可能中断。可用「重启服务」恢复。"
        : "停止后台，执行中的任务可能中断。下次登录仍会启动。",
      remove: "停止后台并移除登录启动项，执行中的任务可能中断。保留资料和服务配置。",
      uninstall:
        "停止并卸载后台服务，移除登录启动项和 service.env。保留任务、设置、备份和桌面软件。",
    };
    pending = {
      action,
      planId: randomUUID(),
      status: before,
      steps: [
        steps[action],
        location,
        ...(action === "install" || action === "repair" ? [t.executable, env] : []),
      ],
    };
    return pending;
  }
  async function stop(active: boolean, remove: boolean) {
    if (windows) {
      if (active) await run("schtasks", ["/End", "/TN", name]);
      if (remove) await run("schtasks", ["/Delete", "/TN", name, "/F"]);
    } else if (mac) {
      if (
        active ||
        (await run("launchctl", ["print", job]).then(
          () => true,
          () => false,
        ))
      )
        await run("launchctl", ["bootout", job]);
    } else {
      if (active) await run("systemctl", ["--user", "stop", unit]);
      if (remove) await run("systemctl", ["--user", "disable", unit]);
    }
  }
  async function apply({ planId }: { planId: string }) {
    const saved = pending;
    if (busy || !saved || saved.planId !== planId) throw new ServiceError("plan_expired");
    pending = undefined;
    busy = true;
    try {
      const before = await status();
      if (JSON.stringify(before) !== JSON.stringify(saved.status))
        throw new ServiceError("plan_expired");
      const { action } = saved;
      if (action === "install" || action === "repair") {
        if (/[\r\n\0]/.test(t.executable)) throw new ServiceError("invalid_executable");
        await mkdir(dirname(location), { recursive: true, mode: 0o700 });
        let file = definition(t, name);
        if (windows) {
          const sid = (await run("whoami", ["/user", "/fo", "csv", "/nh"])).match(
            /S-1-[0-9-]+/,
          )?.[0];
          if (!sid) throw new ServiceError("service_user");
          file = file.replaceAll("__USER__", sid);
        }
        const old = (await owned()) ? await readFile(location) : undefined;
        const data = windows ? Buffer.from(`\ufeff${file}`, "utf16le") : Buffer.from(file);
        await atomic(location, data);
        try {
          if (windows)
            await run("schtasks", [
              "/Create",
              "/TN",
              name,
              "/XML",
              location,
              ...(old ? ["/F"] : []),
            ]);
          else if (!mac) {
            await run("systemctl", ["--user", "daemon-reload"]);
            await run("systemctl", ["--user", "enable", unit]);
          }
          if (!(await status()).installed) throw new ServiceError("service_verify");
        } catch (error) {
          if (old) await atomic(location, old);
          else await rm(location, { force: true });
          throw error;
        }
        if (!(await lstat(env).catch(() => undefined)))
          await atomic(env, "# PATH, LANG, LC_ALL, NO_PROXY\n");
      } else {
        const restart = action === "restart";
        if (restart && !before.installed) throw new ServiceError("service_missing");
        async function change() {
          if (restart) {
            if (windows) {
              if (before.running) await stop(true, false);
              await run("schtasks", ["/Change", "/TN", name, "/Enable"]);
              await run("schtasks", ["/Run", "/TN", name]);
            } else if (mac) {
              await stop(before.running, false);
              await run("launchctl", ["bootstrap", domain, location]);
            } else await run("systemctl", ["--user", "restart", unit]);
            return;
          }
          const remove = action !== "stop";
          if (windows && !remove && before.installed)
            await run("schtasks", ["/Change", "/TN", name, "/Disable"]);
          if (before.installed || before.running) await stop(before.running, remove);
          if (remove && (await owned())) {
            await rm(location);
            if (!mac && !windows) await run("systemctl", ["--user", "daemon-reload"]);
          }
          if (action === "uninstall") await rm(env, { force: true });
        }
        if (t.transition && (restart || before.running)) await t.transition(restart, change);
        else await change();
      }
      return await status();
    } catch (error) {
      throw error instanceof ServiceError ? error : new ServiceError("service_change_failed");
    } finally {
      busy = false;
    }
  }
  return { status, plan, apply };
}

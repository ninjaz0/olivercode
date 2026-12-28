import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import {
  type ActionPlan,
  canSaveAction,
  type EnginePort,
  ServiceError,
  type Task,
  TerminalAction,
  terminalSecret,
} from "@olivercode/contracts";
import type { Shell } from "./shells.ts";

type Source = NonNullable<TerminalAction["source"]>;
type Scripts = NonNullable<ActionPlan["scripts"]>;
const files: Source["file"][] = [".olivercode.json", "t3.json", "package.json"];
const invalid = () => new ServiceError("invalid_command");
export const validCommand = (command: string) =>
  !!command.trim() &&
  command.length <= 8192 &&
  !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(command);

export function preview(raw: string) {
  if (
    terminalSecret(raw) ||
    !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/?#]|$)/i.test(raw) ||
    /[\s\\\p{Cc}\p{Bidi_Control}]/u.test(raw)
  )
    return;
  const url = URL.parse(raw);
  if (
    url &&
    !url.username &&
    !url.password &&
    url.port !== "0" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  )
    return url.href;
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Fixed direct children only. Refuse symlinks, junctions, hard links and files
// swapped between inspection and opening. Never interpret a project module.
function read(dir: string, file: Source["file"]) {
  const path = join(dir, file);
  const before = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!before) return;
  if (!before.isFile() || before.nlink !== 1n || before.size > 256n * 1024n) throw invalid();
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (
      !stat.isFile() ||
      stat.nlink !== 1n ||
      stat.ino !== before.ino ||
      stat.dev !== before.dev ||
      stat.size !== before.size ||
      realpathSync.native(path) !== path
    )
      throw invalid();
    const data = Buffer.alloc(Number(stat.size));
    if (
      readSync(fd, data) !== data.length ||
      fstatSync(fd, { bigint: true }).mtimeNs !== stat.mtimeNs
    )
      throw invalid();
    const parsed: unknown = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(data));
    if (!object(parsed)) throw invalid();
    return parsed;
  } finally {
    closeSync(fd);
  }
}

function npm(scripts: Record<string, unknown>, key: string) {
  if (!/^[a-zA-Z0-9_][\w:.-]{0,119}$/.test(key)) throw invalid();
  const lines: Scripts = [];
  for (const name of [`pre${key}`, key, `post${key}`]) {
    if (!Object.hasOwn(scripts, name)) continue;
    const command = scripts[name];
    if (typeof command !== "string" || !validCommand(command) || terminalSecret(command))
      throw invalid();
    lines.push({ name, command });
  }
  return lines;
}

function inspect(dir: string, file: Source["file"]) {
  const data = read(dir, file);
  const rows = file === ".olivercode.json" ? data?.actions : data?.scripts;
  const actions: TerminalAction[] = [];
  const bodies = new Map<string, Scripts>();
  let invalid = false;
  if (rows === undefined) return { actions, bodies, invalid };
  if (!object(rows) && !Array.isArray(rows)) throw new ServiceError("invalid_actions");
  const pairs: [string, unknown][] = Object.entries(rows);
  for (const [name, value] of pairs.slice(0, 50)) {
    try {
      const row: Record<string, unknown> = object(value) ? value : { command: value };
      const key = Array.isArray(rows) ? row.name : name;
      if (
        typeof key !== "string" ||
        !validCommand(key) ||
        key.length > 120 ||
        actions.some((a) => a.source?.key === key)
      )
        throw new ServiceError("invalid_action");
      const pkg = file === "package.json";
      if (pkg) {
        if (!object(rows)) throw new ServiceError("invalid_scripts");
        bodies.set(key, npm(rows, key));
      }
      const action = TerminalAction.parse({
        actionId: randomUUID(),
        name: row.name ?? key,
        command: pkg ? `npm run ${key}` : row.command,
        openPreview: false,
        source: { file, key },
        icon: row.icon,
        previewUrl: row.previewUrl,
        stopOnSettle: row.stopOnSettle,
      });
      if (
        !validCommand(action.name) ||
        action.name.length > 120 ||
        !validCommand(action.command) ||
        (action.previewUrl && !preview(action.previewUrl))
      )
        throw new ServiceError("invalid_action");
      actions.push(action);
    } catch {
      invalid = true;
    }
  }
  return { actions, bodies, invalid: invalid || pairs.length > 50 };
}

export function candidates(dir: string) {
  const actions: TerminalAction[] = [];
  let invalid = false;
  for (const file of files) {
    try {
      const batch = inspect(dir, file);
      actions.push(...batch.actions);
      invalid ||= batch.invalid;
    } catch {
      invalid = true;
    }
  }
  return { actions, invalid };
}

export interface Location {
  cwd: string;
  ino: bigint;
  dev: bigint;
}
interface Approval {
  taskId: string;
  owner: string;
  root: Location;
  at: number;
  plan: ActionPlan;
  generation: symbol;
}
const changed = () => new ServiceError("action_changed");
export class ActionPlans {
  private plans = new Map<string, Approval>();
  private generations = new Map<string, symbol>();
  check(approval: Approval) {
    if (
      this.generations.get(approval.taskId) !== approval.generation ||
      Date.now() - approval.at > 120000
    )
      throw changed();
  }
  take(id: string) {
    const approval = this.plans.get(id);
    this.plans.delete(id);
    if (!approval) throw changed();
    this.check(approval);
    return approval;
  }
  cancel(taskId: string) {
    this.generations.delete(taskId);
    for (const [id, p] of this.plans) if (p.taskId === taskId) this.plans.delete(id);
  }
  async prepare(
    task: Task,
    root: Location,
    actionId: string,
    engine?: EnginePort,
    defaults?: () => TerminalAction[],
    previous?: Approval,
  ) {
    // A task can be settled or relocated while the engine is answering,
    // including after a one-use plan was removed from the pending map.
    const generation = this.generations.get(task.taskId) ?? Symbol();
    this.generations.set(task.taskId, generation);
    if (previous) this.check(previous);
    const project = await engine?.request({ type: "project", projectDir: task.projectDir });
    if (this.generations.get(task.taskId) !== generation) throw changed();
    if (project?.type !== "project" || !project.trusted || project.projectDir !== task.projectDir)
      throw new ServiceError("not_trusted");
    const actions = project.actions.length ? project.actions : defaults?.();
    const action = actions?.find((a) => a.actionId === actionId);
    if (
      !action ||
      !canSaveAction(action) ||
      !validCommand(action.command) ||
      !validCommand(action.name) ||
      (action.previewUrl && !preview(action.previewUrl))
    )
      throw invalid();
    let scripts: Scripts | undefined;
    if (action.source) {
      const { file, key } = action.source;
      const batch = inspect(root.cwd, file);
      const actual = batch.actions.find((a) => a.source?.key === key);
      if (!actual || actual.command !== action.command) throw changed();
      scripts = batch.bodies.get(key);
    }
    if (/[\p{Cc}\p{Bidi_Control}]/u.test(task.workDir)) throw changed();
    const plan = {
      planId: previous?.plan.planId ?? randomUUID(),
      action: structuredClone(action),
      workDir: task.workDir,
      scripts,
    };
    if (previous) {
      if (
        task.projectDir !== previous.owner ||
        previous.root.ino !== root.ino ||
        previous.root.dev !== root.dev ||
        root.cwd !== previous.root.cwd ||
        JSON.stringify(plan) !== JSON.stringify(previous.plan)
      )
        throw changed();
    } else {
      for (const [id, entry] of this.plans) {
        if (Date.now() - entry.at > 120000 || this.plans.size >= 64) this.plans.delete(id);
      }
      this.plans.set(plan.planId, {
        taskId: task.taskId,
        generation,
        owner: task.projectDir,
        root,
        at: Date.now(),
        plan,
      });
    }
    return structuredClone(plan);
  }
}

// One process per action, so completion and stop have a definite scope.
export function actionShell(shell: Shell, command: string): Shell {
  if (process.platform === "win32") {
    const code = `[Console]::InputEncoding=[Console]::OutputEncoding=$OutputEncoding=[Text.UTF8Encoding]::new($false);\n${command}`;
    return {
      ...shell,
      args: [
        "-NoLogo",
        "-NoProfile",
        "-EncodedCommand",
        Buffer.from(code, "utf16le").toString("base64"),
      ],
    };
  }
  return { ...shell, args: [...shell.args.filter((a) => a !== "-i"), "-c", command] };
}

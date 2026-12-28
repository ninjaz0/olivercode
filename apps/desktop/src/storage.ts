import { randomUUID } from "node:crypto";
import { appendFile, lstat, mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  AppSettings,
  type ManagedPolicy,
  type Service,
  ServiceError,
  type SettingsApi,
} from "@olivercode/contracts";
import { z } from "zod";
import { checkAccess, restrictSettings } from "../../host/src/limits.ts";
import { endpoints } from "./wire.ts";

export async function atomic(path: string, content: string | Uint8Array) {
  const temp = join(dirname(path), `.oc-${randomUUID()}.tmp`);
  const file = await open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(content, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temp, path);
        break;
      } catch (error) {
        if (
          attempt >= 3 ||
          !["EBUSY", "EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")
        )
          throw error;
        await delay(30 * (attempt + 1));
      }
    }
    if (process.platform !== "win32") {
      const folder = await open(dirname(path), "r");
      try {
        await folder.sync();
      } finally {
        await folder.close();
      }
    }
  } finally {
    await rm(temp, { force: true });
  }
}

export async function readJson<T>(
  path: string,
  schema: z.ZodType<T>,
  fallback: T,
  signal?: AbortSignal,
): Promise<T> {
  let data: string;
  try {
    data = await readFile(path, { encoding: "utf8", signal });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
  try {
    return schema.parse(JSON.parse(data));
  } catch {
    await rename(path, `${path}.bad-${randomUUID()}`);
    await atomic(path, JSON.stringify(fallback));
    return fallback;
  }
}

export async function createSettings(
  dir: string,
  apply?: (next: AppSettings) => Promise<void>,
  signal?: AbortSignal,
  policy?: ManagedPolicy,
): Promise<Service<typeof SettingsApi>> {
  const path = join(dir, "settings.json");
  // Hand-edited appearance preferences must not reset unrelated settings.
  // Keep IPC writes strict and only tolerate damage while reading the file.
  const disk = AppSettings.extend({
    appearance: AppSettings.shape.appearance.catch(undefined),
    shortcuts: AppSettings.shape.shortcuts.catch(undefined),
    sounds: AppSettings.shape.sounds.catch(undefined),
    cssEnabled: AppSettings.shape.cssEnabled.catch(false),
  });
  const schema = policy?.defaults
    ? z.preprocess(
        (raw) =>
          raw && typeof raw === "object" && !Array.isArray(raw)
            ? { ...policy.defaults, ...raw }
            : raw,
        disk,
      )
    : disk;
  let current = await readJson(path, schema, AppSettings.parse(policy?.defaults ?? {}), signal);
  let serial = Promise.resolve();
  const listeners = new Set<(event: { type: "changed"; settings: AppSettings }) => void>();
  return {
    handlers: {
      async get() {
        await serial;
        return restrictSettings(current, policy);
      },
      set(patch) {
        const write = serial.then(async () => {
          if (Object.keys(patch).some((key) => !Object.hasOwn(AppSettings.shape, key)))
            throw new ServiceError("invalid_setting");
          checkAccess(policy, "settings", "set", patch);
          const next = AppSettings.parse({ ...current, ...patch });
          const effective = restrictSettings(next, policy);
          await atomic(path, JSON.stringify(next, null, 2));
          await apply?.(effective);
          current = next;
          for (const listener of listeners) listener({ type: "changed", settings: effective });
          return effective;
        });
        serial = write.then(
          () => {},
          () => {},
        );
        return write;
      },
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async close() {
      await serial;
      listeners.clear();
    },
  };
}

const logName = /^\d{4}-\d{2}-\d{2}\.log$/;
const day = (at: number) => new Date(at).toISOString().slice(0, 10);
const actions = [
  "start",
  "stop",
  "window_open",
  "window_hidden",
  "quit_requested",
  "second_instance",
  "engine_ready",
  "engine_exit",
  "engine_failed",
  "engine_recovered",
  "renderer_failed",
  "window_failed",
  "shutdown_failed",
  "ipc_rejected",
] as const;
type Action = (typeof actions)[number];
const operations = new Set([
  "unknown.unknown",
  "shell.pathForFile",
  ...Object.entries(endpoints).flatMap(([service, api]) =>
    Object.keys(api.methods).map((method) => `${service}.${method}`),
  ),
]);
const logCode = /^[a-z_]{1,40}$/;
// Never accept error text, request payloads or process output. Re-filter on export too.
export function cleanLog(line: string) {
  const [at, action, ...rest] = line.split(" ");
  if (
    !at ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(at) ||
    !actions.some((item) => item === action)
  )
    return "";
  if (!rest.length) return line;
  if (action === "engine_exit" && rest.length === 1 && /^-?\d{1,10}$/.test(rest[0] ?? ""))
    return line;
  if (
    action === "ipc_rejected" &&
    rest.length === 2 &&
    operations.has(rest[0] ?? "") &&
    logCode.test(rest[1] ?? "")
  )
    return line;
  return "";
}
export class LocalLog {
  private readonly dir: string;
  private queue = Promise.resolve();
  private date = "";
  private days: number;
  constructor(root: string, days = 7) {
    this.days = days;
    this.dir = join(root, "logs");
  }
  retain(days: AppSettings["health"]["logDays"]) {
    if (days === this.days) return;
    this.days = days;
    this.queue = this.queue
      .then(async () => {
        await this.files(Date.now());
      })
      .catch(() => {});
  }
  private async files(now: number) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const files: string[] = [];
    for (const entry of await readdir(this.dir, { withFileTypes: true })) {
      if (!entry.isFile() || !logName.test(entry.name)) continue;
      const path = join(this.dir, entry.name);
      if (entry.name < day(now - (this.days - 1) * 86400000) || entry.name > `${day(now)}.log`)
        await rm(path);
      else if ((await lstat(path)).nlink === 1) files.push(path);
    }
    return files.sort();
  }
  rejected(raw: unknown, error: unknown) {
    const code =
      error instanceof ServiceError && logCode.test(error.code) ? error.code : "operation_failed";
    const call = raw as { service?: unknown; method?: unknown } | null;
    const key =
      typeof call?.service === "string" && typeof call.method === "string"
        ? `${call.service}.${call.method}`
        : "";
    return this.append(`ipc_rejected ${operations.has(key) ? key : "unknown.unknown"} ${code}`);
  }
  engineExit(code: number) {
    return this.append(`engine_exit ${code}`);
  }
  write(action: Action, now = Date.now()) {
    return this.append(action, now);
  }
  private append(action: string, now = Date.now()) {
    this.queue = this.queue
      .then(async () => {
        const date = day(now);
        if (date !== this.date) {
          await this.files(now);
          this.date = date;
        }
        const path = join(this.dir, `${date}.log`);
        const stat = await lstat(path).catch(() => undefined);
        if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.size >= 1_000_000)) return;
        const line = cleanLog(`${new Date(now).toISOString()} ${action}`);
        if (line) await appendFile(path, `${line}\n`, { mode: 0o600 });
      })
      .catch(() => {
        /* A full disk must not block shutdown. */
      });
    return this.queue;
  }
  async export(path: string) {
    await this.queue;
    const lines: string[] = [];
    for (const file of await this.files(Date.now())) {
      for (const line of (await readFile(file, "utf8")).split(/\r?\n/)) {
        const clean = cleanLog(line);
        if (clean) lines.push(clean);
      }
    }
    await atomic(path, `${lines.join("\r\n")}\r\n`);
  }
}

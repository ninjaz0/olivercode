import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { stripVTControlCharacters } from "node:util";
import { ServiceError, type TerminalInfo, terminalSecret } from "@olivercode/contracts";

export const lifetime = 7 * 86400_000;
const limit = 256 * 1024;
const maxTasks = 64;
const maxLine = 8192;

function plain(line: string) {
  const value = line.replace(/[\p{Cc}\p{Bidi_Control}]/gu, (c) => (c === "\t" ? " " : ""));
  // Best effort only. The opt-in notice also covers arbitrary unlabelled secrets.
  if (
    terminalSecret(value) ||
    /(?:pass(?:wd|word)?|secret|token|cookie|authorization|bearer|api[-_ ]?key|密码|密钥|验证码|令牌|私钥|PRIVATE KEY|sk-[\w-]{10,}|gh[pousr]_|:\/\/[^/\s]+@|https?:\/\/\S+[?#])/iu.test(
      value,
    )
  )
    return "［已略去可能含敏感信息的一行］";
  return value;
}

type Pending = { taskId: string; line: string; over: boolean; inKey: boolean };
// An independent journal scoped to the current AI mode. No output is read from
// disk into a live xterm. Store only complete, filtered lines since opt-in.
export class History {
  private path?: string;
  private db?: DatabaseSync;
  private enabled = new Map<string, string>();
  private lines = new Map<string, Pending>();
  private pending = new Map<string, string>();
  private timer?: NodeJS.Timeout;
  private expiry?: NodeJS.Timeout;
  private failed = false;
  constructor(dir: string | undefined, tasks: ReadonlyMap<string, { workDir: string }>) {
    if (!dir) return;
    this.path = join(dir, "terminal-history.sqlite");
    if (!existsSync(this.path)) return;
    try {
      const db = this.open();
      this.prune();
      for (const row of db.prepare("SELECT task, dir FROM preferences").all()) {
        const task = String(row.task);
        const dir = String(row.dir);
        if (tasks.get(task)?.workDir === dir) this.enabled.set(task, dir);
        else this.remove(task);
      }
    } catch {
      this.failed = true;
    }
  }
  private open() {
    if (this.db) return this.db;
    if (!this.path) throw new ServiceError("unsupported");
    const stat = lstatSync(this.path, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new ServiceError("unsafe_path");
    const db = new DatabaseSync(this.path);
    db.exec(`PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS preferences(task TEXT PRIMARY KEY, dir TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS output(task TEXT NOT NULL REFERENCES preferences(task) ON DELETE CASCADE,
        at INTEGER NOT NULL, text TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS by_task ON output(task, at);`);
    this.db = db;
    this.expiry = setInterval(() => {
      try {
        this.prune();
      } catch {
        this.failed = true;
      }
    }, 3600_000);
    this.expiry.unref();
    return db;
  }
  private prune() {
    this.db?.prepare("DELETE FROM output WHERE at <= ?").run(Date.now() - lifetime);
  }
  deleted(task: string) {
    try {
      this.remove(task);
    } catch {
      // Do not break the engine subscription. Reconcile against tasks on startup.
      this.failed = true;
    }
  }
  remove(task: string) {
    this.enabled.delete(task);
    this.pending.delete(task);
    for (const [id, row] of this.lines) if (row.taskId === task) this.lines.delete(id);
    this.db?.prepare("DELETE FROM preferences WHERE task = ?").run(task);
  }
  set(task: string, dir: string, enabled: boolean) {
    if (!enabled) return this.remove(task);
    if (this.enabled.get(task) === dir) return;
    if (this.enabled.size >= maxTasks) throw new ServiceError("history_limit");
    this.open().prepare("INSERT OR REPLACE INTO preferences VALUES (?, ?)").run(task, dir);
    this.enabled.set(task, dir);
  }
  read(task: string, dir: string) {
    if (this.failed) throw new ServiceError("history_failed");
    if (this.enabled.get(task) !== dir) return { enabled: false, text: "" };
    this.flush();
    this.prune();
    const rows = this.open()
      .prepare("SELECT at,text FROM output WHERE task = ? ORDER BY rowid")
      .all(task);
    const last = rows.at(-1);
    return {
      enabled: true,
      text: rows.map((r) => r.text).join(""),
      updatedAt: last ? Number(last.at) : undefined,
    };
  }
  append(info: TerminalInfo, data: string, end = false) {
    const { taskId, instance, projectDir } = info;
    if (info.loginAgentId || !instance || !taskId || this.enabled.get(taskId) !== projectDir)
      return;
    const row = this.lines.get(instance) ?? { taskId, line: "", over: false, inKey: false };
    const parts = stripVTControlCharacters(data).split("\n");
    const last = parts.pop() ?? "";
    let text = "";
    if (end && (last || row.line || row.over)) parts.push(last);
    for (const part of parts) {
      const line = row.line + part;
      if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line)) row.inKey = true;
      if (row.inKey) {
        if (/-----END [A-Z ]*PRIVATE KEY-----/.test(line)) row.inKey = false;
      } else {
        text += !row.over && line.length <= maxLine ? `${plain(line)}\n` : "［已略去过长的一行］\n";
      }
      row.line = "";
      row.over = false;
    }
    if (end) this.lines.delete(instance);
    else {
      row.over ||= row.line.length + last.length > maxLine;
      if (!row.over) row.line += last;
      this.lines.set(instance, row);
    }
    if (!text) return;
    const pending = (this.pending.get(taskId) ?? "") + text;
    this.pending.set(taskId, pending.length > limit ? pending.slice(-limit) : pending);
    this.timer ??= setTimeout(() => {
      try {
        this.flush();
      } catch {
        this.failed = true;
      }
    }, 1000);
    this.timer.unref();
  }
  private flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const db = this.db;
    if (!db || !this.pending.size) return;
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const [id, data] of this.pending) {
        const bytes = Buffer.from(data);
        const text =
          bytes.length <= limit
            ? data
            : bytes
                .subarray(bytes.length - limit)
                .toString()
                .replace(/^[^\n]*\n/u, "");
        db.prepare("INSERT INTO output VALUES (?, ?, ?)").run(id, Date.now(), text);
        db.prepare(`DELETE FROM output WHERE rowid IN (
          SELECT n FROM (SELECT rowid AS n, sum(length(CAST(text AS BLOB)))
            OVER (ORDER BY rowid DESC) AS size FROM output WHERE task = ?) WHERE size > ?)`).run(
          id,
          limit,
        );
      }
      db.exec("COMMIT");
      this.pending.clear();
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  close() {
    clearInterval(this.expiry);
    try {
      this.flush();
    } finally {
      this.db?.close();
    }
  }
}

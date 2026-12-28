import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, mkdir, mkdtemp, open, rm, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import {
  Manifest,
  remoteChunk,
  type TransferAction,
  type TransferReply,
} from "@olivercode/contracts";
import type { Engine } from "../../../engine/src/index.ts";
import { metadata, native, rootPath } from "../../../files/src/paths.ts";
import { type Devices, deny, digest } from "../devices.ts";
import { clean } from "../project.ts";
import { allowedPath, inspectFile } from "./inventory.ts";

export interface Incoming {
  engine: Pick<Engine, "request" | "peerImport" | "peerImported">;
  store: string;
  projects: string;
  gitPath: string;
  allow: (agentId: string) => boolean;
  before: () => Promise<void>;
  adopt: (projectDir: string) => Promise<void>;
}
async function read(input: FileHandle, offset: number, length: number, signal: AbortSignal) {
  const data = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; ) {
    signal.throwIfAborted();
    const { bytesRead } = await input.read(data, i, length - i, offset + i);
    if (!bytesRead) deny("stale");
    i += bytesRead;
  }
  return data;
}
async function directory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const root = rootPath(path);
  if (metadata(path).isSymbolicLink()) deny("invalid");
  return root;
}
async function unpack(
  input: FileHandle,
  m: Manifest,
  header: number,
  root: string,
  signal: AbortSignal,
) {
  let position = header;
  for (const file of m.files) {
    signal.throwIfAborted();
    const path = join(root, file.path);
    const parent = await directory(dirname(path));
    if (parent !== dirname(path)) deny("invalid");
    const out = await open(native(path), "wx", file.executable ? 0o700 : 0o600);
    try {
      const hash = createHash("sha256");
      for (let left = file.size; left > 0; ) {
        const part = await read(input, position, Math.min(left, remoteChunk), signal);
        hash.update(part);
        await out.writeFile(part, { signal });
        position += part.length;
        left -= part.length;
      }
      if (hash.digest("hex") !== file.hash) deny("stale");
      await out.sync();
    } finally {
      await out.close();
    }
  }
}
// No refs, hooks, filters, credentials or repository config from the sender.
async function init(git: string, root: string, signal: AbortSignal) {
  await promisify(execFile)(git, ["init", "--quiet", "--template=", "--initial-branch=main"], {
    cwd: root,
    windowsHide: true,
    signal,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: root,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
}
export function receiver(devices: Devices, options: Incoming) {
  const { db } = devices;
  db.exec(`CREATE TABLE IF NOT EXISTS incoming(
 device TEXT NOT NULL, move TEXT NOT NULL, target TEXT NOT NULL, bytes INTEGER NOT NULL, header INTEGER NOT NULL,
 folder TEXT, phase TEXT NOT NULL, PRIMARY KEY(device,move))`);
  const locks = new Set<string>();
  async function agents() {
    const reply = await options.engine.request({ type: "agents" });
    if (reply.type !== "agents") deny("unavailable");
    return reply.agents
      .filter(
        ({ status: s }) =>
          s.installed !== false && s.login !== "unauthenticated" && options.allow(s.agentId),
      )
      .map(({ status: s }) => ({ agentId: s.agentId, name: clean(s.name || s.agentId) }));
  }
  return async (
    device: string,
    step: TransferAction,
    signal: AbortSignal,
  ): Promise<TransferReply> => {
    const type = "transfer" as const;
    if (step.action === "agents") return { type, agents: await agents(), offset: 0 };
    const { moveId } = step,
      key = device + moveId;
    if (locks.has(key)) deny("slow_down");
    locks.add(key);
    try {
      const base = await directory(options.store);
      signal.throwIfAborted();
      if (step.action === "begin") {
        if (step.header <= 0 || step.header > 32 * 1024 * 1024 || step.bytes < step.header)
          deny("too_large");
        db.prepare("INSERT OR IGNORE INTO incoming VALUES(?,?,?,?,?,NULL,'sending')").run(
          device,
          moveId,
          randomUUID(),
          step.bytes,
          step.header,
        );
      }
      const row = db
        .prepare("SELECT * FROM incoming WHERE device=? AND move=?")
        .get(device, moveId);
      if (!row) deny("stale");
      const target = String(row.target),
        bytes = Number(row.bytes),
        header = Number(row.header);
      const result = { type, offset: bytes, taskId: target };
      if (step.action === "begin" && (step.bytes !== bytes || step.header !== header))
        deny("stale");
      if (row.phase === "cancelled") return { type, offset: 0, cancelled: true };
      if (row.phase === "done") return result;
      const sourceId = `peer/${device}/${moveId}`;
      if (row.phase === "committing" && options.engine.peerImported(sourceId)) {
        await options.adopt(String(row.folder));
        db.prepare("UPDATE incoming SET phase='done' WHERE device=? AND move=?").run(
          device,
          moveId,
        );
        return result;
      }
      const file = join(base, target);
      if (step.action === "cancel") {
        signal.throwIfAborted();
        db.prepare("UPDATE incoming SET phase='cancelled' WHERE device=? AND move=?").run(
          device,
          moveId,
        );
        await rm(file, { force: true });
        if (row.folder) await rm(String(row.folder), { recursive: true, force: true });
        return { type, offset: 0, cancelled: true };
      }
      const input = await open(
        file,
        constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0),
        0o600,
      );
      try {
        const stat = await input.stat(),
          offset = stat.size;
        if (!stat.isFile() || stat.nlink !== 1 || offset > bytes) deny("invalid");
        if (step.action === "begin") {
          const space = await statfs(base);
          if (space.bavail * space.bsize < bytes - offset + (row.folder ? 0 : bytes))
            deny("too_large");
          return { type, offset };
        }
        if (step.action === "chunk") {
          const data = Buffer.from(step.data, "base64");
          if (row.phase !== "sending" || step.offset !== offset || offset + data.length > bytes)
            deny("stale");
          signal.throwIfAborted();
          for (let i = 0; i < data.length; ) {
            const { bytesWritten } = await input.write(data, i, data.length - i, offset + i);
            if (!bytesWritten) deny("unavailable");
            i += bytesWritten;
          }
          return { type, offset: offset + data.length };
        }
        if (offset !== bytes) deny("stale");
        await input.sync();
        const raw = await read(input, 0, header, signal);
        if (digest(raw) !== moveId) deny("invalid");
        const m = Manifest.parse(JSON.parse(raw.toString("utf8")));
        if (
          clean(m.title) !== m.title ||
          clean(m.summary) !== m.summary ||
          !m.files.every((f) => allowedPath(f.path)) ||
          m.files.reduce((n, f) => n + f.size, header) !== bytes
        )
          deny("invalid");
        const names = new Set(m.files.map((f) => f.path.normalize("NFC").toLowerCase()));
        if (names.size !== m.files.length) deny("invalid");
        if (!(await agents()).some((a) => a.agentId === m.agentId)) deny("unavailable");
        await options.before();
        signal.throwIfAborted();
        if (step.action === "prepare") {
          if (row.folder) return { type, offset };
          const root = await mkdtemp(join(await directory(options.projects), "Oliver-"));
          try {
            await unpack(input, m, header, root, signal);
            if (m.git) await init(options.gitPath, root, signal);
            signal.throwIfAborted();
            db.prepare("UPDATE incoming SET folder=?,phase='ready' WHERE device=? AND move=?").run(
              root,
              device,
              moveId,
            );
          } catch (e) {
            await rm(root, { recursive: true, force: true });
            throw e;
          }
          return { type, offset };
        }
        if (!row.folder) deny("stale");
        const projectDir = String(row.folder);
        if (rootPath(projectDir) !== projectDir) deny("stale");
        for (const item of m.files) {
          const actual = await inspectFile(projectDir, item.path, signal);
          if (actual.hash !== item.hash) deny("stale");
        }
        signal.throwIfAborted();
        db.prepare("UPDATE incoming SET phase='committing' WHERE device=? AND move=?").run(
          device,
          moveId,
        );
        const at = Date.now();
        await options.engine.peerImport(
          {
            sourceId,
            projectDir,
            agentId: m.agentId,
            messages: [
              { role: "user", text: m.title, at },
              ...(m.summary.trim() ? [{ role: "assistant" as const, text: m.summary, at }] : []),
            ],
          },
          target,
          device,
          signal,
        );
        await options.adopt(projectDir);
        db.prepare("UPDATE incoming SET phase='done' WHERE device=? AND move=?").run(
          device,
          moveId,
        );
        return result;
      } finally {
        await input.close();
      }
    } finally {
      locks.delete(key);
    }
  };
}

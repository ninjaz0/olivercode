import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { basename, join, normalize, win32 } from "node:path";
import { type ImportItem, ServiceError } from "@olivercode/contracts";
import type { SystemInfo } from "./programs.ts";

type Source = "codex" | "claude" | "pi";
type Message = { role: "user" | "assistant"; text: string; at: number };

export interface ImportedConversation {
  sourceId: string;
  agentId: Source;
  projectDir: string;
  messages: Message[];
}
// The engine must deduplicate sourceId and store inert, untrusted history. Never
// trust the folder, restore a live session or send these messages to an agent.
export type ImportConversation = (
  conversation: ImportedConversation,
) => Promise<"imported" | "duplicate">;

const digest = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const maxFile = 16 * 1024 * 1024;
const maxLine = 512 * 1024;
const maxText = 64_000;
const excluded = new Set([
  ".git",
  ".hg",
  ".svn",
  ".codex",
  ".claude",
  ".pi",
  ".trash",
  ".trashes",
  "$recycle.bin",
  "node_modules",
  ".cache",
  "__pycache__",
  ".venv",
  "vendor",
  "appdata",
  "system volume information",
]);
function excludedFolder(path: string, home: string, windows: boolean) {
  const key = (s: string) =>
    (windows ? s.replaceAll("\\", "/").toLowerCase() : s).replace(/\/+$/, "");
  const root = key(path);
  if (!root || root === key(home) || /^[a-z]:$/i.test(root)) return true;
  if (windows && /^[a-z]:\/(windows|program files( \(x86\))?|programdata)(\/|$)/.test(root))
    return true;
  if (!windows && /^\/(System|Library|bin|sbin|dev|proc|sys|etc|usr\/(lib|bin))(\/|$)/.test(root))
    return true;
  return root.split("/").some((part) => excluded.has(part.toLowerCase()));
}

// Bounded even if a single file contains years of short messages.
function clip(rows: Message[]) {
  if (
    rows.length <= 100 &&
    rows.every((r) => r.text.length <= 8192) &&
    rows.reduce((n, r) => n + r.text.length, 0) <= maxText
  )
    return rows;
  const first = rows.find((m) => m.role === "user");
  const head = first ? { ...first, text: first.text.slice(0, 8192).toWellFormed() } : undefined;
  let left = maxText - (head?.text.length ?? 0);
  const kept: Message[] = [];
  for (let i = rows.length - 1; i >= 0 && left > 0 && kept.length < (head ? 99 : 100); i--) {
    const m = rows[i];
    if (!m || m === first) continue;
    const text = m.text.slice(-Math.min(left, 8192)).toWellFormed();
    if (!text.trim()) continue;
    kept.push({ ...m, text });
    left -= text.length;
  }
  kept.reverse();
  if (head?.text.trim()) kept.unshift(head);
  return kept;
}
const maxFiles = 10000;
const maxEntries = 50000;
type RecordValue = Record<string, unknown>;
function object(value: unknown): RecordValue | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as RecordValue;
}
function plainText(content: unknown) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part: unknown) => {
      const item = object(part);
      if (
        item &&
        (item.type === "text" || item.type === "input_text" || item.type === "output_text") &&
        typeof item.text === "string"
      )
        return [item.text];
      return [];
    })
    .join("\n");
}

function* lines(bytes: Buffer) {
  const bom = bytes.length >= 2 ? bytes.readUInt16LE(0) : 0;
  const encoding = bom === 0xfeff ? "utf-16le" : bom === 0xfffe ? "utf-16be" : "utf-8";
  const decoder = new TextDecoder(encoding, { fatal: true });
  const newline =
    encoding === "utf-8"
      ? Buffer.from([10])
      : encoding === "utf-16le"
        ? Buffer.from([10, 0])
        : Buffer.from([0, 10]);
  for (let start = 0, n = 0; start < bytes.length && n < 100000; n++) {
    let end = bytes.indexOf(newline, start);
    while (newline.length === 2 && end >= 0 && end % 2) end = bytes.indexOf(newline, end + 1);
    if (end === -1) end = bytes.length;
    const line = bytes.subarray(start, end);
    start = end + newline.length;
    if (!line.length || line.length > maxLine) continue;
    try {
      const row = object(JSON.parse(decoder.decode(line)));
      if (row) yield row;
    } catch {
      // Skip just the damaged record, including malformed UTF-8.
    }
  }
}

function parse(agentId: Source, file: string, bytes: Buffer, mtime: number, windows: boolean) {
  let projectDir = "";
  let session = "";

  const messages: Message[] = [];
  const fallback: Message[] = [];
  for (const row of lines(bytes)) {
    const payload = object(row.payload);
    const meta =
      agentId === "claude" || (agentId === "pi" && row.type === "session")
        ? row
        : row.type === "session_meta"
          ? payload
          : undefined;
    if (meta) {
      const id = agentId === "claude" ? meta.sessionId : meta.id;
      if (typeof id === "string" && id.length < 512) session ||= id;
      const cwd = meta.cwd;
      if (
        !projectDir &&
        typeof cwd === "string" &&
        cwd.length <= 4096 &&
        !/[\r\n\0]/.test(cwd) &&
        (windows ? /^[A-Za-z]:[\\/]/.test(cwd) : cwd.startsWith("/"))
      ) {
        projectDir = windows ? win32.normalize(cwd) : normalize(cwd);
      }
    }
    let role: unknown;
    let content: unknown;
    let target = messages;
    if (agentId === "pi") {
      if (row.type !== "message") continue;
      role = object(row.message)?.role;
      content = object(row.message)?.content;
    } else if (agentId === "claude") {
      if (row.isSidechain || row.isMeta || (row.type !== "user" && row.type !== "assistant"))
        continue;
      role = row.type;
      content = object(row.message)?.content;
    } else if (row.type === "response_item" && payload?.type === "message") {
      role = payload.role;
      content = payload.content;
    } else if (
      row.type === "event_msg" &&
      (payload?.type === "user_message" || payload?.type === "agent_message")
    ) {
      target = fallback;
      role = payload.type === "user_message" ? "user" : "assistant";
      content = payload.message;
    }
    if (role !== "user" && role !== "assistant") continue;
    const text = plainText(content);
    if (!text.trim()) continue;

    const stamp = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : Number.NaN;
    const at = Number.isFinite(stamp) && stamp >= 0 ? stamp : mtime;
    target.push({ role, text, at });
  }
  const records = clip(messages.length ? messages : fallback);
  if (!records.length || !projectDir) return;
  const sourceId = digest(JSON.stringify([agentId, session || basename(file)]));
  const conversation: ImportedConversation = { sourceId, agentId, projectDir, messages: records };
  const lastAt = records.reduce((time, r) => Math.max(time, r.at), 0);
  return { conversation, lastAt, hash: digest(bytes) };
}

interface FileRef {
  file: string;
  hash: string;
  agentId: Source;
}
type Group = { item: ImportItem; files: FileRef[] };

async function readSession(agentId: Source, file: string, windows: boolean) {
  // Repeat these checks on import. A file or a directory could have been
  // replaced by a link since the user saw the selection.
  try {
    if ((await realpath(file)) !== file || !(await lstat(file)).isFile()) return;
    const handle = await open(
      file,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxFile || !stat.size) return;
      const data = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < stat.size) {
        const { bytesRead } = await handle.read(data, offset, stat.size - offset, offset);
        if (!bytesRead) return;
        offset += bytesRead;
      }
      return parse(agentId, file, data, Math.max(0, Math.floor(stat.mtimeMs)), windows);
    } finally {
      await handle.close();
    }
  } catch {
    return;
  }
}

async function* sessionFiles(
  dir: string,
  depth: number,
  budget: { entries: number },
  stop: AbortSignal,
): AsyncGenerator<string> {
  try {
    if ((await realpath(dir)) !== dir) return;
    for await (const entry of await opendir(dir)) {
      if (stop.aborted || --budget.entries < 0) return;
      const file = join(dir, entry.name);
      if (depth && entry.isDirectory() && entry.name !== "subagents")
        yield* sessionFiles(file, depth - 1, budget, stop);
      else if (entry.isFile() && entry.name.endsWith(".jsonl")) yield file;
    }
  } catch {
    // A missing or unreadable directory does not make the other vendor unavailable.
  }
}

export function createHistory(
  system: SystemInfo,
  save: ImportConversation | undefined,
  stop: AbortSignal,
) {
  let groups = new Map<string, Group>();
  let running = false;
  const windows = system.platform === "win32";
  const assertOpen = () => {
    if (stop.aborted) throw new ServiceError("closed");
    if (running) throw new ServiceError("import_busy");
  };
  return {
    async scan() {
      assertOpen();
      running = true;
      try {
        const home = await realpath(system.homeDir);
        const found = new Map<string, Group>();
        for (const agentId of ["codex", "claude", "pi"] as const) {
          const dir =
            agentId === "codex"
              ? join(home, ".codex", "sessions")
              : agentId === "pi"
                ? join(home, ".pi", "agent", "sessions")
                : join(home, ".claude", "projects");
          const budget = { entries: maxEntries };
          let count = 0;
          for await (const file of sessionFiles(dir, agentId === "codex" ? 3 : 1, budget, stop)) {
            if (++count > maxFiles) break;
            const result = await readSession(agentId, file, windows);
            if (!result) continue;
            const {
              conversation: { projectDir },
              lastAt,
              hash,
            } = result;
            if (
              excludedFolder(projectDir, home, windows) ||
              excludedFolder(projectDir, system.homeDir, windows)
            )
              continue;
            const key = agentId + (windows ? projectDir.toLowerCase() : projectDir);
            const group: Group = found.get(key) ?? {
              item: {
                importId: randomUUID(),
                agentId,
                projectDir,
                conversations: 0,
                lastAt: 0,
                suggested: false,
              },
              files: [],
            };
            group.files.push({ file, hash, agentId });
            group.item.conversations++;
            group.item.lastAt = Math.max(group.item.lastAt, lastAt);
            group.item.suggested = group.item.lastAt >= Date.now() - 90 * 86400000;
            found.set(key, group);
          }
        }
        groups = new Map([...found.values()].map((group) => [group.item.importId, group]));
        return {
          items: [...found.values()]
            .map((g) => ({ ...g.item }))
            .sort((a, b) => b.lastAt - a.lastAt),
        };
      } catch {
        throw new ServiceError("scan_failed");
      } finally {
        running = false;
      }
    },
    async run(ids: string[]) {
      assertOpen();
      if (!save) throw new ServiceError("import_unavailable");
      const selected = [...new Set(ids)].flatMap((id) => {
        const group = groups.get(id);
        if (!group) throw new ServiceError("scan_expired");
        return group.files;
      });
      running = true;
      try {
        let imported = 0;
        for (const ref of selected) {
          if (stop.aborted) throw new ServiceError("closed");
          const result = await readSession(ref.agentId, ref.file, windows);
          if (!result || result.hash !== ref.hash) continue;
          if ((await save(result.conversation)) === "imported") imported++;
        }
        return { imported, skipped: selected.length - imported };
      } catch {
        throw new ServiceError("import_failed");
      } finally {
        running = false;
      }
    },
  };
}

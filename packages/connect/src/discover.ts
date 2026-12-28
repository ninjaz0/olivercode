import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { type ConnectCandidate, ConnectDraft, credential } from "@olivercode/contracts";
import { z } from "zod";
import { readRegular, utf8 } from "../../tools/src/bundle.ts";
import { address, privateOption, sensitiveArgument } from "./config.ts";

// A fixed relative path under an approved root, with no symlink or hard link hops.
export async function beneath(root: string, ...parts: string[]) {
  let path = await realpath(root);
  for (const part of parts) {
    if (!part || part === ".." || /[/\\:]/.test(part)) throw new Error();
    path = join(path, part);
    if ((await lstat(path)).isSymbolicLink() || (await realpath(path)) !== path) throw new Error();
  }
  return path;
}
export async function plain(root: string, max: number, ...parts: string[]) {
  return utf8(await readRegular(await beneath(root, ...parts), max));
}

const record = z.record(z.string(), z.unknown());
function object(input: unknown) {
  return record.safeParse(input).data ?? {};
}
// Read only conventional server sections. Never interpret expressions, includes or commands.
function sections(text: string) {
  const servers = new Map<string, Record<string, unknown>>();
  let active: Record<string, unknown> | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (line.trimStart().startsWith("[")) {
      const match = line.match(
        /^\s*\[mcp_servers\.(?:"([\w.-]+)"|([\w-]+))(?:\.(env|http_headers))?\]\s*(?:#.*)?$/,
      );
      const key = match?.[1] ?? match?.[2];
      active = undefined;
      if (!key) continue;
      active = servers.get(key) ?? {};
      servers.set(key, active);
      if (match?.[3]) active = active[match[3]] = {};
    } else if (active) {
      const pair = line.match(/^\s*([\w-]+)\s*=\s*(.*)$/);
      if (pair?.[1] && pair[1] !== "__proto__") {
        try {
          active[pair[1]] = JSON.parse(pair[2] ?? "");
        } catch {
          active[pair[1]] = null;
        }
      }
    }
  }
  return Object.fromEntries(servers);
}

const locations = [
  ["Claude Code", ".claude.json"],
  ["Codex", ".codex", "config.toml"],
  ["Cursor", ".cursor", "mcp.json"],
  ["Gemini CLI", ".gemini", "settings.json"],
  ["Claude Desktop", "Library", "Application Support", "Claude", "claude_desktop_config.json"],
  ["Claude Desktop", "AppData", "Roaming", "Claude", "claude_desktop_config.json"],
  ["VS Code", ".config", "Code", "User", "mcp.json"],
  ["VS Code", "AppData", "Roaming", "Code", "User", "mcp.json"],
] as const;

const launcher = /^(npx|node|uvx|uv|python3?|bunx|bun|deno|pnpm|docker)(\.exe|\.cmd)?$/i;
function privateText(text: string) {
  return (
    credential.test(text) ||
    text.match(/[a-z0-9]{24,}/gi)?.some((part) => /[a-z]/i.test(part) && /\d/.test(part))
  );
}
function candidate(
  name: string,
  item: Record<string, unknown>,
  source: string,
): ConnectCandidate | undefined {
  if (!/^[\p{L}\p{N}._ -]{1,64}$/u.test(name) || privateText(name)) return;
  const raw = item.url ?? item.httpUrl;
  const remote = typeof raw === "string";
  const entries = object(remote ? (item.headers ?? item.http_headers) : item.env);
  const fields = Object.keys(entries)
    .filter((k) => /^[a-z_][a-z0-9_-]{0,127}$/i.test(k) && !privateText(k))
    .map((name) => ({ name }));
  if (fields.length > 24) return;
  const privateNames: string[] = [];
  function missing(base: string) {
    if (fields.length >= 24) throw new Error();
    let name = base;
    for (let n = 2; fields.some((f) => f.name.toUpperCase() === name); n++) name = `${base}_${n}`;
    fields.push({ name });
    privateNames.push(name);
    return name;
  }
  const known = Object.values(entries).filter(
    (x): x is string => typeof x === "string" && x.length >= 8,
  );
  function secret(value: string) {
    return privateText(value) || sensitiveArgument(value) || known.some((v) => value.includes(v));
  }
  let target: ConnectDraft["target"];
  let incomplete = fields.length > 0;
  if (remote) {
    const parsed = new URL(raw);
    const url = address(parsed.origin);
    if (privateText(url.hostname)) return;
    if (parsed.password) known.push(decodeURIComponent(parsed.password));
    if (parsed.username || parsed.password || parsed.search || parsed.hash) incomplete = true;
    const path = parsed.pathname
      .split("/")
      .map((part) => {
        const value = decodeURIComponent(part);
        if (!secret(value) && !secret(part)) return part;
        const field = missing(`MCP_PATH_${privateNames.length + 1}`);
        return `{${field}}`;
      })
      .join("/");
    target = { kind: "url", url: url.origin + path };
  } else {
    if (typeof item.command !== "string") return;
    const command = item.command.split(/[\\/]/).at(-1) ?? "";
    if (!launcher.test(command)) return;
    const args: string[] = [];
    const input = z
      .array(z.string())
      .max(64)
      .parse(item.args ?? []);
    for (let i = 0; i < input.length; i++) {
      const arg = input[i] ?? "";
      const pair = /^[-/]/.test(arg) && privateOption.test(arg);
      if (pair || secret(arg)) {
        if (pair && i + 1 < input.length) i++;
        // Never put a replacement value in argv. The user must confirm the variable
        // name accepted by this program, or change the command in the editor.
        if (/^(?:--header|-H|-e|--env)$/.test(args.at(-1) ?? "")) args.pop();
        const flag = arg.match(/^(?:--?|\/)?([a-z][a-z0-9_-]{0,64})(?=[=: ]|$)/i)?.[1];
        missing(
          flag && privateOption.test(flag) && !privateText(flag)
            ? flag.replaceAll("-", "_").toUpperCase()
            : "PRIVATE_VALUE",
        );
      } else args.push(arg);
    }
    target = { kind: "local", command, args };
  }
  const draft = ConnectDraft.parse({
    name,
    fields,
    note: "",
    start: "onDemand",
    remind: true,
    target,
  });
  return { source, draft, incomplete: incomplete || !!privateNames.length, privateNames };
}

export async function discover(home: string) {
  const result: ConnectCandidate[] = [];
  for (const [source, ...parts] of locations) {
    try {
      const text = await plain(home, 512 * 1024, ...parts);
      const data = parts.at(-1)?.endsWith(".toml")
        ? { servers: sections(text) }
        : object(JSON.parse(text));
      const servers = object(data.servers ?? data.mcpServers);
      for (const [name, entry] of Object.entries(servers).slice(0, 100)) {
        try {
          const found = candidate(name, object(entry), source);
          if (found) result.push(found);
        } catch {
          // Skip malformed candidates individually.
        }
      }
    } catch {
      // Missing or unreadable sources do not hide the others.
    }
  }
  return result;
}

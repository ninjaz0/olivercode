import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { type ConnectDraft, credential, ServiceError } from "@olivercode/contracts";
import { launchPlan } from "../../agents/src/process.ts";
import { validateVariables } from "../../setup/src/policy.ts";
import { findProgram, type SystemInfo, searchPath } from "../../setup/src/programs.ts";

export interface Machine {
  system: SystemInfo;
  dir: string;
  variables: NodeJS.ProcessEnv;
}

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function fail(code = "connect_failed"): never {
  throw new ServiceError(code);
}
export const loopback = (url: URL) => ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
// Tools on this computer or at a numbered address in the user's own network rarely
// have a certificate. Everything reached by name still needs one.
export const plainHttp = (url: URL) =>
  loopback(url) || /^(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.[\d.]+$/.test(url.hostname);
export function address(raw: string) {
  const url = URL.parse(raw);
  if (
    !url ||
    (url.hostname === "127.0.0.1" && !/^https?:\/\/127\.0\.0\.1(?:[:/]|$)/i.test(raw)) ||
    url.username ||
    url.password ||
    /[?#\\\s]/.test(raw) ||
    !(url.protocol === "https:" || (url.protocol === "http:" && plainHttp(url)))
  )
    fail("connect_address");
  return url;
}

export const privateOption =
  /^(?:--?|\/)?(?:[\w.-]+[-_.])?(?:access[-_]?token|refresh[-_]?token|api[-_]?key|token|secret|password|passwd|authorization|bearer|key)$/i;
export function sensitiveArgument(value: string) {
  if (credential.test(value)) return true;
  const parts = value.match(/^([^\s=:]+)(?:\s*[:=]\s*|\s+)(.+)$/);
  if (parts?.[1] && privateOption.test(parts[1])) return true;
  for (const piece of value.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi)) {
    const url = URL.parse(piece[0]);
    if (
      url &&
      (url.username ||
        url.password ||
        [...url.searchParams.keys()].some((k) => privateOption.test(k)))
    )
      return true;
  }
  return false;
}
const slot = /^\{(MCP_PATH_\d+(?:_\d+)?)\}$/;
export function pathFields(raw: string) {
  return raw.split("/").flatMap((part) => slot.exec(part)?.[1] ?? []);
}
export function fillPath(raw: string, fields: Record<string, string>, hide: Set<string>) {
  const target = raw
    .split("/")
    .map((part) => {
      const key = slot.exec(part)?.[1];
      if (!key) return part;
      const value = fields[key];
      if (!value || value === "." || value === "..") fail("connect_field");
      delete fields[key];
      const encoded = encodeURIComponent(value);
      hide.add(value);
      hide.add(encoded);
      return encoded;
    })
    .join("/");
  if (address(target).origin !== address(raw).origin) fail("connect_address");
  return target;
}
const blockedHeader =
  /^(?:(?:host|cookie|cookie2|origin|referer|connection|transfer-encoding|te|trailer|upgrade|user-agent|keep-alive|expect|via)$|content-|accept|mcp-|proxy-|sec-)/i;
export function checkDraft(draft: ConnectDraft) {
  const { target, fields } = draft;
  if (
    !draft.name.trim() ||
    /^olivercode(?:$|[-_.])/i.test(draft.name) ||
    /(?:[\\/:@?#]|\b(?:bearer\s|sk-[a-z0-9]{6}|gh[pousr]_|github_pat_))/i.test(draft.name)
  )
    fail("invalid_name");
  const keys = new Set<string>();
  for (const { name, variable } of fields) {
    const lower = name.toLowerCase();
    if (keys.has(lower) || /^(?:__proto__|constructor|prototype)$/.test(lower))
      fail("connect_field");
    keys.add(lower);
    if (variable) {
      validateVariables({ [variable]: "" });
      if (
        /^(?:oc_|op_|claude_|codex_|anthropic_|openai_|gh_|github_|azure_|aws_|google_)/i.test(
          variable,
        )
      )
        fail("connect_field");
    }
    if (target.kind === "local") {
      validateVariables({ [name]: "" });
      if (/^(?:oc_|op_|node|uv_|systemdrive|NoDefaultCurrentDirectoryInExePath)/i.test(name))
        fail("connect_field");
    } else if (blockedHeader.test(name) || (lower === "authorization" && target.oauth))
      fail("connect_field");
  }
  if (target.kind === "url") {
    address(target.url);
    const path = pathFields(target.url);
    if (path.length && target.oauth) fail("connect_field");
    if (
      path.length !== new Set(path).size ||
      path.some((name) => !fields.some((f) => f.name === name)) ||
      fields.some((f) => /^MCP_PATH_/i.test(f.name) && !path.includes(f.name))
    )
      fail("connect_field");
    const login = target.oauth;
    if (login) {
      const issuer = address(login.issuer);
      if (
        address(login.authorize).origin !== issuer.origin ||
        address(login.token).origin !== issuer.origin ||
        address(login.token).href === address(login.authorize).href
      )
        fail("connect_address");
    }
  } else {
    if (
      (!isAbsolute(target.command) && !/^[\w.-]+$/.test(target.command)) ||
      /^(?:\\\\|\/\/)|["%]/.test(target.command)
    )
      fail("connect_program");
    if (
      target.args.some(
        (arg, index) =>
          sensitiveArgument(arg) ||
          (index > 0 &&
            /^[-/]/.test(target.args[index - 1] ?? "") &&
            privateOption.test(target.args[index - 1] ?? "")),
      )
    )
      fail("connect_secret_argument");
  }
}

export function checkBatch(file: string, args: string[], platform: NodeJS.Platform) {
  if (
    platform === "win32" &&
    /\.(cmd|bat)$/i.test(file) &&
    [file, ...args].some((s) => /["!%&|<>()^\r\n]/.test(s))
  )
    fail("connect_program");
  launchPlan(file, args, platform);
}

export async function resolveProgram(machine: Machine, draft: ConnectDraft) {
  checkDraft(draft);
  const { target } = draft;
  if (target.kind !== "local") return;
  const { system, dir } = machine;
  const search = await searchPath(system, dir);
  const file = await findProgram(target.command, system, search);
  if (!file) fail("connect_program");
  checkBatch(file, target.args, system.platform);
  const info = await stat(file, { bigint: true });
  const stamp = digest(
    [file, info.dev, info.ino, info.mtimeNs, info.size, search.path].map(String),
  );
  return { file, stamp, path: search.path };
}

export function valuesFor(
  machine: Machine,
  draft: ConnectDraft,
  supplied: { name: string; value: string }[],
) {
  const secrets = new Map(supplied.map(({ name, value }) => [name, value]));
  if (secrets.size !== supplied.length) fail("connect_field");
  const result: Record<string, string> = {};
  for (const { name, variable } of draft.fields) {
    const value = variable ? machine.variables[variable] : secrets.get(name);
    if (!value || value.length > 4096 || /[\r\n\0]/.test(value)) fail("connect_missing");
    if (!variable) secrets.delete(name);
    result[name] = value;
  }
  if (secrets.size) fail("connect_field");
  return result;
}

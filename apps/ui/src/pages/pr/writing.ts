import {
  type AppClient,
  credential,
  type GitPreferences,
  type NativeEnginePort,
} from "@olivercode/contracts";
import { t } from "./text.ts";
export type Item = { path: string; kind?: string; additions?: number; deletions?: number };
export const safe = (s: string) =>
  !credential.test(s) &&
  !/(?:\b(?:password|secret|token|api[_-]?key|cookie|authorization)\s*[:=]\s*\S|https?:\/\/[^/\s]+@|[\p{Bidi_Control}])/iu.test(
    s,
  );
const relative = (s: string) => !!s && !/(?:^[\\/~]|:|\\|(?:^|\/)\.\.?(?:\/|$)|[\p{Cc}])/u.test(s);
export async function pullFiles(
  git: AppClient["git"],
  workDir: string,
  head: string,
  base: string,
  prefs: GitPreferences = {},
) {
  if (!base) return { items: [], reason: t.noBranch };
  const { branches } = await git.branches({ workDir, query: base, limit: 100 });
  const target =
    branches.find((x) => x.remote && x.name === `origin/${base}`) ??
    branches.find((x) => !x.remote && x.name === base);
  if (!target) return { items: [], reason: t.noBranch };
  const view = await git.changes({
    workDir,
    source: { kind: "main", base: target.ref, includeWorking: false },
  });
  if (view.right !== head) return { items: [], reason: t.changed };
  const context =
    prefs.useTemplate !== false || prefs.style === "project"
      ? await git
          .writingContext({ workDir, base: target.ref, history: prefs.style === "project" })
          .catch(() => undefined)
      : undefined;
  return {
    context,
    items: view.changes,
    reason: view.truncated ? t.partial : view.changes.length ? "" : t.noFiles,
  };
}
export async function generate(
  engine: NativeEnginePort,
  projectDir: string,
  purpose: "commit" | "pull_request",
  items: Item[],
  prefs: GitPreferences = {},
  context?: { titles: string[]; template?: string },
) {
  const lines = items
    .filter((i) => relative(i.path) && safe(i.path) && safe(i.kind ?? ""))
    .map((i) => ({ path: i.path, kind: i.kind, added: i.additions, removed: i.deletions }));
  const limit = purpose === "commit" ? 400 : 2000;
  const fallback = {
    text: lines.length
      ? lines
          .map((x) => x.path + (x.added != null ? `  +${x.added} −${x.removed ?? 0}` : ""))
          .join("\n")
          .slice(0, limit)
      : "",
    local: true,
  };
  if (!projectDir || !items.length || items.length > 1000 || lines.length !== items.length)
    return fallback;
  const paths = lines.map((x) => x.path);
  if (
    paths.some((p) =>
      /(^|\/)(?:\.env\b|\.ssh\b|\.npmrc|credentials(?:\.json)?$|.*\.(?:pem|key|p12|pfx)$)/i.test(p),
    )
  )
    return fallback;
  const requestId = crypto.randomUUID();
  const style =
    prefs.style === "conventional"
      ? "采用 Conventional Commits 格式，标题简短"
      : prefs.style === "project"
        ? "参考近期提交的文风"
        : "用简明中文概括改动";
  const material = {
    style,
    requirements: prefs.writing,
    examples: prefs.style === "project" ? context?.titles.slice(0, 5) : undefined,
    template:
      purpose === "pull_request" && prefs.useTemplate !== false
        ? context?.template?.slice(0, 1800)
        : undefined,
  };
  if (credential.test(JSON.stringify(material))) return fallback;
  const input = Array.from(
    `${t.external}\n${JSON.stringify(material).slice(0, purpose === "commit" ? 2400 : 4000)}\n${JSON.stringify(lines)}`,
  )
    .slice(0, purpose === "commit" ? 4000 : 6000)
    .join("");
  const request = { type: "generate_text", requestId, projectDir, purpose, input, paths } as const;
  try {
    const reply = await engine.request(request);
    if (
      reply.type === "generate_text" &&
      reply.requestId === requestId &&
      reply.source === "model" &&
      reply.text.trim() &&
      safe(reply.text)
    )
      return { text: reply.text.slice(0, limit), local: false };
    if (reply.type === "generate_text" && reply.requestId === requestId && reply.reason)
      return { ...fallback, reason: reply.reason };
  } catch {
    /* A disabled model, quota or missing capability must leave the form editable. */
  }
  return fallback;
}

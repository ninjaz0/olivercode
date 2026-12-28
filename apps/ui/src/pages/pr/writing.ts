import type { AppClient, NativeEnginePort } from "@olivercode/contracts";
import { t } from "./text.ts";
export type Item = { path: string; kind?: string; additions?: number; deletions?: number };
export const safe = (s: string) =>
  !/(?:github_pat_|gh[pousr]_|(?:^|\b)sk-|AKIA|-----BEGIN .*PRIVATE KEY|(?:authorization|bearer|basic|password|secret|token|api[_-]?key|cookie)\s*[:= ]\s*\S|https?:\/\/[^/\s]+@|[\p{Bidi_Control}])/iu.test(
    s,
  );
const relative = (s: string) => !!s && !/(?:^[\\/~]|:|\\|(?:^|\/)\.\.?(?:\/|$)|[\p{Cc}])/u.test(s);
export async function pullFiles(
  git: AppClient["git"],
  workDir: string,
  head: string,
  base: string,
) {
  if (!base) return { items: [], reason: t.noBranch };
  const { branches } = await git.branches({ workDir, query: base, limit: 100 });
  const target =
    branches.find((x) => !x.remote && x.name === base) ??
    branches.find((x) => x.remote && x.name === `origin/${base}`);
  if (!target) return { items: [], reason: t.noBranch };
  const view = await git.changes({
    workDir,
    source: { kind: "main", base: target.ref, includeWorking: false },
  });
  if (view.right !== head) return { items: [], reason: t.changed };
  return {
    items: view.changes,
    reason: view.truncated ? t.partial : view.changes.length ? "" : t.noFiles,
  };
}
export async function generate(
  engine: NativeEnginePort,
  projectDir: string,
  purpose: "commit" | "pull_request",
  items: Item[],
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
      /(^|\/)(?:\.env\b|\.ssh\b|\.npmrc|.*(?:credential|secret|token|password|\.pem$|\.key$))/i.test(
        p,
      ),
    )
  )
    return fallback;
  const requestId = crypto.randomUUID();
  const input = Array.from(`${t.external}\n${JSON.stringify(lines)}`)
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
  } catch {
    /* A disabled model, quota or missing capability must leave the form editable. */
  }
  return fallback;
}

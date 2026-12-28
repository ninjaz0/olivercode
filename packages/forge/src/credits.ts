import type { ForgeAction } from "@olivercode/contracts";

// Match complete name/address pairs only in the final trailer block. GitHub's
// generic noreply address is also used by humans.
const bot =
  /^co-authored-by:\s*(?:Claude(?: Code| [\w .-]+)? <noreply@anthropic\.com>|(?:OpenAI )?Codex <(?:codex|noreply)@openai\.com>|(?:GitHub )?Copilot(?:\[bot\])? <(?:copilot@github\.com|(?:\d+\+)?copilot\[bot\]@users\.noreply\.github\.com)>)\s*$/i;
function trailers(body: string) {
  const rows = body.trimEnd().split(/\r?\n/);
  let index = rows.length;
  while (index && /^[\w-]+:\s+\S/.test(rows[index - 1] ?? "")) index--;
  return { rows, index: index && rows[index - 1]?.trim() ? rows.length : index };
}
export function mergeMessage(a: ForgeAction, body: string, messages: string[] = []) {
  if ((a.kind !== "merge" && a.kind !== "auto") || !a.removeCredits || a.method === "rebase")
    return;
  const { rows, index } = trailers(body);
  const clean = rows
    .filter((line, i) => i < index || !bot.test(line))
    .join("\n")
    .trimEnd();
  const human = new Set<string>();
  if (a.method === "squash")
    for (const text of messages) {
      const t = trailers(text);
      for (const line of t.rows.slice(t.index))
        if (
          /^co-authored-by:\s+.+ <[^<>]+>$/i.test(line) &&
          !bot.test(line) &&
          !clean.split("\n").includes(line)
        )
          human.add(line);
    }
  return [clean, [...human].join("\n")].filter(Boolean).join("\n\n");
}

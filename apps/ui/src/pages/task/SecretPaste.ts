// Match locally and replace spans, not whole messages. Keep offsets in UTF-16
// so both the native selection and CRLF clipboard contents stay intact.
export type SensitiveSpan = { start: number; end: number; name?: string };
const token =
  /\b(?:sk-[\w-]{14,}|gh[pousr]_[\w-]{14,}|github_pat_[\w-]{14,}|glpat-[\w-]{14,}|xox[baprs]-[\w-]{14,}|(?:AKIA|ASIA|AIza)[\w-]{14,}|(?:sk|rk)_(?:test|live)_[\w-]{14,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+)|\bBearer[ \t]+([\w./+=~-]{16,})/gi;
// Punctuation can be part of an unquoted password. Split at &, ; or , only
// when another assignment follows, e.g. in a query string.
const assignment =
  /(?:^|[\s,;{?&"'])([\w.-]*(?:api[_-]?key|token|secret|password|passwd|密钥|密码))["']?[ \t]*[:=][ \t]*("(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|(?!["'])(?:[^\s,;&]|[,;&](?![\w.-]+=))+)/gi;
const keyBlock =
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|$)/gi;
export function sensitiveSpans(value: string) {
  const spans: SensitiveSpan[] = [];
  for (const m of value.matchAll(keyBlock))
    spans.push({ start: m.index, end: m.index + m[0].length });
  for (const m of value.matchAll(assignment)) {
    const raw = m[2];
    if (!raw) continue;
    const quote = raw.startsWith('"') || raw.startsWith("'") ? 1 : 0;
    if (raw.length - 2 * quote < 6) continue;
    const end = m.index + m[0].length;
    spans.push({ start: end - raw.length + quote, end: end - quote, name: m[1] });
  }
  for (const m of value.matchAll(token)) {
    const end = m.index + m[0].length;
    spans.push({ start: end - (m[1] ?? m[0]).length, end });
  }
  for (const m of value.matchAll(/^[ \t]*([\w+/-]{32,256}={0,2})[ \t]*$/gm)) {
    const item = m[1];
    if (!item || !/[A-Za-z]/.test(item) || !/[0-9]/.test(item)) continue;
    const start = m.index + m[0].indexOf(item);
    spans.push({ start, end: start + item.length });
  }
  const unique: SensitiveSpan[] = [];
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    const last = unique.at(-1);
    if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
    else unique.push(span);
  }
  return unique;
}
export function looksLikeSecret(value: string) {
  return sensitiveSpans(value).length > 0;
}

// Keep the visible link label. Never send a code block, target or reference
// definition to the operating system, including an unfinished streaming fence.
export function prose(text: string) {
  let fence = "";
  const lines: string[] = [];
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = raw.replace(/^(?: {0,3}> ?)+/, "");
    const mark = line
      .trimStart()
      .replace(/^(?:[-*+]|\d+\.)\s+/, "")
      .match(/^(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (mark?.[1]?.startsWith(fence) && !mark[2]?.trim()) fence = "";
    } else if (mark?.[1]) fence = mark[1];
    else if (!/^(?:\t| {4}|\s*\[[^\]]+\]:)/.test(line)) lines.push(line);
  }
  return lines
    .join("\n")
    .replace(/!?(\[[^[\]\n]*\])(?:\((?:[^()\n]|\([^()\n]*\))*\)|\[[^[\]\n]*\])/g, "$1")
    .replace(/`+[^`\n]*`+/g, " ")
    .replace(/(?:[a-z][\w+.-]{0,15}:\/\/|www\.)[^\s<>"（）【】，。！？；、]+/gi, " ")
    .replace(
      /\b(?:(?:[a-z0-9-]{1,63}\.){1,16}[a-z]{2,24}|(?:\d{1,3}\.){3}\d{1,3}|localhost(?=[:/]))\b(?:[/:?#][^\s<>"（）【】，。！？；、]*)?/gi,
      " ",
    )
    .replace(/<[^<>\n]*>|[*_~#`[\]|]/g, "")
    .replace(/^[\t ]*(?:[-+]|\d+\.)\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function phrases(text: string) {
  const result: string[] = [];
  let current = "";
  for (const char of text) {
    current += char;
    if (
      current.length >= 100 ||
      /[。！？!?；;]/.test(char) ||
      (/[，,、\s]/.test(char) && current.length >= 30)
    ) {
      result.push(current);
      current = "";
    }
  }
  if (current) result.push(current);
  return result;
}

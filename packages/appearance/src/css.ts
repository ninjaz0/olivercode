// This is a small grammar, not a CSS deny list. Never append user text to a
// stylesheet. A fixed stylesheet consumes these variables on non-interactive leaves.
const areas = { ".say": "reply", ".me": "bubble", ".row": "task", ".chip": "chip" } as const;
export function parseCss(raw: string) {
  const values: Record<string, string> = {};
  function reject(): never {
    throw new Error("invalid_css");
  }
  if (raw.length > 8192) reject();
  const source = raw.trim();
  const rule = /\.(say|me|row|chip)\s*\{([^{}]{1,512})\}\s*/gy;
  let pos = 0;
  while (pos < source.length) {
    const match = rule.exec(source);
    if (!match || match.index !== pos) return reject();
    pos = rule.lastIndex;
    const selector = `.${match[1]}` as keyof typeof areas;
    const area = areas[selector];
    const fields = match[2]?.split(";") ?? [];
    if (!fields.at(-1)?.trim()) fields.pop();
    if (!fields.length) reject();
    for (const field of fields) {
      const parts = field.split(":").map((x) => x.trim());
      const [name, value] = parts;
      if (parts.length !== 2 || !value || !name) return reject();
      const allowed =
        (name === "border-radius" &&
          area !== "reply" &&
          /^(?:[0-9]|1[0-9]|2[0-4])px$/.test(value)) ||
        (name === "line-height" &&
          (area === "reply" || area === "bubble") &&
          /^(?:1\.[5-9]|2(?:\.0)?)$/.test(value)) ||
        (name === "font-weight" &&
          (area === "reply" || area === "bubble") &&
          /^(400|600)$/.test(value)) ||
        (name === "background-color" &&
          (area === "chip" || area === "bubble") &&
          /^#[\da-f]{6}$/i.test(value));
      if (!allowed) reject();
      values[`--user-${area}-${name}`] = value;
    }
  }
  return values;
}

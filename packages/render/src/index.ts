import { RenderInput, ServiceError, Visual } from "@olivercode/contracts";

export { visualColors, visualPage } from "./page.ts";

function invalid(): never {
  throw new ServiceError("invalid_visual");
}

// The HTML dialect is a grammar for data. No DOM, URLs, attributes, CSS or scripting.
function table(source: string) {
  const tokens = source.match(/<[^<>]*>|[^<>]+|[<>]/g) ?? [];
  let i = 0;
  function take(tag: string) {
    while (tokens[i]?.trim() === "") i++;
    if (tokens[i]?.toLowerCase() !== tag) return false;
    i++;
    return true;
  }
  const rows: string[][] = [];
  function row() {
    if (!take("<tr>") || rows.length === 24) invalid();
    const cells: string[] = [];
    while (!take("</tr>")) {
      const end = take("<th>") ? "</th>" : take("<td>") ? "</td>" : invalid();
      let s = tokens[i] ?? "";
      if (s.startsWith("<")) s = "";
      else i++;
      if (!take(end) || cells.length === 8 || s.length > 160) invalid();
      cells.push(s.trim().replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"));
    }
    if (!cells.length || (rows.length && rows[0]?.length !== cells.length)) invalid();
    rows.push(cells);
  }
  if (!take("<table>")) invalid();
  if (take("<thead>")) {
    row();
    if (!take("</thead>")) invalid();
  }
  const body = take("<tbody>");
  while (!take(body ? "</tbody>" : "</table>")) row();
  if (body && !take("</table>")) invalid();
  if (tokens.slice(i).join("").trim()) invalid();
  return rows;
}

export function renderMessage(raw: unknown) {
  const input = RenderInput.safeParse(raw);
  if (!input.success) invalid();
  const spec = input.data;
  const result = Visual.safeParse(
    spec.kind === "bars"
      ? spec
      : {
          kind: "table",
          title: spec.title,
          alt: spec.alt,
          rows: table(spec.html),
        },
  );
  if (!result.success) invalid();
  const visual = result.data;
  const values = visual.kind === "bars" ? visual.items.map((x) => [x.label, x.value]) : visual.rows;
  const text = [visual.title, visual.alt, ...values.map((row) => row.join("\t"))].join("\n");
  return { kind: "message", role: "assistant", text, visual } as const;
}

export const renderDefinition = {
  name: "html_render",
  description:
    "在当前对话中画横向柱状图或表格。必须写标题和文字说明。HTML 仅支持无属性的 table、thead、tbody、tr、th、td。",
  input: RenderInput,
} as const;

// The MCP host binds this callback to the active task/turn. No identity in model input.
export function createRenderTool(
  publish: (message: ReturnType<typeof renderMessage>) => Promise<void>,
) {
  return {
    ...renderDefinition,
    async handler(raw: unknown) {
      await publish(renderMessage(raw));
      return { ok: true } as const;
    },
  } as const;
}

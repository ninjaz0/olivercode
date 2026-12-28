import { RenderInput, ServiceError, Visual } from "@olivercode/contracts";

import { descriptions } from "./drawing.ts";
import { pageTokens } from "./markup.ts";

export { flowRows, linePoints, pageLines, slices, swatch } from "./drawing.ts";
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
    spec.kind === "html"
      ? { kind: "table", title: spec.title, alt: spec.alt, rows: table(spec.html) }
      : spec.kind === "page"
        ? { kind: "page", title: spec.title, alt: spec.alt, tokens: pageTokens(spec.html) }
        : spec,
  );
  if (!result.success) invalid();
  const visual = result.data;
  const text = [visual.title, visual.alt, ...descriptions(visual)].join("\n");
  return { kind: "message", role: "assistant", text, visual } as const;
}

export const renderDefinition = {
  name: "html_render",
  description:
    "在当前对话中画图，提供标题 title 和文字说明 alt。bars 柱状图，line 折线图，pie 饼图，flow 流程图（steps 按顺序，分支可用从 1 开始的 links）。html 为无属性的 table 表格。page 为静态网页片段（上限 32768 字符），支持标题、段落、列表、表格、section、div、details 和 summary 等。只允许 class 为 grid、card、accent 或 muted。请勿使用链接、图片、脚本、样式或其他属性。",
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

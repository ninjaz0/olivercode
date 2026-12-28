import type { ConnectDraft } from "@olivercode/contracts";

// Reviewed sources in docs/connect.md. Choosing a preset only fills in the editor.
// Only services that let this app register itself, or need no sign-in. GitHub and Figma
// accept known clients only, so a preset would end at a login nobody can finish.
function remote(name: string, note: string, url: string) {
  return { name, note, target: { kind: "url" as const, url } };
}
export const catalog: Pick<ConnectDraft, "name" | "note" | "target">[] = [
  remote("Notion", "查找和更新页面", "https://mcp.notion.com/mcp"),
  remote("Linear", "管理工单和项目", "https://mcp.linear.app/mcp"),
  remote("Sentry", "排查应用错误", "https://mcp.sentry.dev/mcp"),
  remote("Context7", "查库和框架的文档", "https://mcp.context7.com/mcp"),
  remote("OpenAI Docs", "查开发文档", "https://developers.openai.com/mcp"),
  {
    name: "Playwright",
    note: "在本机操作浏览器",
    target: { kind: "local", command: "npx", args: ["-y", "@playwright/mcp@latest"] },
  },
];

import {
  type BrowserApi,
  BrowserDisplay,
  type Client,
  type PreviewState,
} from "@olivercode/contracts";
export function browserMock() {
  const tabs = new Map<string, PreviewState>();
  const listeners = new Set<(event: { type: "preview"; state: PreviewState }) => void>();
  const profiles = { current: "task", items: [{ id: crypto.randomUUID(), name: "工作" }] };
  let mockPrompt = new URLSearchParams(globalThis.location?.search).get("prompt");
  const ok = { ok: true } as const;
  const change = (previewId: string, patch: Partial<PreviewState>) => {
    const page = tabs.get(previewId);
    if (!page) throw new Error("preview_missing");
    Object.assign(page, patch);
    for (const listener of listeners) listener({ type: "preview", state: { ...page } });
    return ok;
  };
  return {
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async previewPending({ taskId }) {
      const page = [...tabs.values()].find((t) => t.taskId === taskId && t.testing);
      const kind = mockPrompt === "effect" ? "effect" : "site";
      return {
        page,
        prompt: mockPrompt
          ? {
              id: crypto.randomUUID(),
              taskId,
              turnId: "demo",
              kind,
              origin: kind === "site" ? "http://localhost:5173" : "https://cafe.example",
              purpose:
                kind === "site"
                  ? "在任务临时标签里打开网页，查看内容、截图、检查报错，点击并测试表单。对外发送等操作会单独询问。"
                  : "操作「预约」",
              fields:
                kind === "site"
                  ? []
                  : ["日期 · 2026 年 12 月 30 日", "人数 · 2 人", "电话 · 未填写"],
            }
          : undefined,
      };
    },
    async previewAnswer() {
      mockPrompt = null;
      return ok;
    },
    async previewProfiles() {
      return structuredClone(profiles);
    },
    async previewProfile(input) {
      if (input.action === "create") {
        if (profiles.items.some((p) => p.name === input.name)) throw new Error("profile_duplicate");
        profiles.items.push({ id: crypto.randomUUID(), name: input.name });
      } else if (input.action === "default") profiles.current = input.identity;
      else if (input.action === "remove") {
        profiles.items = profiles.items.filter((p) => p.id !== input.identity);
        if (profiles.current === input.identity) profiles.current = "task";
      }
      return structuredClone(profiles);
    },
    async previewList({ taskId }) {
      return { tabs: [...tabs.values()].filter((p) => p.taskId === taskId) };
    },
    async previewOpen({ previewId, taskId, url, identity = profiles.current, display }) {
      const page: PreviewState = {
        taskId,
        previewId,
        url: mockPrompt === "effect" ? "https://cafe.example/" : url,
        identity,
        title: "山屿咖啡",
        display: BrowserDisplay.parse(display ?? {}),
        loading: false,
        canGoBack: false,
        canGoForward: false,
        phase: "live",
        controller: location.search.includes("webai") && mockPrompt !== "site" ? "ai" : "user",
        testing: location.search.includes("webai") && mockPrompt !== "site",
      };
      tabs.set(previewId, page);
      if (page.testing) change(previewId, {});
      return page;
    },
    async previewGrant({ previewId }) {
      return change(previewId, { controller: "ai", testing: true });
    },
    async previewAct({ previewId, action }) {
      return change(previewId, {
        phase: action === "sleep" ? "sleep" : "live",
        controller: action === "login" ? "login" : action === "continue" ? "ai" : "user",
        testing: action === "take" || action === "continue",
        paused: action === "take",
      });
    },
    async previewDisplay({ previewId, display }) {
      return change(previewId, { display: BrowserDisplay.parse(display) });
    },
    async previewClose({ previewId }) {
      change(previewId, { phase: "closed" });
      tabs.delete(previewId);
      return ok;
    },
    async previewFind({ previewId, text }) {
      return change(previewId, {
        find: { current: 1, total: document.body.textContent.split(text).length - 1 },
      });
    },
  } satisfies Partial<Client<typeof BrowserApi>> & {
    subscribe(fn: (event: { type: "preview"; state: PreviewState }) => void): () => void;
  };
}

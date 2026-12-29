import {
  type AppClient,
  type ProxyState,
  parsePrompt,
  parseProxy,
  proxySites,
} from "@olivercode/contracts";
import { t } from "../pages/task/text.ts";
import { browserMock } from "./browser.ts";
import { captureMock } from "./capture.ts";
import { devicesMock } from "./devices.ts";
import { missing } from "./missing.ts";

// "?realai=0" or "?realai=1" shows the switch of the installed app.
export const shellMock = (openLoginLink?: (url: string) => boolean): AppClient["shell"] => {
  let proxy: ProxyState = { mode: "system", inherited: false };
  let installed = false;
  let links = false,
    consumed = false;
  const web = browserMock();
  const listeners = new Set<Parameters<AppClient["shell"]["subscribe"]>[0]>();
  return missing<AppClient["shell"]>("shell", {
    ...web,
    ...devicesMock((taskId) => {
      for (const listener of listeners) listener({ type: "device", taskId });
    }),
    ...captureMock(),
    subscribe(fn) {
      const off = web.subscribe(fn);
      listeners.add(fn);
      return () => {
        off();
        listeners.delete(fn);
      };
    },
    getProxy: async () => proxy,
    setProxy: async ({ mode, address }) => {
      const url = address && parseProxy(address);
      proxy = { mode, inherited: false, address: url ? `${url.protocol}//${url.host}` : undefined };
      return proxy;
    },
    testProxy: async ({ sites, mode }) =>
      ["GitHub", ...sites.map((id) => proxySites[id])].map((site, i) => ({
        site,
        ms: (i + 1) * 73,
        route: mode === "direct" ? "直连" : "模拟代理",
        result: "ok" as const,
      })),
    prompt: async ({ ack }) => {
      if (ack === "sample") consumed = true;
      const url =
        typeof location === "undefined" ? null : new URLSearchParams(location.search).get("prompt");
      const prompt = url && !consumed ? parsePrompt(url) : undefined;
      return { item: prompt ? { id: "sample", prompt } : null };
    },
    terminalCommand: async () => {
      const mac = new URLSearchParams(location.search).get("os") === "mac";
      return {
        state: installed ? "installed" : "ready",
        path: mac
          ? "/Users/demo/.local/bin/olivercode"
          : "C:\\Users\\demo\\AppData\\Roaming\\OliverCode\\bin\\olivercode.cmd",
        profile: mac ? ".zshrc" : "PATH",
      };
    },
    setTerminalCommand: async ({ enabled }) => {
      installed = enabled;
      return { ok: true };
    },
    setPromptLinks: async ({ enabled }) => {
      links = enabled;
      return { ok: true };
    },
    pathForFile: undefined,
    appearanceReady: async () => ({ ok: true }),
    async exportPreferences(data) {
      const anchor = document.createElement("a");
      anchor.download = "bindings" in data ? "OliverCode-keys.json" : "OliverCode-theme.json";
      anchor.href = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
      );
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
      return { saved: true };
    },
    pickFiles: async ({ multiple }) =>
      multiple ? { paths: ["D:\\周报\\参考资料.docx"], sizes: [1024] } : { paths: [] },
    pasteText: async () => ({ path: `pasted-${crypto.randomUUID()}.txt` }),
    exportPlan: async ({ markdown }) => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
      a.download = t.planName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      return { path: t.planName };
    },
    pickFolder: async () => ({
      path: new URLSearchParams(location.search).get("os") === "mac" ? "/项目" : "D:\\项目",
    }),
    openUrl: async ({ url }) => {
      if (!openLoginLink?.(url)) throw new Error("mock_missing: shell.openUrl");
      return { ok: true };
    },
    info: async () => {
      const query = new URLSearchParams(location.search);
      const realAI = query.get("realai");
      return {
        version: "0.1.0",
        platform:
          query.get("os") === "linux" ? "linux" : query.get("os") === "mac" ? "darwin" : "win32",
        ...(query.get("os") !== "mac" && { promptLinks: links }),
        titleBar: { left: 0, right: 138, height: 48 },
        homeDir: "C:\\Users\\you",
        ...(realAI !== null && { realAI: realAI === "1" }),
      };
    },
    async setRealAI({ enabled }) {
      const url = new URL(location.href);
      url.searchParams.set("realai", enabled ? "1" : "0");
      location.replace(url);
      return { ok: true };
    },
  });
};

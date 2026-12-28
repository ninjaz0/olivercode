import type { AppClient } from "@olivercode/contracts";
import { missing } from "./missing.ts";

// "?realai=0" or "?realai=1" shows the switch of the installed app.
export const shellMock = (openLoginLink?: (url: string) => boolean): AppClient["shell"] =>
  missing<AppClient["shell"]>("shell", {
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
        platform: query.get("os") === "mac" ? "darwin" : "win32",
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

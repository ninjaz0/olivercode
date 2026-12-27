import {
  type Client,
  fillPrompts,
  ServiceError,
  type Tool,
  type ToolFile,
  ToolManifest,
  type ToolsApi,
} from "@olivercode/contracts";
import t1 from "../../../../tools/t1/工具.json" with { type: "json" };
import t2 from "../../../../tools/t2/工具.json" with { type: "json" };
import t3 from "../../../../tools/t3/工具.json" with { type: "json" };
import t4 from "../../../../tools/t4/工具.json" with { type: "json" };
import t5 from "../../../../tools/t5/工具.json" with { type: "json" };
import t6 from "../../../../tools/t6/工具.json" with { type: "json" };
import t7 from "../../../../tools/t7/工具.json" with { type: "json" };
import t8 from "../../../../tools/t8/工具.json" with { type: "json" };
import t9 from "../../../../tools/t9/工具.json" with { type: "json" };
import t10 from "../../../../tools/t10/工具.json" with { type: "json" };
import t11 from "../../../../tools/t11/工具.json" with { type: "json" };
import { go } from "../app/route.ts";
import { demoPickers } from "../pages/tools/actions.ts";
import { demoText } from "../pages/tools/text.ts";

const manifests = [t1, t2, t3, t4, t5, t6, t7, t8, t9, t10, t11];
const contents: Record<string, string> = import.meta.env
  ? import.meta.glob<string>("../../../../tools/**/*.{html,md,css}", {
      eager: true,
      query: "?raw",
      import: "default",
    })
  : {};
const uses = [18, 9, 6, 3, 4, 7, 11, 2, 14, 1, 8];
function file(path: string, size = 1024): ToolFile {
  return { path, size, runnable: /\.(?:py|js|cmd|exe|html)$/i.test(path) };
}
function samples() {
  const result: Tool[] = [];
  for (const [index, raw] of manifests.entries()) {
    const n = index + 1;
    const id = `t${n}`;
    const files = (demoText.bundled[n] ?? []).map(([path, size]) => file(path, size));
    result.push({
      toolId: `builtin:${id}`,
      source: "builtin",
      manifest: ToolManifest.parse(raw),
      files,
      pinned: [1, 2, 5, 7].includes(n),
      uses: uses[n - 1] ?? 0,
      updatedAt: 0,
    });
  }
  result.push({
    toolId: "user:daily",
    source: "mine",
    manifest: ToolManifest.parse(demoText.order),
    files: [file(demoText.report)],
    pinned: true,
    uses: 23,
    updatedAt: 0,
  });
  return result;
}
type Event = { type: "tool"; tool: Tool } | { type: "removed"; toolId: string };
export function toolsMock(): Client<typeof ToolsApi> {
  const tools = samples();
  const listeners = new Set<(event: Event) => void>();
  const deleted = new Map<string, Tool>();
  const pending = new Map<string, Tool>();
  const id = () => crypto.randomUUID();
  const emit = (event: Event) => {
    for (const listener of listeners) listener(structuredClone(event));
  };
  function get(toolId: string) {
    const found = tools.find((tool) => tool.toolId === toolId);
    if (!found) throw new ServiceError("not_found");
    return found;
  }
  function publish(tool: Tool) {
    const i = tools.findIndex((t) => t.toolId === tool.toolId);
    if (i < 0) tools.unshift(tool);
    else tools[i] = tool;
    emit({ type: "tool", tool });
    return structuredClone(tool);
  }
  const api: Client<typeof ToolsApi> = {
    list: async () => ({ tools: structuredClone(tools) }),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    save: async ({ toolId, manifest, addFiles = [], removeFiles = [] }) => {
      const old = toolId ? get(toolId) : undefined;
      const replace = old?.source !== "builtin" ? old : undefined;
      const files = (old?.files ?? [])
        .filter((f) => !removeFiles.includes(f.path))
        .concat(addFiles.map((f) => file(f.path)));
      return publish({
        toolId: replace?.toolId ?? id(),
        manifest: ToolManifest.parse(manifest),
        source: replace?.source ?? "mine",
        files,
        pinned: replace?.pinned ?? true,
        uses: replace?.uses ?? 0,
        updatedAt: Date.now(),
      });
    },
    pin: async ({ toolId, pinned }) => publish({ ...get(toolId), pinned }),
    copy: async ({ toolId }) => {
      const old = structuredClone(get(toolId));
      old.manifest.name = old.manifest.name.slice(0, 36) + demoText.copy;
      return publish({
        ...old,
        toolId: id(),
        source: "mine",
        pinned: true,
        uses: 0,
        updatedAt: Date.now(),
      });
    },
    remove: async ({ toolId }) => {
      const tool = get(toolId);
      if (tool.source === "builtin") throw new ServiceError("readonly");
      const undoId = id();
      deleted.set(undoId, tool);
      tools.splice(tools.indexOf(tool), 1);
      emit({ type: "removed", toolId });
      return { undoId };
    },
    restore: async ({ undoId }) => {
      const tool = deleted.get(undoId);
      if (!tool) throw new ServiceError("not_found");
      deleted.delete(undoId);
      return publish(tool);
    },
    readFile: async ({ toolId, path }) => {
      const f = get(toolId).files.find((f) => f.path === path);
      if (!f) throw new ServiceError("not_found");
      const text =
        path === demoText.report
          ? demoText.reportText
          : Object.entries(contents).find(([key]) => key.endsWith(`/${path}`))?.[1];
      return { text, size: f.size, truncated: false };
    },
    inspect: async () => {
      const importId = id();
      const manifest = ToolManifest.parse(demoText.sample);
      const files = demoText.sampleFiles.map((path) => file(path));
      pending.set(importId, {
        toolId: id(),
        source: "imported",
        manifest,
        files,
        pinned: false,
        uses: 0,
        updatedAt: Date.now(),
      });
      return {
        manifest,
        files,
        commands: [...manifest.commands, ...files.filter((f) => f.runnable).map((f) => f.path)],
        importId,
      };
    },
    import: async ({ importId }) => {
      const tool = pending.get(importId);
      if (!tool) throw new ServiceError("import_expired");
      pending.delete(importId);
      return publish(tool);
    },
    cancelImport: async ({ importId }) => {
      pending.delete(importId);
      return { ok: true };
    },
    export: async ({ toolId }) => {
      get(toolId);
      return { ok: true };
    },
    prepare: async ({ toolId, values }) => {
      const tool = get(toolId);
      const result = fillPrompts(tool.manifest, values);
      if (result.missing.length || !result.text) return result;
      publish({ ...tool, uses: tool.uses + 1 });
      return { ...result, seedId: tool.files.length ? id() : undefined };
    },
  };
  demoPickers.set(api, {
    pickFolder: async () => ({ path: demoText.folder }),
    pickFiles: async () => ({ paths: [demoText.file] }),
    pickSave: async ({ name }) => ({ path: name }),
  });
  if (
    typeof location !== "undefined" &&
    /^(tools|toolp|tooled|toolnew|timp|timp2)$/.test(
      new URLSearchParams(location.search).get("scene") ?? "",
    )
  )
    go({ page: "tools" });
  return api;
}

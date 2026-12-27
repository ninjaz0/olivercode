import { randomUUID } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  fillPrompts,
  type Handlers,
  type Service,
  ServiceError,
  type Tool,
  type ToolManifest,
  type ToolsApi,
  toolFolderName,
} from "@olivercode/contracts";
import { inspectSource, pack } from "./archive.ts";
import {
  type Bundle,
  checkManifest,
  collect,
  describe,
  fromFolder,
  invalid,
  Limits,
  manifestFile,
  manifestOf,
  portable,
  readRegular,
  regularDir,
  setManifest,
  unsafe,
  utf8,
} from "./bundle.ts";
import {
  atomicFile,
  exists,
  initialize,
  install,
  internal,
  listSeeds,
  releaseSeed,
  removeFolder,
  resolveSeed,
  restoreFolder,
} from "./storage.ts";

export { releaseSeed, resolveSeed };
export type ToolsOptions = {
  builtinDir: string;
} & ({ userDir: string; dataDir?: never } | { dataDir: string; userDir?: never });
export interface ToolsService extends Service<typeof ToolsApi> {
  resolveSeed(seedId: string, signal?: AbortSignal): ReturnType<typeof resolveSeed>;
  releaseSeed(seedId: string): Promise<void>;
  listSeeds(): Promise<string[]>;
}
type Event = { type: "tool"; tool: Tool } | { type: "removed"; toolId: string };
type Entry = { dir: string; tool: Tool };
type Stats = Pick<Tool, "uses" | "pinned">;

function sharingManifest(manifest: ToolManifest) {
  const copy = structuredClone(manifest);
  for (const blank of copy.blanks) if (blank.type === "file") blank.value = "";
  // Do not silently rewrite a prompt or command containing an absolute local path.
  const local =
    /(?:^|[^a-z])[a-z]:[\\/]|\\\\[^\\\n]+\\|file:\/\/|(?:^|[\s"'（(「：=])~?\/(?!\/)[^/\s]+\/|\/(?:Users|home|Volumes|private|var|tmp)\//i;
  const check = (value: unknown): void => {
    if (typeof value === "string" && local.test(value)) throw new ServiceError("local_tool_path");
    if (value && typeof value === "object") for (const v of Object.values(value)) check(v);
  };
  check(copy);
  return copy;
}

function imported(manifest: ToolManifest) {
  // Downloaded defaults cannot grant themselves permission or open a preview.
  manifest.defaults = { agentId: manifest.defaults.agentId, permission: "ask", after: "result" };
  for (const blank of manifest.blanks) if (blank.type === "file") blank.value = "";
  return manifest;
}

function contains(dir: string, path: string) {
  const rel = relative(dir, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}
const defaultPins = new Set(["t1", "t2", "t5", "t7"]);
export function createTools(options: ToolsOptions): ToolsService {
  const user = resolve(options.userDir ?? options.dataDir);
  const builtins = resolve(options.builtinDir);
  if (contains(user, builtins) || contains(builtins, user)) throw unsafe();
  const statsFile = join(user, internal, "stats.json");
  const stats = new Map<string, Stats>();
  const catalog = new Map<string, Entry>();
  const listeners = new Set<(event: Event) => void>();
  const pending = new Map<string, { files: Bundle; expires: number }>();
  let initialized = false;
  let closed = false;
  let tail = Promise.resolve();

  function entry(root: string, name: string, files: Bundle, updatedAt: number): Entry {
    const builtin = root === builtins;
    const source = builtin ? "builtin" : name.startsWith("imported-") ? "imported" : "mine";
    const toolId = (builtin ? "builtin:" : "user:") + name;
    return {
      dir: join(root, name),
      tool: {
        toolId,
        source,
        manifest: manifestOf(files),
        files: describe(files),
        updatedAt,
        ...(stats.get(toolId) ?? {
          pinned: builtin ? defaultPins.has(name) : source === "mine",
          uses: 0,
        }),
      },
    };
  }
  async function scan(root: string) {
    if (!(await exists(root))) return;
    await regularDir(root);
    const names = await readdir(root, { withFileTypes: true });
    for (const d of names.sort((a, b) =>
      a.name.localeCompare(b.name, "zh-CN", { numeric: true }),
    )) {
      if (!d.isDirectory() || d.name === internal) continue;
      const dir = join(root, d.name);
      if (!(await exists(join(dir, manifestFile)))) continue;
      portable(d.name.normalize("NFC"));
      const e = entry(root, d.name, await fromFolder(dir), Math.floor((await stat(dir)).mtimeMs));
      catalog.set(e.tool.toolId, e);
    }
  }
  async function init() {
    if (initialized) return;
    await initialize(user);
    if (await exists(statsFile)) {
      const saved: unknown = JSON.parse(utf8(await readRegular(statsFile, 4 * 1024 * 1024)));
      if (!Array.isArray(saved)) throw invalid();
      for (const item of saved) {
        if (
          typeof item?.toolId === "string" &&
          typeof item.pinned === "boolean" &&
          Number.isSafeInteger(item.uses) &&
          item.uses >= 0
        )
          stats.set(item.toolId, { pinned: item.pinned, uses: item.uses });
      }
    }
    catalog.clear();
    await scan(builtins);
    await scan(user);
    initialized = true;
  }
  function run<T>(action: () => Promise<T>): Promise<T> {
    if (closed) return Promise.reject(new ServiceError("closed"));
    const result = tail.then(async () => {
      try {
        await init();
        for (const [id, item] of pending) if (item.expires <= Date.now()) pending.delete(id);
        return await action();
      } catch (error) {
        if (error instanceof ServiceError) throw error;
        const code = (error as NodeJS.ErrnoException).code;
        throw new ServiceError(
          code === "ENOENT" ? "not_found" : code === "EEXIST" ? "duplicate_tool_file" : "tool_io",
        );
      }
    });
    tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  function emit(event: Event) {
    for (const listener of listeners) {
      try {
        listener(structuredClone(event));
      } catch {
        /* A disconnected client cannot undo a commit. */
      }
    }
  }
  function get(id: string) {
    const e = catalog.get(id);
    if (!e) throw new ServiceError("not_found");
    return e;
  }
  function publish(e: Entry) {
    catalog.set(e.tool.toolId, e);
    emit({ type: "tool", tool: e.tool });
    return structuredClone(e.tool);
  }
  async function update(e: Entry, change: Partial<Stats>) {
    const { toolId, uses, pinned } = e.tool;
    const value = { uses, pinned, ...change };
    const next = new Map(stats).set(toolId, value);
    await atomicFile(statsFile, JSON.stringify([...next].map(([toolId, s]) => ({ toolId, ...s }))));
    stats.set(toolId, value);
    return publish({ ...e, tool: { ...e.tool, ...value } });
  }
  async function save(
    files: Bundle,
    manifest: ToolManifest,
    current?: Entry,
    source: "mine" | "imported" = "mine",
  ) {
    setManifest(files, manifest);
    const replace = current && current.tool.source !== "builtin";
    const name = replace ? basename(current.dir) : `${source}-${randomUUID()}`;
    const e = entry(user, name, files, Date.now());
    await install(user, name, files, !!replace);
    return publish(e);
  }
  const handlers: Handlers<typeof ToolsApi> = {
    list: () =>
      run(async () => ({
        tools: [...catalog.values()]
          .map((e) => structuredClone(e.tool))
          .sort((a, b) => {
            if (a.source === "builtin" && b.source === "builtin") return 0;
            if (a.source === "builtin") return 1;
            if (b.source === "builtin") return -1;
            return b.updatedAt - a.updatedAt;
          }),
      })),
    save: ({ toolId, manifest, addFiles = [], removeFiles = [] }) =>
      run(async () => {
        const current = toolId ? get(toolId) : undefined;
        const clean = checkManifest(manifest);
        const files: Bundle = current ? await fromFolder(current.dir) : new Map();
        for (const path of removeFiles) {
          if (path === manifestFile || !files.delete(path)) throw unsafe();
        }
        files.delete(manifestFile);
        const limits = new Limits();
        limits.add(manifestFile, 0);
        for (const [path, data] of files) limits.add(path, data.length);
        for (const file of addFiles) {
          if (!isAbsolute(file.source)) throw unsafe();
          await collect(files, file.source, file.path.normalize("NFC"), limits);
        }
        return save(files, clean, current);
      }),
    copy: ({ toolId }) =>
      run(async () => {
        const current = get(toolId);
        const files = await fromFolder(current.dir);
        const m = manifestOf(files);
        m.name = `${m.name.slice(0, 36).toWellFormed()}（我的）`;
        return save(files, m);
      }),
    remove: ({ toolId }) =>
      run(async () => {
        const e = get(toolId);
        if (e.tool.source === "builtin") throw new ServiceError("readonly");
        const undo = await removeFolder(user, e.dir);
        catalog.delete(toolId);
        emit({ type: "removed", toolId });
        return undo;
      }),
    restore: ({ undoId }) =>
      run(async () => {
        const undo = await restoreFolder(user, undoId);
        const e = entry(user, undo.name, undo.files, Date.now());
        await undo.restore();
        return publish(e);
      }),
    pin: ({ toolId, pinned }) => run(() => update(get(toolId), { pinned })),
    readFile: ({ toolId, path }) =>
      run(async () => {
        const e = get(toolId);
        if (!e.tool.files.some((f) => f.path === path)) throw unsafe();
        const data = (await fromFolder(e.dir)).get(path);
        if (!data) throw new ServiceError("not_found");
        const size = data.length;
        const truncated = size > 65536;
        const head = data.subarray(0, 65536);
        let text: string | undefined;
        if (!head.includes(0)) {
          try {
            text = new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: truncated });
          } catch {
            /* Binary previews only report size. */
          }
        }
        return { text, size, truncated };
      }),
    inspect: ({ source }) =>
      run(async () => {
        if (!isAbsolute(source)) throw unsafe();
        if (pending.size >= 4) throw new ServiceError("too_many_imports");
        const { files, executables } = await inspectSource(source);
        const manifest = imported(manifestOf(files));
        setManifest(files, manifest);
        const info = describe(files, executables);
        const commands = [
          ...new Set([...manifest.commands, ...info.filter((f) => f.runnable).map((f) => f.path)]),
        ];
        const importId = randomUUID();
        pending.set(importId, { files, expires: Date.now() + 15 * 60 * 1000 });
        return { importId, manifest, files: info, commands };
      }),
    import: ({ importId }) =>
      run(async () => {
        const item = pending.get(importId);
        if (!item) throw new ServiceError("import_expired");
        const tool = await save(item.files, manifestOf(item.files), undefined, "imported");
        pending.delete(importId);
        return tool;
      }),
    cancelImport: ({ importId }) =>
      run(async () => {
        pending.delete(importId);
        return { ok: true as const };
      }),
    export: ({ toolId, target }) =>
      run(async () => {
        if (
          !isAbsolute(target) ||
          !target.toLowerCase().endsWith(".octool") ||
          contains(user, target) ||
          contains(builtins, target)
        )
          throw unsafe();
        const files = await fromFolder(get(toolId).dir);
        setManifest(files, sharingManifest(manifestOf(files)));
        await atomicFile(target, pack(files));
        return { ok: true as const };
      }),
    prepare: ({ toolId, values }) =>
      run(async () => {
        const e = get(toolId);
        const result = fillPrompts(e.tool.manifest, values);
        if (result.missing.length || !result.text) return result;
        const seedId = e.tool.files.length ? randomUUID() : undefined;
        if (seedId) {
          const files = await fromFolder(e.dir);
          await install(user, seedId, files, false, toolFolderName(e.tool.manifest.name));
        }
        try {
          await update(e, { uses: e.tool.uses + 1 });
        } catch (error) {
          if (seedId) await releaseSeed(user, seedId);
          throw error;
        }
        return { ...result, seedId };
      }),
  };
  return {
    handlers,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    listSeeds: () => run(() => listSeeds(user)),
    resolveSeed: (id, signal) => run(() => resolveSeed(user, id, signal)),
    releaseSeed: (id) => run(() => releaseSeed(user, id)),
    async close() {
      closed = true;
      await tail;
      listeners.clear();
      pending.clear();
    },
  };
}

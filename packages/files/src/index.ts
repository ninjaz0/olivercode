import { mkdir, mkdtemp } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { type FilesApi, type Service, ServiceError } from "@olivercode/contracts";
import { find, list } from "./list.ts";
import { check, code, native, rootPath, same, type Trust, trusted, validName } from "./paths.ts";
import { previews } from "./preview.ts";
import { copyBases, read, save } from "./save.ts";
import { Watches } from "./watch.ts";

export interface FilesOptions {
  isTrusted: Trust;
  scratchDir: string;
}

type Files = Service<typeof FilesApi>;
export function createFiles({ isTrusted, scratchDir }: FilesOptions): Files {
  let closed = false;
  const listeners = new Set<Parameters<Files["subscribe"]>[0]>();
  const writes = new Map<string, Promise<unknown>>();
  const watches = new Watches(isTrusted, (projectDir, paths, watchFailed) => {
    for (const l of listeners)
      l({ type: "changed", projectDir, paths, ...(watchFailed && { watchFailed }) });
  });
  const active = () => {
    if (closed) throw new ServiceError("closed");
  };
  async function root(path: string) {
    const dir = await trusted(path, isTrusted);
    active();
    return dir;
  }
  async function run<T>(task: () => Promise<T>) {
    active();
    try {
      return await task();
    } catch (e) {
      if (e instanceof ServiceError) throw e;
      throw new ServiceError(
        code(e) === "ENOENT"
          ? "not_found"
          : code(e) === "EPERM" || code(e) === "EACCES"
            ? "access_denied"
            : "file_error",
      );
    }
  }
  const preview = previews(root);
  const bases = copyBases();
  return {
    handlers: {
      ...preview.methods,
      list: ({ projectDir, path }) => run(async () => list(await root(projectDir), path)),
      find: ({ projectDir, query, limit }) =>
        run(async () => find(await root(projectDir), query, limit)),
      read: ({ projectDir, path }) =>
        run(async () => {
          const currentRoot = await root(projectDir);
          const { current, target } = await read(currentRoot, path);
          if (target && current.kind === "text" && !current.truncated)
            bases.remember(currentRoot, path, target, current.hash);
          return current;
        }),
      saveCopy: (input) =>
        run(async () =>
          bases.copy(await root(input.projectDir), input, () => root(input.projectDir)),
        ),
      write: (input) =>
        run(async () => {
          const current = await root(input.projectDir);
          const key = process.platform === "win32" ? current.dir.toLowerCase() : current.dir;
          // Aliases, case variations and internal links can all name the same file.
          const previous = writes.get(key);
          const verify = async () => {
            const next = await root(input.projectDir);
            if (next.dir !== current.dir || !same(next.id, current.id))
              throw new ServiceError("unsafe_path");
          };
          const writing = (async () => {
            if (previous) await previous.catch(() => {});
            active();
            check(current);
            return save(current, input, verify, (target, hash) =>
              bases.remember(current, input.path, target, hash),
            );
          })();
          writes.set(key, writing);
          try {
            return await writing;
          } finally {
            if (writes.get(key) === writing) writes.delete(key);
          }
        }),
      makeScratch: ({ name }) =>
        run(async () => {
          if (!isAbsolute(scratchDir)) throw new ServiceError("invalid_scratch");
          await mkdir(native(scratchDir), { recursive: true, mode: 0o700 });
          const base = rootPath(scratchDir);
          const short = Array.from(name.trim()).slice(0, 32).join("");
          const dir = await mkdtemp(native(join(base, `${validName(short) ? short : "任务"}-`)));
          return { projectDir: rootPath(dir) };
        }),
      watch: ({ projectDir }) =>
        run(async () => {
          await watches.start(projectDir, await root(projectDir));
          return { ok: true as const };
        }),
      unwatch: async ({ projectDir }) => {
        watches.stop(projectDir);
        return { ok: true };
      },
    },
    subscribe(listener) {
      active();
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async close() {
      closed = true;
      preview.close();
      bases.clear();
      watches.close();
      listeners.clear();
      await Promise.allSettled(writes.values());
    },
  };
}

import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  type AppearanceApi,
  AppearanceAsset,
  type AppSettings,
  assetId,
  type Service,
  ServiceError,
} from "@olivercode/contracts";
import { parseCss } from "./css.ts";

import { references } from "./references.ts";

export { references };

const hash = (raw: string) => createHash("sha256").update(raw).digest("hex");
export function createAppearance(
  root: string,
  current: () => AppSettings,
  atomic: (path: string, content: string) => Promise<void>,
): Service<typeof AppearanceApi> {
  const directory = join(root, "appearance");
  async function path(id: string) {
    assetId.parse(id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(directory)).isDirectory()) throw new ServiceError("invalid_directory");
    return join(directory, `${id}.json`);
  }
  let serial = Promise.resolve();
  function run<T>(op: () => Promise<T>) {
    const work = serial.then(op);
    serial = work.then(
      () => {},
      () => {},
    );
    return work;
  }
  return {
    handlers: {
      put(asset) {
        return run(async () => {
          const checked = AppearanceAsset.parse(asset);
          if (checked.kind === "css") parseCss(checked.value);
          const data = JSON.stringify(checked);
          const id = hash(data);
          await atomic(await path(id), data);
          return { id };
        });
      },
      get({ id }) {
        return run(async () => {
          try {
            const file = await path(id);
            const stat = await lstat(file);
            if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024 + 128)
              return null;
            const data = await readFile(file, "utf8");
            if (hash(data) !== id) return null;
            const asset = AppearanceAsset.parse(JSON.parse(data));
            if (asset.kind === "css") parseCss(asset.value);
            return asset;
          } catch {
            return null;
          }
        });
      },
      release({ id }) {
        return run(async () => {
          const file = await path(id);
          if (!references(current()).has(id)) await rm(file, { force: true });
          return { ok: true as const };
        });
      },
    },
    subscribe: () => () => {},
    close: async () => {
      await serial;
    },
  };
}

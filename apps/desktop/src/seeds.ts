import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ServiceError } from "@olivercode/contracts";
import type { ToolsService } from "@olivercode/tools";
import { z } from "zod";

// The toolbox is shared, but the engine's orphan sweep must see only its own
// private copies. Pre-switch installations have only simulation copies.
export async function modeSeeds(
  root: string,
  realAI: boolean,
  tools: Pick<ToolsService, "listSeeds" | "resolveSeed" | "releaseSeed">,
) {
  const dir = join(root, "real-seeds");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const real = new Set(await readdir(dir));
  const owns = (id: string) => real.has(id) === realAI;
  function check(id: string) {
    if (!owns(id)) throw new ServiceError("seed_unavailable");
  }
  return {
    check,
    async prepared(id?: string) {
      if (!id || !realAI) return;
      const marker = join(dir, z.uuid().parse(id));
      // Never return an unmarked real seed to the page.
      await writeFile(marker, "", { flag: "wx", mode: 0o600, flush: true });
      real.add(id);
    },
    async listSeeds() {
      return (await tools.listSeeds()).filter(owns);
    },
    async resolveSeed(id: string, signal?: AbortSignal) {
      check(id);
      return tools.resolveSeed(id, signal);
    },
    async releaseSeed(id: string) {
      check(id);
      await tools.releaseSeed(id);
      if (real.delete(id)) await rm(join(dir, z.uuid().parse(id)), { force: true });
    },
  };
}

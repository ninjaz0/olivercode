import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { ServiceError, SetupAgent, SetupApi, UpdatePreferences } from "@olivercode/contracts";
import { builtin, defaults, type Program, type SystemInfo, validateProgram } from "./programs.ts";

const configure = SetupApi.methods.configure.input;
const custom = SetupApi.methods.addCustom.input;
const disk = configure
  .extend({
    name: custom.shape.name,
    enabled: configure.shape.enabled.unwrap(),
    path: configure.shape.path.unwrap().unwrap().optional(),
    args: custom.shape.args,
    env: custom.shape.env,
    envRefs: custom.shape.env.optional(),
    driverId: SetupAgent.shape.driverId,
    profile: SetupAgent.shape.loginGroupId,
    revision: SetupAgent.shape.loginGroupId,
    boundary: SetupAgent.shape.loginGroupId,
    receipt: SetupAgent.shape.loginGroupId,
    argumentsReceipt: SetupAgent.shape.loginGroupId,
    lastModels: SetupAgent.shape.models,
    updates: UpdatePreferences.optional(),
    registryId: SetupAgent.shape.driverId,
    defaultModelId: SetupAgent.shape.defaultModelId,
    fallbackModelId: SetupAgent.shape.fallbackModelId,
  })
  .array();

export async function loadPrograms(dir: string, system: SystemInfo) {
  try {
    await mkdir(dir, { mode: 0o700, recursive: true });
    const list: Program[] = defaults();
    const info = await lstat(join(dir, "programs.json")).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
    });
    if (info && (!info.isFile() || info.nlink !== 1 || info.size > 16 * 1024 * 1024))
      throw new Error();
    const raw = await readFile(join(dir, "programs.json"), "utf8").catch(
      (err: NodeJS.ErrnoException) => {
        if (err.code !== "ENOENT") throw err;
        return "[]";
      },
    );
    const ids = new Set<string>();
    for (const program of disk.parse(JSON.parse(raw))) {
      const key = program.agentId;
      if (ids.has(key)) throw new Error();
      ids.add(key);
      validateProgram(program, system, true);
      for (const token of [
        program.profile,
        program.revision,
        program.boundary,
        ...Object.values(program.envRefs ?? {}),
      ]) {
        if (token !== undefined && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(token))
          throw new Error();
      }
      const item = builtin(key);
      const index = list.findIndex((p) => p.agentId === key);
      if (item && program.driverId && program.driverId !== key) throw new Error();
      if (index >= 0) list[index] = program;
      else if (
        item ||
        (key.startsWith("instance-") && program.driverId && builtin(program.driverId)) ||
        (key.startsWith("custom-") && program.path && !program.driverId)
      )
        list.push(program);
      else throw new Error();
    }
    return list;
  } catch {
    // A malformed file may still contain the only copy of the user's settings.
    throw new ServiceError("load_failed");
  }
}

export async function savePrograms(dir: string, list: Program[]) {
  const temp = join(dir, `programs-${randomUUID()}.tmp`);
  try {
    const file = await open(temp, "wx", 0o600);
    try {
      const payload = JSON.stringify(list.map(({ env: _, ...record }) => record));
      if (Buffer.byteLength(payload) > 16 * 1024 * 1024) throw new Error();
      await file.writeFile(payload);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, join(dir, "programs.json"));
    if (process.platform !== "win32") {
      const folder = await open(dir, "r");
      try {
        await folder.sync();
      } finally {
        await folder.close();
      }
    }
  } catch {
    await rm(temp, { force: true }).catch(() => undefined);
    throw new ServiceError("save_failed");
  }
}

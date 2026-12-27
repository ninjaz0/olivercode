import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { ServiceError, SetupApi } from "@olivercode/contracts";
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
  })
  .array();

export async function loadPrograms(dir: string, system: SystemInfo) {
  try {
    await mkdir(dir, { mode: 0o700, recursive: true });
    const list = defaults();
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
      validateProgram(program, system);
      const item = builtin(key);
      if (item) list[list.findIndex((p) => p.agentId === key)] = { ...program, name: item.name };
      else if (key.startsWith("custom-") && program.path) list.push(program);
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
      await file.writeFile(JSON.stringify(list));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, join(dir, "programs.json"));
  } catch {
    await rm(temp, { force: true }).catch(() => undefined);
    throw new ServiceError("save_failed");
  }
}

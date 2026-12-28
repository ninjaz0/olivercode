import { lstat, readdir, readFile, statfs } from "node:fs/promises";
import { join } from "node:path";
import { ServiceError } from "@olivercode/contracts";
import { cleanLog } from "../../desktop/src/storage.ts";
import { dial, version } from "../../host/src/channel.ts";
import { readPolicy } from "../../host/src/policy.ts";

// A broken profile should still be diagnosable. Do not create directories,
// open a writable SQLite connection or rotate logs here.
export async function doctor(root: string) {
  const folder = join(root, "logs");
  const logs: string[] = [];
  const files = await readdir(folder, { withFileTypes: true }).catch(() => []);
  for (const file of files
    .filter((f) => f.isFile() && /^\d{4}-\d\d-\d\d\.log$/.test(f.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(-2)) {
    const raw = await readFile(join(folder, file.name), "utf8").catch(() => "");
    logs.push(...raw.split(/\r?\n/).map(cleanLog).filter(Boolean).slice(-30));
  }
  const disk = await statfs(root).catch(() => undefined);
  const stores = await Promise.all(
    ["engine", "engine-real"].map(async (name) => {
      const file = await lstat(join(root, name, "engine.sqlite")).catch(() => undefined);
      return { name, present: !!file?.isFile(), bytes: file?.isFile() ? file.size : undefined };
    }),
  );
  let policy: string;
  try {
    policy = (await readPolicy()).source;
  } catch (e) {
    policy = e instanceof ServiceError ? e.code : "policy_unreadable";
  }
  let connection: string;
  try {
    const link = await dial(root);
    connection = link.background ? "background" : "desktop";
    link.close();
  } catch (e) {
    connection = e instanceof ServiceError ? e.code : "engine_unavailable";
  }
  const hints: string[] = [];
  if (!disk) hints.push("找不到资料目录，首次使用请先打开 OliverCode。");
  else if (disk.bavail * disk.bsize < 256 * 1024 * 1024)
    hints.push("磁盘剩余空间不足，请先腾出空间。");
  if (policy.startsWith("policy_")) hints.push("请让管理员检查组织规则的来源、权限和有效期。");
  if (connection === "engine_unavailable")
    hints.push("引擎未启动。请打开 OliverCode 或启动后台服务。");
  if (connection === "host_version") hints.push("请用同一版本的软件重新启动后台服务。");
  if (connection === "managed_policy") hints.push("组织未允许命令行连接，请联系管理员。");
  return {
    version,
    connection,
    policy,
    stores,
    freeBytes: disk ? disk.bavail * disk.bsize : undefined,
    logs: logs.slice(-30),
    hints,
  };
}

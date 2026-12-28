// Run with the verified parent directory as cwd. Relative operations stay bound to that
// directory even if another process replaces a path component with a link while we save.
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, parse } from "node:path";

const [, , target, device, inode, stamp, hash, mode] = process.argv;
const temp = `.olivercode-${randomUUID()}.tmp`;
const info = (path: string) => lstatSync(path, { bigint: true });
const validDirectory = () => {
  const s = info(".");
  return String(s.dev) === device && String(s.ino) === inode;
};
function version(path: string) {
  const s = info(path);
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.mode, s.nlink].join(":");
}

async function replace() {
  if (!target || basename(target) !== target || !validDirectory()) return "unsafe_path";
  const creating = mode === "create";
  const copy = mode === "copy";
  if (!copy && !creating && version(target) !== stamp) return "conflict";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const data = Buffer.concat(chunks);
  const fd = openSync(temp, "wx", 0o600);
  const id = fstatSync(fd, { bigint: true });
  let saved = false;
  try {
    try {
      writeFileSync(fd, data);
      if (!creating && !copy && process.platform !== "win32")
        fchmodSync(fd, Number(info(target).mode & 0o777n));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const prepared = version(temp);
    const ready = new Promise<unknown>((resolve) => {
      process.once("message", resolve);
      process.once("disconnect", () => resolve("cancel"));
      if (!process.connected) resolve("cancel");
    });
    process.send?.("ready");
    const commit = await ready;
    if (commit !== "commit") return "cancelled";
    if (
      !validDirectory() ||
      prepared !== version(temp) ||
      info(temp).ino !== id.ino ||
      info(temp).nlink !== 1n
    )
      return "unsafe_path";
    if (creating) {
      // Link after confirmation, never replace a newly appeared file or follow a link.
      linkSync(temp, target);
      return "saved";
    }
    if (copy) {
      // Publish complete bytes with an exclusive name. Never rename over an existing file.
      const { name, ext } = parse(target);
      for (let i = 1; i <= 100; i++) {
        const path = name + (i === 1 ? "（副本）" : `（副本 ${i}）`) + ext;
        try {
          linkSync(temp, path);
          return `copy:${path}`;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        }
      }
      return "write_failed";
    }
    if (version(target) !== stamp) return "conflict";
    const original = openSync(
      target,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const file = fstatSync(original, { bigint: true });
      if (
        !file.isFile() ||
        file.nlink !== 1n ||
        file.size > 16777216n ||
        createHash("sha256").update(readFileSync(original)).digest("hex") !== hash
      )
        return "conflict";
    } finally {
      closeSync(original);
    }
    if (version(temp) !== prepared || version(target) !== stamp) return "conflict";
    renameSync(temp, target);
    saved = true;
    if (process.platform !== "win32") {
      const dir = openSync(".", "r");
      try {
        fsyncSync(dir);
      } finally {
        closeSync(dir);
      }
    }
    return "saved";
  } finally {
    if (!saved && info(temp).ino === id.ino) unlinkSync(temp);
  }
}

try {
  process.send?.(await replace());
} catch (e) {
  const code = (e as NodeJS.ErrnoException).code;
  process.send?.(
    code === "ENOENT" || code === "EEXIST"
      ? "conflict"
      : code === "EBUSY" || code === "EPERM" || code === "EACCES"
        ? "file_busy"
        : "write_failed",
  );
} finally {
  if (process.connected) process.disconnect();
}

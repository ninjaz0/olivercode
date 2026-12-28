import { randomUUID } from "node:crypto";
import {
  appendFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  statfs,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { ServiceError } from "@olivercode/contracts";

export const clipLimit = 12 * 1024 * 1024;
export const duration = 60_000;
const reserve = 128 * 1024 * 1024;
type Ticket = { previewId: string; clipId: string };
type Clip = Ticket & {
  path: string;
  bytes: number;
  started: number;
  reviewed: boolean;
  timer?: NodeJS.Timeout;
};
export function clips(root?: string) {
  const folder = root && join(root, "web-clips");
  let current: Clip | undefined;
  let started = false;
  let pending = Promise.resolve();
  const serial = <T>(job: () => Promise<T>) => {
    const result = pending.then(job);
    pending = result.then(
      () => {},
      () => {},
    );
    return result;
  };
  async function checkDisk() {
    if (!folder) throw new ServiceError("no_space");
    const v = await statfs(folder);
    if (v.bavail * v.bsize < reserve + clipLimit) throw new ServiceError("no_space");
  }
  function get(ticket: Ticket) {
    if (!current || current.clipId !== ticket.clipId || current.previewId !== ticket.previewId)
      throw new ServiceError("preview_expired");
    return current;
  }
  async function discard(c: Clip) {
    clearTimeout(c.timer);
    if (current === c) current = undefined;
    await rm(c.path, { force: true });
  }
  async function verify(c: Clip) {
    const f = await lstat(c.path);
    if (!f.isFile() || f.nlink !== 1 || f.size !== c.bytes) throw new ServiceError("invalid_file");
  }
  return {
    active: (id: string) => current?.previewId === id && !current.reviewed,
    owns: (ticket: Ticket) => get(ticket).started + duration > Date.now() && !get(ticket).reviewed,
    start: (previewId: string) =>
      serial(async () => {
        if (!folder || current) throw new ServiceError("busy");
        await mkdir(folder, { recursive: true, mode: 0o700 });
        if ((await realpath(folder)) !== folder) throw new ServiceError("invalid_file");
        if (!started) {
          for (const name of await readdir(folder))
            if (/^[\da-f-]{36}\.part$/.test(name)) await rm(join(folder, name), { force: true });
          started = true;
        }
        await checkDisk();
        const clipId = randomUUID();
        const path = join(folder, `${clipId}.part`);
        await writeFile(path, "", { flag: "wx", mode: 0o600 });
        const c: Clip = { clipId, path, previewId, bytes: 0, started: Date.now(), reviewed: false };
        current = c;
        c.timer = setTimeout(() => {
          void serial(async () => {
            if (c === current) await discard(c);
          }).catch(() => {});
        }, 300_000).unref();
        return { clipId };
      }),
    write: (ticket: Ticket, data: string) =>
      serial(async () => {
        const c = get(ticket);
        if (c.reviewed || Date.now() - c.started > duration + 5000)
          throw new ServiceError("preview_expired");
        const chunk = Buffer.from(data, "base64");
        if (!c.bytes && chunk.toString("hex", 0, 4) !== "1a45dfa3")
          throw new ServiceError("invalid_file");
        if (c.bytes + chunk.length > clipLimit) throw new ServiceError("file_too_large");
        await checkDisk();
        await verify(c);
        await appendFile(c.path, chunk);
        c.bytes += chunk.length;
      }),
    review: (ticket: Ticket) =>
      serial(async () => {
        const c = get(ticket);
        await verify(c);
        if (!c.bytes) throw new ServiceError("preview_empty");
        c.reviewed = true;
        return { data: await readFile(c.path, "base64") };
      }),
    finish: (ticket: Ticket, attach: boolean) =>
      serial(async () => {
        const c = get(ticket);
        if (!attach) {
          await discard(c);
          return {};
        }
        if (!c.reviewed || !folder) throw new ServiceError("access_denied");
        await verify(c);
        const path = join(folder, `网页录屏-${randomUUID()}.webm`);
        await rename(c.path, path);
        clearTimeout(c.timer);
        current = undefined;
        return { path, bytes: c.bytes };
      }),
    clear: (previewId?: string) =>
      serial(async () => {
        if (current && (!previewId || current.previewId === previewId)) await discard(current);
      }),
  };
}

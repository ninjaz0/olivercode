import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { Recording, ServiceError, type SpeechProvider } from "@olivercode/contracts";
import type { Vault } from "@olivercode/setup";
import { z } from "zod";
import { atomic } from "./storage.ts";

async function privateDir(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) throw new ServiceError("access_denied");
}
async function metadata(path: string) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024)
      throw new ServiceError("access_denied");
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new ServiceError("access_denied");
  }
}
function queue() {
  let tail = Promise.resolve();
  return function serialize<T>(work: () => Promise<T>) {
    const result = tail.then(work);
    tail = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}
export function speechKeys(root: string, vault: Vault) {
  const dir = join(root, "speech-keys");
  const path = (p: SpeechProvider) => join(dir, `${p}.json`);
  const run = queue();
  async function name(provider: SpeechProvider) {
    await privateDir(dir);
    const id = await metadata(path(provider));
    if (id !== undefined) return `speech/${provider}/${z.uuid().parse(id)}`;
  }
  return {
    has: (provider: SpeechProvider) => run(async () => !!(await name(provider))),
    read: (provider: SpeechProvider) =>
      run(async () => {
        const entry = await name(provider);
        if (!entry) throw new ServiceError("voice_key");
        const result = await vault({ action: "get", name: entry }).catch(() => undefined);
        if (!result?.value || result.storage !== "encrypted") throw new ServiceError("voice_key");
        return result.value;
      }),
    set: (provider: SpeechProvider, value?: string) =>
      run(async () => {
        const old = await name(provider);
        if (value) {
          const id = randomUUID(),
            fresh = `speech/${provider}/${id}`;
          try {
            if ((await vault({ action: "put", name: fresh, value })).storage !== "encrypted")
              throw new Error();
            await atomic(path(provider), JSON.stringify(id));
          } catch {
            await vault({ action: "delete", name: fresh }).catch(() => {});
            throw new ServiceError("voice_encryption");
          }
        } else if (old) await unlink(path(provider));
        if (old) await vault({ action: "delete", name: old }).catch(() => {});
      }),
  };
}

const Item = Recording.extend({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  tasks: z.array(z.string().max(256)).max(100),
  attached: z.boolean(),
});
type Item = z.infer<typeof Item>;
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export async function writeAudio(path: string, bytes: Buffer) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  const file = await open(tmp, "wx", 0o600);
  try {
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(tmp, path);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

// A recording can only be addressed through the index of completed sessions.
// The renderer never chooses the file name, source path, owner or contents.
export function recordings(root: string, days: () => number, now = Date.now) {
  const dir = join(root, "voice-recordings"),
    index = join(dir, "clips.json");
  const run = queue();
  const file = (id: string) => join(dir, `${id}.wav`);
  const save = (items: Item[]) => atomic(index, JSON.stringify(items));
  const limit = 20;
  async function prune(deleted?: string) {
    if (!(await lstat(dir).catch(() => undefined))) return [];
    await privateDir(dir);
    const items = Item.array()
      .max(limit)
      .parse((await metadata(index)) ?? []);
    const expires = now() - days() * 86400000;
    const keep = items.filter((item) => {
      if (deleted && item.tasks.includes(deleted)) {
        item.tasks = item.tasks.filter((task) => task !== deleted);
        if (!item.tasks.length) return false;
      }
      return !!days() && item.created > expires && item.created <= now() + 60000;
    });
    const names = new Set(keep.map((r) => `${r.clipId}.wav`));
    for (const name of await readdir(dir)) {
      if (/^[a-f\d-]{36}\.wav(?:\.[a-f\d-]{36}\.tmp)?$/.test(name) && !names.has(name))
        await unlink(join(dir, name));
    }
    if (keep.length !== items.length || deleted) await save(keep);
    return keep;
  }
  async function checked(id: string) {
    const items = await prune();
    const item = items.find((r) => r.clipId === id);
    if (!item) throw new ServiceError("clip_expired");
    const path = file(id);
    const st = await lstat(path);
    if (!st.isFile() || st.nlink !== 1 || st.size !== 44 + Math.round(item.seconds * 32000))
      throw new ServiceError("clip_expired");
    const bytes = await readFile(path);
    if (digest(bytes) !== item.digest) throw new ServiceError("clip_expired");
    return { item, items, bytes, path: await realpath(path) };
  }
  return {
    prune: (deleted?: string) => run(() => prune(deleted)),
    async close() {
      await run(async () => {});
    },
    list: () =>
      run(async () =>
        (await prune()).map((item) =>
          Recording.parse({ clipId: item.clipId, created: item.created, seconds: item.seconds }),
        ),
      ),
    put: (audio: Buffer, taskId?: string) =>
      run(async () => {
        if (!days()) return;
        await privateDir(dir);
        const items = await prune();
        // Never evict a still attached file to make space for a recording.
        if (items.length >= limit) {
          const oldest = items.findLastIndex((r) => !r.attached);
          if (oldest < 0) throw new ServiceError("recordings_full");
          items.splice(oldest, 1);
        }
        const entry = Recording.parse({
          clipId: randomUUID(),
          created: now(),
          seconds: (audio.length - 44) / 32000,
        });
        if (!days()) return;
        await writeAudio(file(entry.clipId), audio);
        try {
          await save([
            { ...entry, digest: digest(audio), tasks: taskId ? [taskId] : [], attached: false },
            ...items,
          ]);
        } catch (error) {
          await unlink(file(entry.clipId)).catch(() => {});
          throw error;
        }
        await prune();
        return entry;
      }),
    read: (id: string) => run(async () => (await checked(id)).bytes),
    attach: (id: string) =>
      run(async () => {
        const { item, items, path } = await checked(id);
        item.attached = true;
        await save(items);
        return path;
      }),
    validate: (path: string) =>
      run(async () => {
        const item = (await prune()).find((r) => r.attached && path.endsWith(`${r.clipId}.wav`));
        if (!item || (await checked(item.clipId)).path !== path)
          throw new ServiceError("clip_expired");
      }),
    bind: (paths: string[], taskId: string) =>
      run(async () => {
        const items = await prune();
        let changed = false;
        for (const row of items) {
          if (!row.attached || row.tasks.includes(taskId) || row.tasks.length >= 100) continue;
          const actual = await realpath(file(row.clipId)).catch(() => undefined);
          if (actual && paths.includes(actual)) {
            row.tasks.push(taskId);
            changed = true;
          }
        }
        if (changed) await save(items);
      }),
    erase: (id: string) =>
      run(async () => {
        const items = await prune();
        if (!items.some((i) => i.clipId === id)) return;
        await unlink(file(id));
        await save(items.filter((i) => i.clipId !== id));
      }),
  };
}

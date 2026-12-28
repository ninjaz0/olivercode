import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Vault, VaultReply, VaultRequest } from "@olivercode/setup";
import type { SafeStorage } from "electron";
import { z } from "zod";
import { atomic } from "./storage.ts";

const name = z
  .string()
  .regex(/^[a-z][a-z0-9_-]*(?:\/[a-zA-Z0-9_-]+){1,6}$/)
  .max(512);
const request = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("put"), name, value: z.string().max(131072) }),
  z.strictObject({ action: z.enum(["get", "delete"]), name }),
]);
const reply = z.strictObject({
  storage: z.enum(["encrypted", "memory"]),
  value: z.string().optional(),
});
export const VaultCall = z.strictObject({
  type: z.literal("vault"),
  id: z.int().positive(),
  request,
});
export const VaultResult = z.strictObject({
  type: z.literal("vaultResult"),
  id: z.int().positive(),
  reply: reply.optional(),
});
type Cipher = Pick<
  SafeStorage,
  | "isAsyncEncryptionAvailable"
  | "encryptStringAsync"
  | "decryptStringAsync"
  | "getSelectedStorageBackend"
>;

// Main process only. No IPC endpoint in preload. Callers write a NEW name for
// each revision, commit their references atomically, then retire previous names.
export function createVault(root: string, cipher: Cipher, platform = process.platform): Vault {
  const dir = join(root, "vault");
  const memory = new Map<string, string>();
  async function available() {
    try {
      if (!(await cipher.isAsyncEncryptionAvailable())) return false;
      return (
        platform !== "linux" ||
        !["basic_text", "unknown"].includes(cipher.getSelectedStorageBackend())
      );
    } catch {
      return false;
    }
  }
  async function operate(input: VaultRequest): Promise<VaultReply> {
    const data = request.parse(input);
    const { name } = data;
    const path = join(dir, createHash("sha256").update(name).digest("hex"));
    if (data.action === "get" && memory.has(name))
      return { storage: "memory", value: memory.get(name) };
    if (data.action === "delete" && memory.delete(name)) return { storage: "memory" };
    const ready = await available();
    if (!ready && data.action !== "delete") {
      if (data.action === "put") memory.set(name, data.value);
      return { storage: "memory" };
    }
    if (data.action === "put") await mkdir(dir, { mode: 0o700, recursive: true });
    if (!(await lstat(dir)).isDirectory()) throw new Error();
    if (data.action === "delete") {
      await unlink(path);
    } else if (data.action === "put") {
      const bytes = await cipher
        .encryptStringAsync(JSON.stringify([name, data.value]))
        .catch(() => undefined);
      if (!bytes?.length) {
        memory.set(name, data.value);
        return { storage: "memory" };
      }
      await atomic(path, bytes.toString("base64"));
    } else {
      const info = await lstat(path);
      if (!info.isFile() || info.nlink !== 1 || info.size > 2 * 1024 * 1024) throw new Error();
      const bytes = Buffer.from(await readFile(path, "utf8"), "base64");
      const { result } = await cipher.decryptStringAsync(bytes);
      const [, value] = z.tuple([z.literal(name), z.string()]).parse(JSON.parse(result));
      return { storage: "encrypted", value };
    }
    return { storage: "encrypted" };
  }
  return async (input) =>
    operate(input).catch(() => {
      throw new Error("vault_failed");
    });
}

// A reply can arrive during startup or shutdown. It never enters the event stream.
export function vaultClient(
  send: (message: z.infer<typeof VaultCall>) => void,
  signal: AbortSignal,
) {
  const waiting = new Map<number, PromiseWithResolvers<VaultReply>>();
  let id = 0;
  const fail = () => new Error("vault_failed");
  signal.addEventListener(
    "abort",
    () => {
      for (const job of waiting.values()) job.reject(fail());
      waiting.clear();
    },
    { once: true },
  );
  const call: Vault = async (request) => {
    if (signal.aborted) throw fail();
    const message = VaultCall.parse({ type: "vault", id: ++id, request });
    const job = Promise.withResolvers<VaultReply>();
    waiting.set(message.id, job);
    try {
      send(message);
      return await job.promise;
    } finally {
      waiting.delete(message.id);
    }
  };
  return {
    call,
    receive(message: z.infer<typeof VaultResult>) {
      const job = waiting.get(message.id);
      if (message.reply) job?.resolve(message.reply);
      else job?.reject(fail());
    },
  };
}

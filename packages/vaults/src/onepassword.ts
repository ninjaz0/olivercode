import { isAbsolute } from "node:path";
import {
  SecretReference,
  type SecretSource,
  ServiceError,
  type VaultItem,
} from "@olivercode/contracts";
import { z } from "zod";
import { endTree, spawnProgram } from "../../agents/src/process.ts";
import { findProgram, type SystemInfo, searchPath } from "../../setup/src/programs.ts";
import type { Driver } from "./index.ts";

type Program = { command: string; args?: string[]; path: string };
type Options = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  locate: () => Promise<Program | undefined>;
  timeoutMs?: number;
};

export function desktopCLI(system: SystemInfo, cwd: string, env: NodeJS.ProcessEnv) {
  return onePassword({
    cwd,
    env,
    async locate() {
      const search = await searchPath(system, cwd);
      const command = await findProgram(
        system.platform === "win32" ? "op.exe" : "op",
        system,
        search,
      );
      if (command) return { command, path: search.path };
    },
  });
}

// Keep the user's desktop integration, never OP_SESSION_*, Connect or a service account.
function environment(input: NodeJS.ProcessEnv, path: string, account: string) {
  const env: NodeJS.ProcessEnv = {
    PATH: path,
    OP_CACHE: "false",
    NoDefaultCurrentDirectoryInExePath: "1",
  };
  for (const [key, value] of Object.entries(input)) {
    if (
      /^(?:HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|XDG_CONFIG_HOME|XDG_RUNTIME_DIR|LANG|LC_ALL|SSL_CERT_FILE|SSL_CERT_DIR)$/i.test(
        key,
      )
    )
      env[key] = value;
  }
  if (account) env.OP_ACCOUNT = account;
  return env;
}

const failure = (signal: AbortSignal) =>
  new ServiceError(
    !signal.aborted
      ? "vault_unavailable"
      : signal.reason?.name === "TimeoutError"
        ? "vault_timeout"
        : "cancelled",
  );

async function run(options: Options, source: SecretSource, args: string[], parent: AbortSignal) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(options.timeoutMs ?? 120000)]);
  const target = await options.locate().catch(() => undefined);
  if (signal.aborted) throw failure(signal);
  if (!target || !isAbsolute(target.command)) throw new ServiceError("vault_missing");
  const chunks: Buffer[] = [];
  try {
    // spawnProgram supplies the Windows job launcher and this operation's networkEnvironment.
    const child = spawnProgram(
      target.command,
      [...(target.args ?? []), ...args],
      options.cwd,
      environment(options.env, target.path, source.account),
    );
    child.stdin.on("error", () => {});
    child.stdin.end();
    child.stderr.resume();
    const result = await new Promise<Buffer>((resolve, reject) => {
      let failed = false;
      let size = 0;
      const stop = () => {
        if (failed) return;
        failed = true;
        void endTree(child).catch(() => child.kill());
      };
      signal.addEventListener("abort", stop, { once: true });
      child.once("error", stop);
      child.stdout.once("error", stop);
      child.stderr.once("error", stop);
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (failed || size > 64 * 1024 * 1024) {
          chunk.fill(0);
          stop();
        } else chunks.push(chunk);
      });
      child.once("close", (code) => {
        signal.removeEventListener("abort", stop);
        if (failed || code !== 0 || signal.aborted || !size) reject(failure(signal));
        else resolve(Buffer.concat(chunks, size));
      });
    });
    return result;
  } catch {
    throw failure(signal);
  } finally {
    for (const chunk of chunks) chunk.fill(0);
  }
}

const item = z.object({
  id: SecretReference.shape.itemId,
  title: z.string().min(1),
  vault: z.object({ id: SecretReference.shape.vaultId, name: z.string().optional() }),
  category: z.string().optional(),
});
function defaultField(category: string | undefined) {
  if (category === "API_CREDENTIAL") return "credential";
  if (category === "SECURE_NOTE") return "notesPlain";
  if (category === "SSH_KEY") return "private key";
  return "password";
}
export function onePassword(options: Options): Driver {
  return {
    async probe(source, signal) {
      const bytes = await run(options, source, ["vault", "list", "--format=json"], signal);
      try {
        if (!Array.isArray(JSON.parse(bytes.toString()))) throw failure(signal);
      } catch {
        throw failure(signal);
      } finally {
        bytes.fill(0);
      }
    },
    async items(source, signal) {
      const bytes = await run(options, source, ["item", "list", "--format=json"], signal);
      try {
        const list = z.array(item).parse(JSON.parse(bytes.toString()));
        return list.map(
          ({ id, title, vault, category }): VaultItem => ({
            sourceId: source.sourceId,
            vaultId: vault.id,
            itemId: id,
            title,
            vault: vault.name || vault.id,
            field: defaultField(category),
          }),
        );
      } catch {
        throw failure(signal);
      } finally {
        bytes.fill(0);
      }
    },
    read(source, ref, signal) {
      const { vaultId, itemId, field } = SecretReference.parse(ref);
      return run(
        options,
        source,
        ["read", "--no-newline", `op://${vaultId}/${itemId}/${field}`],
        signal,
      );
    },
  };
}

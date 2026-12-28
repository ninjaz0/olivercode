import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { createSetup, type SetupOptions } from "../src/index.ts";

export async function put(path: string, content: string | Uint8Array) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, { mode: 0o700 });
  return path;
}

export async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "oc-setup-"));
  // Hooks run in the order they were added. Close everything first: Windows cannot
  // remove a folder while a child still runs in it, and then nothing closes the child.
  const open: (() => Promise<unknown>)[] = [];
  const defer = (close: () => Promise<unknown>) => open.push(close);
  t.after(async () => {
    const closed = await Promise.allSettled(open.reverse().map((close) => close()));
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
    for (const result of closed) if (result.status === "rejected") throw result.reason;
  });
  const bin = join(root, "测试 程序");
  const dataDir = join(root, "data");
  const homeDir = join(root, "home");
  const task = join(root, "task");
  await mkdir(homeDir);
  // Keep a fake system store for the lifetime of this isolated fixture, including restarts.
  const secrets = new Map<string, string>();
  const options: SetupOptions = {
    vault: async (request) => {
      if (request.action === "put") secrets.set(request.name, request.value);
      if (request.action === "delete") secrets.delete(request.name);
      return {
        storage: "encrypted",
        value: request.action === "get" ? secrets.get(request.name) : undefined,
      };
    },
    system: { platform: "darwin", path: bin, homeDir, projectDirs: () => [task], systemBins: [] },
    dataDir,
    run: async () => {
      throw new Error("unexpected_runner");
    },
    download: async () => {
      throw new Error("unexpected_download");
    },
  };
  function start() {
    const service = createSetup(options);
    defer(() => service.close());
    return service;
  }
  const adapters = { codex: join(bin, "codex-acp"), claude: join(bin, "claude-agent-acp") };
  return { defer, secrets, root, bin, dataDir, homeDir, task, options, start, adapters };
}

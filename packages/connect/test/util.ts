import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import type { ConnectDraft } from "@olivercode/contracts";
import type { Machine } from "../src/config.ts";

export async function fixture(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "oc-connect-")));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const machine: Machine = {
    dir,
    variables: { VALUE: "sample-key", OTHER: "never" },
    system: {
      platform: process.platform === "win32" ? "win32" : "darwin",
      homeDir: dir,
      projectDirs: () => [],
      systemBins: [],
      path: dirname(process.execPath),
    },
  };
  const trace = join(dir, "trace");
  const draft: ConnectDraft = {
    name: "示例",
    note: "测试",
    start: "onDemand",
    remind: true,
    fields: [{ name: "VALUE", variable: "VALUE" }],
    target: {
      kind: "local",
      command: process.execPath,
      args: [join(import.meta.dirname, "fake.mjs"), trace],
    },
  };
  return { machine, dir, draft, trace };
}
export async function http(t: TestContext, listener: RequestListener) {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error();
  return `http://127.0.0.1:${addr.port}`;
}

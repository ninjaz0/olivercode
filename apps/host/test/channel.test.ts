import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { AppSettings, ServiceError } from "@olivercode/contracts";
import { claim, dial, serve } from "../src/channel.ts";
import { observe } from "../src/diagnostics.ts";

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "oc-中文 资料-"));
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  cleanup.defer(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const release = await claim(root);
  assert.ok(release);
  cleanup.defer(release);
  return { root, cleanup };
}
const endpoint = {
  background: true,
  realAI: false,
  allowed: () => true,
  async snapshot() {
    return { type: "ready" as const, tasks: [], settings: AppSettings.parse({}), seq: 0 };
  },
  async call() {
    return { type: "tasks", tasks: [] };
  },
};
const list = { service: "engine", method: "request", input: { type: "tasks" } } as const;
test("同一数据目录只有一个写入者，桌面断开不停止后台，命令行不能伪造许可", async (t) => {
  const { root, cleanup } = await setup(t);
  assert.equal(await claim(root), undefined);
  const host = await serve(root, endpoint);
  cleanup.defer(host.close);
  const desktop = await dial(root, "desktop");
  assert.equal(desktop.snapshot?.seq, 0);
  desktop.close();
  const cli = await dial(root);
  cleanup.defer(cli.close);
  assert.deepEqual(await cli.call(list), { type: "tasks", tasks: [] });
  await assert.rejects(cli.call(list, { folder: root }), /consent_required/);
  await assert.rejects(
    cli.call({
      ...list,
      input: { type: "approve", taskId: "t", commandId: "a", requestId: "1", optionId: "yes" },
    }),
    /consent_required/,
  );
  await assert.rejects(
    cli.call({ ...list, input: { type: "trust", projectDir: root, commandId: "a" } }),
    /consent_required/,
  );
});
test("命令行开任务用桌面给项目选的权限，只能更严，不能更宽，也改不了这个选择", async (t) => {
  const { root, cleanup } = await setup(t);
  const settings = AppSettings.parse({
    projectSettings: { [root]: { permission: "edit" } },
  });
  const created: string[] = [];
  const host = await serve(root, {
    ...endpoint,
    call: async (call) => {
      if (call.service === "settings") return settings;
      const input = call.input as { type: string; permission?: string };
      if (input.type !== "create") return { type: "tasks", tasks: [] };
      created.push(input.permission ?? "");
      return { type: "receipt", commandId: "c", status: "accepted" };
    },
  });
  cleanup.defer(host.close);
  const cli = await dial(root);
  cleanup.defer(cli.close);
  const create = (permission: "ask" | "edit" | "all", projectDir = root) =>
    cli.call({
      service: "engine",
      method: "request",
      input: {
        type: "create",
        taskId: "t",
        commandId: "c",
        projectDir,
        agentId: "test",
        text: "检查",
        permission,
      },
    });
  await create("edit");
  await create("ask");
  await assert.rejects(create("all"), /consent_required/);
  await assert.rejects(create("edit", join(root, "other")), /consent_required/);
  await assert.rejects(
    cli.call({
      service: "settings",
      method: "set",
      input: { projectSettings: { [root]: { permission: "all" } } },
    }),
    /consent_required/,
  );
  assert.deepEqual(created, ["edit", "ask"]);
});
test("服务未开、版本不同、握手错误、回包中断均不重发", async (t) => {
  const { root, cleanup } = await setup(t);
  await assert.rejects(dial(root), /engine_unavailable/);
  const started = Promise.withResolvers<void>();
  const host = await serve(root, {
    ...endpoint,
    call() {
      started.resolve();
      return new Promise(() => {});
    },
  });
  let stopped = false;
  cleanup.defer(async () => {
    if (!stopped) await host.close();
  });
  const cli = await dial(root);
  cleanup.defer(cli.close);
  const file = join(root, "local", "cli.json");
  const info = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...info, version: "other" }));
  await assert.rejects(dial(root), /host_version/);
  await writeFile(file, JSON.stringify({ ...info, key: "0".repeat(64) }));
  await assert.rejects(dial(root), /engine_unavailable/);
  const pending = assert.rejects(cli.call(list), /engine_unavailable/);
  await started.promise;
  await host.close();
  stopped = true;
  await pending;
});
test("诊断不记录请求正文、路径或原始异常，滚动保留失败和耗时", async (t) => {
  const d = observe();
  t.after(d.close);
  const call = { ...list, input: { type: "send", text: "/private/secret" } };
  await assert.rejects(
    d.measure(call, async () => {
      throw new ServiceError("failed", "private");
    }),
  );
  for (let n = 0; n < 210; n++) await d.measure(list, async () => true);
  await d.measure(list, () => new Promise((resolve) => setTimeout(resolve, 510)));
  const stats = d.read();
  assert.equal(stats.records.length, 200);
  assert.equal(stats.failures.length, 1);
  assert.equal(stats.slow[0]?.operation, "engine.tasks");
  assert.ok(stats.samples.length);
  assert.doesNotMatch(JSON.stringify(stats), /private/);
});

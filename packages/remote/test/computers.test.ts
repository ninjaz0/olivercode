import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ComputersApi, type RemoteCall } from "@olivercode/contracts";
import { computerDownload } from "../../../apps/desktop/src/computer-download.ts";
import { fixture, gitPath, temporary } from "../../engine/test/fixture.ts";
import { allowedPath, inventory } from "../src/computers/inventory.ts";
import { moves } from "../src/computers/move.ts";
import { link, route } from "../src/computers/route.ts";
import { createComputers } from "../src/index.ts";

test("两进程回环和假 SSH：单向配对、重启、筛选、同意、接着说、离线和撤销", async (t) => {
  const { root, cleanup } = temporary(t);
  const child = fork(new URL("./peer-host.ts", import.meta.url), [], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const exited = once(child, "exit");
  cleanup.defer(async () => {
    if (child.connected) child.disconnect();
    const [code] = await exited;
    assert.equal(code, 0);
  });
  const message = async (input?: string) => {
    const pending = Promise.race([
      once(child, "message"),
      exited.then(() => {
        throw new Error("peer exited");
      }),
    ]);
    if (input) child.send(input);
    return (await pending)[0];
  };
  const invite: string = await message();
  const f = await fixture(t, { turns: [[{ op: "echo" }]] });
  const vault = new Map<string, string>();
  const open = () =>
    createComputers({
      dataDir: root,
      controller: false,
      source: { engine: f.engine, before: async () => {} },
      setController: async () => {},
      open: (r) =>
        link(r, process.execPath, [fileURLToPath(new URL("./fake-ssh.ts", import.meta.url))]),
      vault: async (c) => {
        if (c.action === "put") vault.set(c.name, c.value);
        if (c.action === "delete") vault.delete(c.name);
        return { storage: "encrypted", value: vault.get(c.name) };
      },
    });
  let client = open();
  cleanup.defer(() => client.close());
  const pending = await client.handlers.connect({ invite, name: "笔记本", ssh: "test-host" });
  const { hostId } = pending;
  assert.equal(pending.status, "pending");
  assert.deepEqual(pending.tasks, []);
  assert.equal(await message("allow"), pending.digits);
  const refresh = () => client.handlers.refresh({ hostId });
  const paired = await refresh();
  assert.equal(paired.status, "online");
  assert.equal(paired.tasks[0]?.state, "awaiting_approval");
  assert.equal(vault.size, 1);
  const contents = readFileSync(join(root, "computers.sqlite")).toString();
  for (const secret of [invite, ...vault.values()]) assert.ok(!contents.includes(secret));
  await client.close();
  client = open();
  assert.equal((await refresh()).status, "online");
  const visit = (call: RemoteCall) => client.handlers.visit({ hostId, call });
  const detail = await visit({ type: "conversation", taskId: "t" });
  assert.ok(detail.type === "conversation");
  const card = detail.entries.find((e) => e.kind === "approval");
  assert.ok(card);
  const option = card.options.find((o) => o.kind === "allow_once");
  assert.ok(option);
  assert.equal(
    (
      await visit({
        type: "approve",
        turnId: card.turnId,
        requestId: card.requestId,
        optionId: option.optionId,
        taskId: "t",
        commandId: crypto.randomUUID(),
      })
    ).type,
    "receipt",
  );
  await message("done");
  const current = await refresh();
  const turnId = current.tasks[0]?.turnId;
  assert.ok(turnId);
  assert.equal(
    (
      await visit({
        type: "send",
        text: "核对周报",
        turnId,
        taskId: "t",
        commandId: crypto.randomUUID(),
      })
    ).type,
    "receipt",
  );
  await message("done");
  assert.deepEqual(await visit({ type: "search", text: "周报" }), {
    type: "search",
    taskIds: ["t"],
  });
  assert.deepEqual(await visit({ type: "preferences" }), { type: "preferences", theme: "system" });
  assert.deepEqual(
    await visit({ type: "preferences", change: { expected: "system", theme: "light" } }),
    { type: "preferences", theme: "light" },
  );
  assert.equal(
    (await visit({ type: "preferences", change: { expected: "system", theme: "dark" } })).type,
    "error",
  );
  assert.deepEqual(await visit({ type: "preview", taskId: "t" }), {
    type: "preview",
    data: "YQ==",
  });
  const saved = join(root, "报告.md");
  const result = await computerDownload(
    { hostId, taskId: "t", path: "报告.md" },
    async () => saved,
    async (c) => client.handlers.visit(ComputersApi.methods.visit.input.parse(c.input)),
  );
  assert.ok(result.saved);
  assert.equal(readFileSync(saved, "utf8"), "完成本周月报".repeat(30000));
  assert.equal(
    (await visit({ type: "download", taskId: "t", path: ".env", offset: 0 })).type,
    "error",
  );
  const projects = await visit({ type: "projects" });
  assert.ok(projects.type === "projects" && projects.projects[0]);
  const { projectId, agents } = projects.projects[0];
  const agentId = agents[0]?.agentId;
  assert.ok(agentId);
  const load = await visit({ type: "capacity", projectId, agentId });
  assert.ok(load.type === "capacity");
  assert.notEqual(load.version, "unknown");
  assert.equal(load.issue, undefined);
  const create = {
    type: "create",
    projectId,
    agentId,
    text: "处理远程派单",
    permission: "ask",
    commandId: crypto.randomUUID(),
  } as const;
  assert.deepEqual(await visit({ ...create, match: "wrong" }), { type: "error", code: "stale" });
  const dispatched = await visit({ ...create, copy: true, match: load.version });
  assert.ok(
    dispatched.type === "receipt" && dispatched.status === "accepted" && dispatched.taskId,
    JSON.stringify(dispatched),
  );
  assert.ok(dispatched.turnId);
  assert.deepEqual(await visit({ type: "preview", taskId: dispatched.taskId }), {
    type: "error",
    code: "forbidden",
  });
  await f.trust();
  await f.create();
  await f.wait("completed");
  const size = 1024 * 1024 + 101;
  const dir = f.projectDir;
  mkdirSync(join(dir, "资料"));
  writeFileSync(join(dir, "资料", "中文.txt"), Buffer.alloc(size, 120));
  writeFileSync(join(dir, "跳过.txt"), "skip");
  writeFileSync(join(dir, ".env"), "secret");
  writeFileSync(join(dir, "note.md"), "api_key=012345678901234");
  const plan = await client.handlers.movePlan({ hostId, taskId: "t" });
  assert.ok(
    plan.skipped.includes(".env") && plan.skipped.includes("note.md"),
    JSON.stringify(plan),
  );
  const start = {
    planId: plan.planId,
    agentId: "test",
    paths: ["资料/中文.txt"],
    summary: "接下来核对账单",
  };
  await assert.rejects(client.handlers.moveStart({ ...start, paths: [".env"] }), /invalid/);
  let paused = 0,
    resumed = 0;
  const off = client.subscribe((e) => {
    if (e.type === "moving" && e.stage === "sending" && e.sent && !paused) {
      paused = e.sent;
      void client.handlers.pause({ taskId: "t" });
    }
  });
  await assert.rejects(client.handlers.moveStart(start), /paused/);
  off();
  assert.ok(paused > 0 && paused < size);
  assert.equal((await f.conversation()).task.transfer, undefined);
  const finish = client.subscribe((e) => {
    if (e.type === "moving" && e.stage === "sending" && !resumed) resumed = e.sent;
  });
  const moved = await client.handlers.moveStart(start);
  finish();
  assert.equal(resumed, paused);
  assert.ok(moved.targetId);
  assert.deepEqual(await message(`received:${moved.targetId}`), {
    size,
    git: false,
    summary: true,
  });
  assert.equal((await f.conversation()).task.transfer?.targetId, moved.targetId);
  const received = (await refresh()).tasks.find((t) => t.taskId === moved.targetId);
  assert.ok(received?.turnId);
  const continued = await visit({
    type: "send",
    taskId: received.taskId,
    turnId: received.turnId,
    text: "按交接摘要继续核对下一笔",
    commandId: crypto.randomUUID(),
  });
  assert.ok(
    continued.type === "receipt" && continued.status === "accepted",
    JSON.stringify(continued),
  );
  await message(`finish:${received.taskId}`);
  const history = await visit({ type: "conversation", taskId: received.taskId });
  assert.ok(history.type === "conversation");
  assert.ok(history.entries.some((e) => e.kind === "message" && e.text === "接下来核对账单"));
  assert.ok(
    history.entries.some((e) => e.kind === "message" && e.text === "按交接摘要继续核对下一笔"),
  );
  await assert.rejects(
    f.send({ type: "send", taskId: "t", commandId: "locked", text: "不要再跑" }),
    /task_busy/,
  );
  const other = join(f.root, "git");
  mkdirSync(other);
  execFileSync(gitPath, ["init", "--quiet", "--template="], { cwd: other });
  await f.trust(other);
  await f.create("git", other);
  await f.wait("completed", "git");
  mkdirSync(join(other, "资料"));
  const path = join(other, "资料", "中文.txt");
  writeFileSync(path, "git");
  const g = await client.handlers.movePlan({ hostId, taskId: "git" });
  assert.ok(g.git);
  const gitStart = { ...start, planId: g.planId };
  writeFileSync(path, "changed");
  await assert.rejects(client.handlers.moveStart(gitStart), /source_changed/);
  writeFileSync(path, "git");
  const imported = await client.handlers.moveStart(gitStart);
  assert.deepEqual(await message(`received:${imported.targetId}`), {
    size: 3,
    git: true,
    summary: true,
  });
  // Simulate the final acknowledgement being lost after the remote transaction.
  await f.create("lost");
  await f.wait("completed", "lost");
  let lost = true;
  const linkWithDrop = moves(
    { engine: f.engine, before: async () => {} },
    root,
    () => current,
    async (id, call) => {
      const result = await client.visit(id, call);
      if (call.type === "transfer" && call.step.action === "commit" && lost) {
        lost = false;
        throw new Error("offline");
      }
      return result;
    },
    () => {},
  );
  const proposal = await linkWithDrop.handlers.movePlan({ hostId, taskId: "lost" });
  await assert.rejects(
    linkWithDrop.handlers.moveStart({ ...start, planId: proposal.planId, paths: [] }),
    /check_move/,
  );
  const undecided = (await f.conversation("lost")).task.transfer;
  assert.ok(undecided && !undecided.targetId);
  await linkWithDrop.close();
  await assert.rejects(
    f.send({ type: "send", taskId: "lost", commandId: "uncertain", text: "不要再跑" }),
    /task_busy/,
  );
  const recovered = await client.handlers.reconcile({ taskId: "lost", cancel: true });
  assert.ok(recovered.transfer?.targetId);
  assert.equal(
    (await client.handlers.reconcile({ taskId: "lost", cancel: false })).transfer?.targetId,
    recovered.transfer.targetId,
  );
  const origin = new URL(invite).origin;
  await client.handlers.edit({
    hostId,
    name: "远端",
    icon: "desktop",
    pinned: true,
    routes: [{ origin: "http://127.0.0.1:65534" }, { origin }],
  });
  const routed = await refresh();
  assert.equal(routed.via, 1);
  await message("stop");
  const offline = await refresh();
  assert.equal(offline.status, "offline");
  assert.ok(offline.lastSeen && offline.tasks.length);
  await assert.rejects(
    visit({
      type: "send",
      text: "别在本机做",
      taskId: "t",
      turnId,
      commandId: crypto.randomUUID(),
    }),
    /offline/,
  );
  await message("restart");
  assert.equal((await refresh()).status, "online");
  await f.create("revoke");
  await f.wait("completed", "revoke");
  const revoking = moves(
    { engine: f.engine, before: async () => {} },
    root,
    () => current,
    async (id, call) => {
      const result = await client.visit(id, call);
      if (result.type === "transfer" && call.type === "transfer" && call.step.action === "chunk")
        await message("revoke");
      return result;
    },
    () => {},
  );
  const another = await revoking.handlers.movePlan({ hostId, taskId: "revoke" });
  await assert.rejects(
    revoking.handlers.moveStart({ ...start, planId: another.planId }),
    /unpaired|offline|denied|stale/,
  );
  await revoking.close();
  assert.equal((await f.conversation("revoke")).task.transfer, undefined);
  await f.send({ type: "send", taskId: "revoke", commandId: "resume-local", text: "继续在这里做" });
  await f.wait("completed", "revoke");
  const revoked = await refresh();
  assert.equal(revoked.status, "revoked");
  assert.deepEqual(revoked.tasks, []);
  assert.equal(vault.size, 0);
});
test("跨机清单跳过未取回的 LFS 指针、依赖、设备名和嵌套 Git 元数据", async (t) => {
  const { root } = temporary(t);
  for (const path of [
    "CON.txt",
    "目录/aux",
    ".git/config",
    "子目录/.git/HEAD",
    "a/../b",
    "a/.env.local",
  ])
    assert.equal(allowedPath(path), false, path);
  const data = join(root, "带空格的中文目录");
  mkdirSync(join(data, "node_modules"), { recursive: true });
  writeFileSync(join(data, "node_modules", "依赖.js"), "skip");
  writeFileSync(join(data, "实际内容.txt"), "正文");
  writeFileSync(
    join(data, "尚未下载.dat"),
    `version https://git-lfs.github.com/spec/v1\noid sha256:${"0".repeat(64)}\nsize 43523\n`,
  );
  const result = await inventory(realpathSync.native(root), new AbortController().signal);
  assert.ok(result.skipped.includes("带空格的中文目录/尚未下载.dat"));
  assert.deepEqual(
    result.files.map((f) => f.path),
    ["带空格的中文目录/实际内容.txt"],
  );
});
test("拒绝不安全路线、SSH 参数和来访转授权", () => {
  for (const origin of [
    "http://outside.invalid",
    "https://me:password@example.invalid",
    "http://127.0.0.1:4040/#pair=something",
    "file:///tmp/file",
  ])
    assert.throws(() => route({ origin }), /invalid_route/);
  for (const ssh of ["-F", "host;echo", "a b"])
    assert.throws(() => route({ origin: "http://127.0.0.1:4040", ssh }), /invalid_route/);
  for (const type of ["session", "pair", "invite", "logout"])
    assert.equal(
      ComputersApi.methods.visit.input.safeParse({ hostId: crypto.randomUUID(), call: { type } })
        .success,
      false,
    );
});

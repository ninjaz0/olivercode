import assert from "node:assert/strict";
import { linkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AgentStatus, Project, remoteChunk } from "@olivercode/contracts";
import { fixture } from "./fixture.ts";

test("手机选项目只见短编号，按设备上限派活，发给已有任务沿用原档位", async (t) => {
  const f = fixture(t);
  const c = await f.pair(["compose", "progress"]);
  const d = f.devices.list()[0];
  assert.ok(d);
  assert.throws(() => f.devices.narrow({ ...d, ceiling: "edit" }));
  const original = f.backend.engine.request;
  f.backend.engine.request = async (call) => {
    if (call.type === "projects")
      return {
        type: "projects",
        projects: [true, false].map((trusted) =>
          Project.parse({
            projectDir: trusted ? f.dir : "private",
            trusted,
            recoveryPending: false,
          }),
        ),
      };
    if (call.type === "agents")
      return {
        type: "agents",
        agents: [
          {
            status: AgentStatus.parse({
              agentId: "test",
              login: "unknown",
              installed: true,
              models: [],
              loginMethods: [],
              capabilities: {
                resume: false,
                steer: false,
                fork: false,
                quota: false,
                logout: false,
                authStatus: false,
              },
            }),
            quota: { kind: "unknown" },
          },
        ],
      };
    if (call.type === "create") {
      assert.equal(call.projectDir, f.dir);
      assert.equal(call.permission, "ask");
    }
    return original(call);
  };
  const list = await c.request({ type: "projects" });
  assert.equal(list.type, "projects");
  assert.equal(list.projects.length, 1);
  assert.ok(!JSON.stringify(list).includes(f.dir));
  const create = {
    type: "create",
    projectId: list.projects[0]?.projectId,
    agentId: "test",
    commandId: crypto.randomUUID(),
    text: "工作",
  } as const;
  assert.deepEqual(await c.request({ ...create, permission: "all" }), {
    type: "error",
    code: "forbidden",
  });
  assert.equal((await c.request(create)).type, "receipt");
  f.task.permission = "all";
  const send = {
    type: "send",
    taskId: "demo",
    turnId: "turn",
    text: "token=example-value",
    commandId: crypto.randomUUID(),
  } as const;
  assert.deepEqual(await c.request({ ...send, expectedPermission: "edit" }), {
    type: "error",
    code: "stale",
  });
  assert.equal((await c.request({ ...send, expectedPermission: "all" })).type, "receipt");
});
test("本地工具用相同 kind 表示这一次和整个任务，只放行一次性编号", async (t) => {
  const f = fixture(t);
  const c = await f.pair(["details", "respond"]);
  f.approval.toolKind = "olivercode";
  f.approval.options = [
    { optionId: "once", kind: "allow_once", name: "这次允许" },
    { optionId: "task", kind: "allow_once", name: "任务都允许" },
    { optionId: "deny", kind: "reject_once", name: "不允许" },
  ];
  const page = await c.request({ type: "conversation", taskId: "demo" });
  assert.equal(page.type, "conversation");
  assert.doesNotMatch(JSON.stringify(page), /任务都允许/);
  const command = {
    type: "approve",
    taskId: "demo",
    turnId: "turn",
    commandId: crypto.randomUUID(),
    requestId: "read",
    optionId: "task",
  } as const;
  assert.deepEqual(await c.request(command), { type: "error", code: "desktop_only" });
  assert.equal((await c.request({ ...command, optionId: "once" })).type, "receipt");
});
test("分块上传断点、设备隔离、过期和同编号发图", async (t) => {
  const f = fixture(t);
  const a = await f.pair(["compose"]);
  const b = await f.pair(["compose"]);
  const imageId = crypto.randomUUID();
  const bytes = Buffer.alloc(remoteChunk + 3);
  bytes.write("89504e470d0a1a0a", "hex");
  const info = {
    type: "upload",
    imageId,
    offset: 0,
    mimeType: "image/png",
    size: bytes.length,
  } as const;
  const send = {
    type: "send",
    taskId: "demo",
    turnId: "turn",
    commandId: crypto.randomUUID(),
    images: [imageId] as string[],
    text: "看图",
  } as const;
  const part = { ...info, data: bytes.subarray(0, remoteChunk).toString("base64") };
  const end = {
    ...info,
    offset: remoteChunk,
    data: bytes.subarray(remoteChunk).toString("base64"),
  };
  await a.request(part);
  assert.deepEqual(await a.request(info), { type: "upload", offset: remoteChunk });
  assert.deepEqual(await b.request(info), { type: "upload", offset: 0 });
  assert.deepEqual(await a.request(send), { type: "error", code: "stale" });
  await a.request(end);
  assert.deepEqual(await b.request(send), { type: "error", code: "stale" });
  const result = await a.request(send);
  assert.equal(result.type, "receipt");
  assert.deepEqual(await a.request(send), result);
  await a.request(part);
  f.devices.db.exec("UPDATE mobile_photos SET updated=0");
  assert.deepEqual(await a.request(info), { type: "upload", offset: 0 });
});
test("只读工作目录内普通文件，不跟随目录、软链接、硬链接和密钥", async (t) => {
  const f = fixture(t);
  const c = await f.pair(["details"]);
  writeFileSync(join(f.dir, "进度.md"), "进展");
  const read = (path: string) => c.request({ type: "file", taskId: "demo", path });
  assert.deepEqual(await read("进度.md"), { type: "file", text: "进展", truncated: false });
  writeFileSync(join(f.dir, ".env.local"), "私人");
  for (const path of [".env.local", "../secret", "/etc", "a\\b", "id_rsa"])
    assert.equal((await read(path)).type, "error");
  if (process.platform !== "win32") {
    symlinkSync("进度.md", join(f.dir, "alias"));
    assert.equal((await read("alias")).type, "error");
  }
  linkSync(join(f.dir, "进度.md"), join(f.dir, "another"));
  assert.equal((await read("another")).type, "error");
});
test("预览大图复用缩略图，合并信息只按详情权限展示关联的本机摘要", async (t) => {
  const f = fixture(t);
  let conversions = 0;
  f.backend.picture = async (input) => {
    assert.ok("bytes" in input);
    conversions++;
    return "YWJj";
  };
  const link = {
    taskId: "demo",
    repo: { name: "menu", host: "github.com", owner: "example" },
    number: 23,
    title: "调价",
    account: "private-account",
    head: "a".repeat(40),
    checks: "passed",
    state: "open",
  } as const;
  f.backend.reviews = async () => [link, { ...link, taskId: "hidden", title: "别的任务" }];
  f.entries.push({
    kind: "message",
    role: "user",
    text: "看图",
    taskId: "demo",
    turnId: "turn",
    at: 3,
    entryId: "image",
    attachments: [
      { type: "image", mimeType: "image/png", data: Buffer.alloc(300000).toString("base64") },
    ],
  });
  const c = await f.pair();
  const list = await c.request({ type: "tasks" });
  assert.equal(list.type, "tasks");
  assert.equal(list.tasks[0]?.reviews?.[0]?.title, "调价");
  assert.doesNotMatch(JSON.stringify(list), /private-account|别的任务/);
  const request = { type: "conversation", taskId: "demo" } as const;
  const conversation = await c.request(request);
  assert.equal(conversation.type, "conversation");
  const message = conversation.entries.at(-1);
  assert.ok(message?.kind === "message");
  assert.deepEqual(message.pictures, [{ id: "image/0", mimeType: "image/jpeg", data: "YWJj" }]);
  assert.equal((await c.request({ ...request, cursor: conversation.cursor })).type, "unchanged");
  assert.equal(conversions, 1);
  const readonly = await f.pair(["progress"]);
  assert.doesNotMatch(JSON.stringify(await readonly.request({ type: "tasks" })), /调价|reviews/);
});

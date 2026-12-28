import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { instanceFactory } from "../../agents/src/vendors/instance.ts";
import { fixture, temporary } from "./fixture.ts";

const program = `
import {createInterface} from "node:readline";
import {appendFileSync} from "node:fs";
let mode="normal";
const opts=()=>[{type:"select",id:"mode",name:"mode",currentValue:mode,options:["normal","read"].map(value=>({value,name:value}))}];
for await(const line of createInterface({input:process.stdin})){
 const {method,id,params}=JSON.parse(line);
 if(id===undefined)continue;
 let result={}, error;
 switch(method){
 case "initialize":result={protocolVersion:1,agentCapabilities:{auth:{status:{}},sessionCapabilities:{options:{},resume:{}}}}; break;
 case "auth/status":result={state:process.env.STATE??"authenticated",_meta:{test:{accountId:process.env.ACCOUNT}}};break;
 case "session/options":result={configOptions:opts()};break;
 case "session/new":
 case "session/resume":
   appendFileSync(process.env.TRACE,method+" "+(params.sessionId??"")+"\\n");
   if(method==="session/resume"){
     if(process.env.GONE)error={code:Number(process.env.GONE),message:"old session not accepted"};
     if(process.env.CRASH)process.exit(3);
   }
   mode=params.configOptions?.[0]?.value??"normal";
   result={sessionId:"abc",configOptions:opts()};break;
 case "session/prompt":
   appendFileSync(process.env.TRACE,JSON.stringify(params.prompt)+"\\n");
   if(process.env.EXPIRED)error={code:-32000,message:"expired"};
   result={stopReason:"end_turn"};break;
 }
 console.log(JSON.stringify({jsonrpc:"2.0",id,...(error?{error}:{result})}));
}`;
async function setup(t: TestContext) {
  const work = temporary(t);
  const file = join(work.root, "peer.mjs"),
    trace = join(work.root, "trace");
  writeFileSync(file, program);
  const factories = (revision: string, account: string, extra: Record<string, string> = {}) =>
    new Map([
      [
        "test",
        instanceFactory(
          {
            command: process.execPath,
            args: [file],
            id: "test",
            isolatedEnv: true,
            env: {
              HOME: work.root,
              USERPROFILE: work.root,
              TRACE: trace,
              ACCOUNT: account,
              ...extra,
            },
            modes: { do: { mode: "normal" }, readOnly: { mode: "read" } },
          },
          {
            revision,
            custom: false,
            secrets: [],
            beforeStart() {},
            display: (o) => o,
            report() {},
          },
        ),
      ],
    ]);
  const agents = factories("original", "stable-public-id", { EXPIRED: "yes" });
  const f = await fixture(t, { turns: [] }, 3, work, { agents });
  await f.trust();
  await f.create();
  const first = await f.wait("login_required");
  assert.ok(first.task.sessionId);
  assert.doesNotMatch(JSON.stringify(first), /stable-public-id/);
  const login = async (account: string, extra: Record<string, string> = {}) => {
    const next = factories("second", account, extra).get("test");
    assert.ok(next);
    agents.set("test", next);
    await f.engine.updateSettings({ agents: new Map(agents) });
  };
  const resume = async (action?: "reuse" | "handoff", taskId = "t") => {
    const { task } = await f.conversation(taskId);
    return f.send({
      type: "continue",
      commandId: crypto.randomUUID(),
      taskId,
      sessionDecision: action ? { turnId: task.turnId, action } : undefined,
    });
  };
  return { ...f, login, resume, trace: () => readFileSync(trace, "utf8") };
}
test("过期后同账号重登，重启后点继续直接恢复原会话", async (t) => {
  const f = await setup(t);
  await f.login("stable-public-id");
  await f.reopen();
  await f.resume();
  await f.wait("completed");
  assert.match(f.trace(), /session\/resume abc/);
});
for (const choice of ["reuse", "handoff"] as const)
  test(`换账号后先停住再由用户选择 ${choice}`, async (t) => {
    const f = await setup(t);
    await f.login("another");
    const before = f.trace();
    await f.resume();
    const failed = await f.wait("failed");
    assert.equal(failed.task.reason, "account_changed");
    assert.equal(f.trace(), before);
    await f.resume(choice);
    await f.wait("completed");
    assert.match(
      f.trace().slice(before.length),
      choice === "reuse" ? /session\/resume abc/ : /session\/new.*\n.*最早的要求/,
    );
    await f.send({ type: "send", commandId: "follow", taskId: "t", text: "继续工作" });
    await f.wait("completed");
  });
for (const [name, code] of [
  ["已登录仍说要登录", "-32000"],
  ["找不到对话", "-32002"],
  ["内部错误", "-32603"],
] as const)
  test(`恢复被厂商拒绝时给交接入口，绝不循环要求登录：${name}`, async (t) => {
    const f = await setup(t);
    await f.login("stable-public-id", { GONE: code });
    await f.resume();
    assert.equal((await f.wait("failed")).task.reason, "session_lost");
    await f.resume("handoff");
    await f.wait("completed");
    assert.match(f.trace(), /最早的要求/);
  });
test("厂商不确定登录状态又说要登录，照实提示登录，登录后接着原来的对话", async (t) => {
  const f = await setup(t);
  await f.login("stable-public-id", { GONE: "-32000", STATE: "unknown" });
  await f.resume();
  assert.equal((await f.wait("failed")).task.reason, "account_changed");
  await f.resume("reuse");
  await f.wait("login_required");
  await f.login("stable-public-id");
  await f.resume();
  await f.wait("completed");
  assert.doesNotMatch(f.trace(), /最早的要求/);
});
test("恢复时程序崩了不算接不上，再点继续还是原来的对话", async (t) => {
  const f = await setup(t);
  await f.login("stable-public-id", { CRASH: "yes" });
  await f.resume();
  assert.equal((await f.wait("failed")).task.reason, "agent_failed");
  await f.login("stable-public-id");
  await f.resume();
  await f.wait("completed");
  assert.equal(f.trace().split("session/resume abc\n").length, 3);
  assert.doesNotMatch(f.trace(), /session\/new.*\n.*最早的要求/);
});
test("账号不明时，旁边问和定时续发都不能先把历史给新账号", async (t) => {
  const f = await setup(t);
  await f.login("");
  const before = f.trace();
  await f.send({ type: "ask_side", commandId: "side", taskId: "t", newTaskId: "s", text: "解释" });
  assert.equal((await f.wait("failed", "s")).task.reason, "account_changed");
  await f.send({ type: "send", taskId: "t", commandId: "scheduled", text: "定时任务" });
  assert.equal((await f.wait("failed")).task.reason, "account_changed");
  assert.equal(before, f.trace());
  await f.resume("reuse", "s");
  await f.wait("completed", "s");
  assert.match(f.trace(), /解释/);
});

test("安装互斥在任务入队前统一检查，登录组替换后逐个清掉旧状态", async (t) => {
  const work = temporary(t);
  let installing = true;
  const gate: string[] = [];
  const f = await fixture(t, { turns: [[]] }, 1, work, {
    beforeTurn: (id) => {
      gate.push(id);
      if (installing) throw new Error("install_busy");
    },
  });
  await f.trust();
  await assert.rejects(f.create("blocked"), /install_busy/);
  await assert.rejects(
    f.send({
      type: "create",
      text: "定时",
      agentId: "test",
      commandId: "tick",
      taskId: "scheduled",
      scheduleId: "clock",
      projectDir: f.projectDir,
    }),
    /install_busy/,
  );
  installing = false;
  await f.create();
  await f.wait("completed");
  installing = true;
  await assert.rejects(
    f.send({ type: "continue", commandId: "resume", taskId: "t" }),
    /install_busy/,
  );
  assert.deepEqual(gate, ["test", "test", "test", "test"]);
  const replaced: string[] = [];
  f.engine.subscribe((e) => {
    if (e.type === "agent" && e.status.installed === null && e.quota.kind === "unknown")
      replaced.push(e.status.agentId);
  });
  const factories = () =>
    new Map(
      ["test", "sibling"].map((id) => [
        id,
        instanceFactory(
          { id, command: "unused" },
          {
            custom: true,
            secrets: [],
            beforeStart() {
              throw new Error("never launch");
            },
            display: (o) => o,
            report() {},
          },
        ),
      ]),
    );
  await f.engine.updateSettings({ agents: factories() });
  replaced.length = 0;
  await f.engine.updateSettings({ agents: factories() });
  assert.deepEqual(replaced, ["test", "sibling"]);
});

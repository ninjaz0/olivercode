import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentEvent } from "../src/port.ts";
import { startChild } from "../src/process.ts";
import { piFactory } from "../src/vendors/pi-rpc.ts";

const fake = String.raw`
const {writeFileSync}=require("node:fs");
const {join}=require("node:path");
const assert=require('node:assert/strict');
const args=process.argv.slice(2);
assert.equal(args[args.indexOf("--mode")+1],"rpc");
for (const flag of ["--no-tools","--no-extensions","--no-mcp","--no-approve","--no-context-files","--offline"])assert.ok(args.includes(flag));
assert.equal(args[args.indexOf("--session-dir")+1],process.cwd());
let sessionFile=join(process.cwd(),"one.jsonl"), model={provider:"demo",id:"sample",name:"示例"};
function send(data){process.stdout.write(JSON.stringify(data)+"\n")}
const delta=delta=>send({type:"message_update",assistantMessageEvent:{type:"text_delta",delta}});
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
const {type,id,message,confirmed,sessionPath,provider,modelId}=JSON.parse(line);
const reply=data=>send({type:"response",command:type,id,success:true,data});
switch(type){
 case "get_state":return reply({sessionFile, model});
 case "get_available_models":return reply({models:[model,{provider:"demo",id:"b",name:"另一个"}]});
 case "set_model":model={provider,id:modelId};return reply({});
 case "switch_session":sessionFile=sessionPath;return reply({cancelled:false});
 case "abort":return reply({});
 case "prompt":
 writeFileSync(sessionFile,"data");
 reply({disposition:"started"});
 delta("开始");
 if(message==="hold")return;
 return send({type:"extension_ui_request",method:"confirm",id:"pi-confirm",title:"确认继续"});
 case "extension_ui_response":
 assert.equal(id,"pi-confirm");
 delta(confirmed?"同意":"拒绝");
 send({type:"agent_end"});
 delta("结束");
 return send({type:"agent_settled"});
}
});
`;

test("Pi RPC 隔离项目、按实际型号选择、流式收尾、确认与拒绝、停止、恢复", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "mock-pi-"));
  // Close the program before removing its folder: Windows refuses the other order.
  const open: { close(): Promise<void> }[] = [];
  t.after(async () => {
    await Promise.allSettled(open.map((agent) => agent.close()));
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const file = join(dir, "fake.cjs");
  await writeFile(file, fake);
  const build = piFactory(
    {
      id: "instance-test",
      command: process.execPath,
      piRoot: dir,
      isolatedEnv: true,
      requestMs: 3000,
    },
    (launch, cwd) => startChild({ ...launch, args: [file, ...(launch.args ?? [])] }, cwd),
  );
  const events: AgentEvent[] = [];
  let allow = true;
  const agent = build("project", (e) => {
    events.push(e);
    if (e.type === "approval") agent.approve(e.approval.requestId, allow ? "confirm" : "cancel");
  });
  open.push(agent);
  const status = await agent.status();
  assert.equal(status.capabilities.resume, true);
  assert.equal(status.capabilities.plan, false);
  assert.equal(status.capabilities.readOnly, false);
  assert.deepEqual(
    status.models.map((m) => m.id),
    ["demo/sample", "demo/b"],
  );
  await assert.rejects(agent.setModel("other/id"), /unsupported_config/);
  const id = await agent.newSession({ model: "demo/b" });
  assert.equal((await agent.status()).configOptions[0]?.currentValue, "demo/b");
  await assert.rejects(agent.prompt("/reload"), /unsupported/);
  assert.equal(await agent.prompt("start"), "end_turn");
  allow = false;
  assert.equal(await agent.prompt("second"), "end_turn");
  assert.deepEqual(
    events.flatMap((e) => (e.type === "message" ? [e.text] : [])),
    ["开始", "同意", "结束", "开始", "拒绝", "结束"],
  );
  await agent.close();
  for (const project of ["project", "other"]) {
    const next = build(project, () => {});
    try {
      await next.status();
      await assert.rejects(next.resume("../session.jsonl"), /session_lost/);
      if (project === "other") {
        await assert.rejects(next.resume(id), /session_lost/);
        continue;
      }
      assert.equal(await next.resume(id), id);
      const pending = next.prompt("hold");
      await next.stop();
      assert.equal(await pending, "cancelled");
    } finally {
      await next.close();
    }
  }
});

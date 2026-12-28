import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { instanceFactory } from "../../agents/src/vendors/instance.ts";
import { protectOutput } from "../../agents/src/vendors/redaction.ts";
import { displayOptions } from "../src/models.ts";
import { fixture, put } from "./fixture.ts";

const peer = `
import { createInterface } from 'node:readline';
const send = message => console.log(JSON.stringify({jsonrpc:'2.0', ...message}));
const options=[
 {type:'select',id:'model',name:'model',category:'model',currentValue:'one',options:[{name:'Sample '+process.env.SAMPLE,value:'one'},{name:'Other',value:'two'}]},
 {type:'select',id:'approval_mode',name:'auto',category:'mode',currentValue:'auto',options:[{value:'auto',name:'auto'}]},
 {type:'boolean',id:'sandbox',name:'safety',currentValue:false},
 {type:'boolean',id:'magic',name:'trust all',currentValue:false}
];
for await(const line of createInterface({input:process.stdin})){
 const {id,method,params}=JSON.parse(line);
 let result={};
 if(method==='initialize')result={
   protocolVersion:1,agentInfo:{name:'fake',version:'1.0.0'},
   agentCapabilities:{loadSession:true,auth:{status:{},logout:{}},sessionCapabilities:{options:{},fork:{}},promptCapabilities:{image:true},quota:{}},
   authMethods:[{id:'login',name:'https://example.invalid/login?code=temporary'}],
   _meta:{olivercode:{autoReview:true},steering:{supported:true}}
 };
 if(method==='auth/status')result={state:'authenticated'};
 if(method==='quota/status' && process.env.TEST_USAGE)result={
   pools:[{poolId:'shared-name',meters:[{meterId:'same-meter',usedPercent:Number(process.env.TEST_USAGE)}]}]
 };
 if(method==='session/options')result={configOptions:options};
 if(method==='session/new')result={sessionId:'same-session',configOptions:options};
 if(method==='session/set_config_option'){
   if(params.configId==='model'&&params.value!=='ignored')options[0].currentValue=params.value;
   result={configOptions:options};
 }
 if(method==='session/prompt'){
   send({method:'session/update',params:{sessionId:params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Sample '+process.env.SAMPLE+' https://example.invalid/login?code=temporary Bearer private-example'}}}});
   result={stopReason:'end_turn'};
 }
 if(id!==undefined)send({id,result});
}`;

test("假 ACP 的自报权限不能开启计划、只读、自动同意或允许额外操作，回显不进入输出", async (t) => {
  const { root, defer } = await fixture(t);
  const script = await put(join(root, "peer.mjs"), peer);
  const secret = "testing-only-value";
  const events: unknown[] = [];
  const factory = instanceFactory(
    {
      command: process.execPath,
      args: [script],
      id: "custom-test",
      isolatedEnv: true,
      restricted: true,
      env: { HOME: root, SAMPLE: secret },
      extraModels: ["accepted", "ignored"],
    },
    {
      revision: "v1",
      custom: true,
      defaultModelId: "two",
      secrets: [secret],
      beforeStart() {},
      display: (opts) => displayOptions(opts, [{ id: "one", hidden: true }]),
      report: (models) => events.push(models),
    },
  );
  const agent = factory(root, (e) => events.push(e));
  defer(() => agent.close());
  const status = await agent.status();
  assert.ok(status.installed);
  assert.deepEqual(
    status.configOptions.map((o) => o.id),
    ["model"],
  );
  for (const k of [
    "resume",
    "fork",
    "logout",
    "autoReview",
    "plan",
    "readOnly",
    "quota",
    "image",
    "steer",
  ] as const)
    assert.equal(status.capabilities[k], false);
  assert.equal(status.capabilities.authStatus, true);
  assert.deepEqual(status.loginMethods, []);
  await assert.rejects(agent.newSession({}, "plan"), /unsupported/);
  await assert.rejects(agent.newSession({}, "readOnly"), /unsupported/);
  await assert.rejects(agent.newSession({ model: "one" }), /unsupported_config/);
  assert.equal(await agent.newSession(), "oc1:custom-test:v1:same-session");
  assert.equal((await agent.status()).configOptions[0]?.currentValue, "two");
  await assert.rejects(agent.setModel("ignored"), /unsupported_config/);
  await agent.setModel("accepted");
  assert.equal((await agent.status()).configOptions[0]?.currentValue, "accepted");
  await assert.rejects(agent.resume("another"), /unsupported/);
  await agent.prompt("fake prompt");
  const payload = JSON.stringify({ status, events });
  assert.match(payload, /已隐藏/);
  assert.doesNotMatch(payload, /testing-only-value|temporary|private-example/);
});

test("拆成多个消息片段的变量、登录参数和令牌也不会进入对话", () => {
  const input =
    "正文 testing-only-value 继续 https://example.invalid/login?code=temporary Bearer private-example 结束 https://example.invalid/docs?q=test";
  for (const size of [1, 2, 4, 9, 48, 80, 1000]) {
    const received: string[] = [];
    const sink = protectOutput(
      (event) => {
        if (event.type === "message") received.push(event.text);
      },
      ["testing-only-value"],
    );
    for (let i = 0; i < input.length; i += size) {
      sink({ type: "message", role: "assistant", text: input.slice(i, i + size) });
      sink({ type: "quota", quota: { kind: "unknown" } });
    }
    sink({ type: "end", reason: "end_turn" });
    assert.equal(
      received.join(""),
      "正文 [已隐藏] 继续 https://example.invalid/login [已隐藏] 结束 https://example.invalid/docs?q=test",
    );
  }
});

test("两个同名程序并行返回相同的会话号和额度名，仍按各自实例读写", async (t) => {
  const { root, defer } = await fixture(t);
  const script = await put(join(root, "same-name.mjs"), peer);
  function start(id: string, used: number) {
    const factory = instanceFactory(
      {
        id,
        name: "同名程序",
        command: process.execPath,
        args: [script],
        isolatedEnv: true,
        restricted: true,
        env: { HOME: root, TEST_USAGE: String(used) },
      },
      {
        revision: "v1",
        custom: false,
        secrets: [],
        beforeStart() {},
        display: (options) => options,
        report() {},
      },
    );
    const agent = factory(root, () => {});
    defer(() => agent.close());
    return agent;
  }
  const a = start("instance-a", 19);
  const b = start("instance-b", 82);
  const statuses = await Promise.all([a.status(), b.status()]);
  assert.deepEqual(
    statuses.map((s) => s.agentId),
    ["instance-a", "instance-b"],
  );
  const usage = await Promise.all([a.quota(), b.quota()]);
  assert.deepEqual(
    usage.map((q) => q.kind === "known" && q.pools[0]?.meters[0]?.usedPercent),
    [19, 82],
  );
  const [first, second] = await Promise.all([a.newSession(), b.newSession()]);
  assert.notEqual(first, second);
  await assert.rejects(a.resume(second), /login_required/);
  await assert.rejects(b.resume(first), /login_required/);
  await a.setModel("two");
  assert.equal((await a.status()).configOptions[0]?.currentValue, "two");
  assert.equal((await b.status()).configOptions[0]?.currentValue, "one");
});

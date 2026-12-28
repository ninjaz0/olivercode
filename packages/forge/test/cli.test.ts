import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { zipSync } from "fflate";
import { createCli, runner } from "../src/cli.ts";
import { artifact, unpack } from "../src/install.ts";
import { identify, Records, redact } from "../src/safety.ts";

const repo = { host: "github.com", owner: "cat", name: "demo" };
test("隔离的假 gh 只取账号摘要，选错账号不给读写，不把正文拼进参数", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "forge-")),
    script = join(dir, "fixture.mjs");
  const store = new Records(":memory:");
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(
    script,
    `
 const args=process.argv.slice(2)
 if(process.env.GH_TOKEN||process.env.GITHUB_TOKEN||args.includes("token")||args.includes("--show-token"))process.exit(9)
 if(args[1]==="status"&&args.includes("--jq"))console.log(JSON.stringify(["cat","dog"].map((login,i)=>({login,active:!i,state:"success",tokenSource:i?"keyring":"path/hosts.yml"}))))
 else if(args[1]==="login"){console.error("First copy your one-time code: FAKE-1234");setTimeout(()=>{},60000)}
 else if(args.at(-1)==="user")console.log('{"login":"cat"}')
 else if(args.at(-1)==="repos/cat/demo/issues/2/comments"&&args.includes("--input")){
 let body="";for await(const b of process.stdin)body+=b;console.log(JSON.stringify({body:JSON.parse(body).body,args,token:"none"}))
 }else process.exit(9)
 `,
  );
  const cli = createCli(
    {
      dir,
      home: dir,
      env: {},
      projects: [],
      fake: runner(process.execPath, dir, dir, { GH_TOKEN: "placeholder" }, [script]),
    },
    store,
  );
  const status = await cli.connection({ repo, host: repo.host });
  assert.equal(status.api, "ok");
  assert.equal(status.git, "unknown");
  assert.deepEqual(
    status.accounts.map((x) => x.storage),
    ["plaintext", "secure"],
  );
  const body = "--force ; $(echo html) <svg>";
  const data = (await cli.request(
    { repo, account: "cat" },
    { method: "POST", resource: "comments", number: 2, body: { body } },
  )) as { body: string; args: string[] };
  assert.equal(data.body, body);
  assert.ok(!data.args.includes(body) && !("token" in data));
  await cli.select({ repo, account: "dog" });
  assert.equal((await cli.connection({ repo, host: repo.host })).api, "mismatch");
  for (const account of ["cat", "dog"])
    await assert.rejects(cli.request({ repo, account }, { method: "GET", resource: "issues" }), {
      code: "account_mismatch",
    });
  if (process.platform === "win32" || process.platform === "darwin") {
    const plan = await cli.setupPlan({ kind: "login", host: repo.host }),
      ac = new AbortController();
    const input = { planId: plan.planId, version: plan.version, actionId: randomUUID() };
    let device = "";
    await assert.rejects(
      cli.setup(input, ac.signal, (c) => {
        device = c;
        ac.abort();
      }),
      { code: "cancelled" },
    );
    assert.equal(device, "FAKE-1234");
    await assert.rejects(
      cli.setup(input, ac.signal, () => {}),
      { code: "stale_plan" },
    );
  }
});
test("安装包按平台限定、验摘要，只提取 gh", () => {
  const name = artifact("win32", "x64").name;
  const zip = Buffer.from(
    zipSync({ "bin/gh.exe": Buffer.from("fake"), "../x": Buffer.from("untrusted") }),
  );
  assert.equal(
    unpack(zip, name, `${createHash("sha256").update(zip).digest("hex")}  ${name}`).toString(),
    "fake",
  );
  assert.throws(() => unpack(zip, name, `000  ${name}`), { code: "bad_checksum" });
});
test("主机白名单、脱敏和模拟模式", async () => {
  assert.deepEqual(identify("git@github.com:cat/demo.git", [repo.host]), repo);
  assert.deepEqual(identify("ssh://git@github.com:22/cat/demo.git", [repo.host]), repo);
  assert.equal(identify("https://github.com:cat/demo", [repo.host]), undefined);
  assert.equal(identify("ssh://git@github.com:2222/cat/demo.git", [repo.host]), undefined);
  for (const address of [
    "https://token@github.com/cat/demo",
    "https://else.where/cat/demo",
    "https://github.com/cat/demo?a=x",
  ])
    assert.equal(identify(address, [repo.host]), undefined);
  assert.equal(redact("task-fix"), "task-fix");
  assert.doesNotMatch(
    redact("Authorization: Bearer ghp_placeholder https://user:pass@example.com GH_TOKEN=hidden"),
    /placeholder|hidden|pass/,
  );
  const store = new Records(":memory:");
  const cli = createCli({ dir: "", home: "", env: {}, projects: [], simulate: true }, store);
  assert.equal((await cli.connection({ host: repo.host })).api, "missing");
  assert.throws(() => store.put("draft", "a", "github_pat_fixture"), { code: "sensitive" });
  store.close();
});

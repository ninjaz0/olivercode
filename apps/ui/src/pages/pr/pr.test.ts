import assert from "node:assert/strict";
import test from "node:test";
import type { NativeEnginePort } from "@olivercode/contracts";
import { forgeBranch } from "../../mock/forge.ts";
import { gitMock } from "../../mock/git.ts";
import { githubKeys } from "./fingerprints.ts";
import { feedbackPrompt } from "./selection.ts";
import { t } from "./text.ts";
import { generate, pullFiles } from "./writing.ts";

test("开合并请求只比较已提交版本，演示分支有可写摘要，旧版本和缺失目标不会交给 AI", async () => {
  const git = gitMock(new URLSearchParams(), forgeBranch("pr"));
  const workDir = "demo";
  const { head } = await git.commits({ workDir });
  assert.ok(head);
  const compared = await pullFiles(git, workDir, head, "main");
  assert.deepEqual(
    compared.items.map((x) => x.path),
    ["首页.html"],
  );
  assert.equal((await pullFiles(git, workDir, head, "missing")).reason, t.noBranch);
  assert.equal((await pullFiles(git, workDir, "changed", "main")).reason, t.changed);
  assert.equal(
    (await pullFiles(gitMock(new URLSearchParams()), workDir, head, "main")).reason,
    t.noFiles,
  );
});
test("官方 SSH 指纹按完整主机、端口和算法匹配，拒绝混入的未知密钥", () => {
  const fingerprint = "ssh-ed25519 SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU";
  const info = { method: "ssh" as const, host: "github.com:22", fingerprints: [fingerprint] };
  assert.equal(githubKeys(info), "match");
  assert.equal(
    githubKeys({
      ...info,
      host: "github.com",
      fingerprints: [fingerprint, "ssh-rsa SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s"],
    }),
    "match",
  );
  for (const host of ["github.com:2222", "github.com.test", "ghe.example.org"])
    assert.equal(githubKeys({ ...info, host }), "manual");
  assert.equal(githubKeys({ ...info, method: "https" }), "manual");
  for (const fingerprints of [
    [],
    [fingerprint, "unknown"],
    [fingerprint.replace("ssh-ed25519", "ssh-rsa")],
  ])
    assert.equal(githubKeys({ ...info, fingerprints }), "mismatch");
});
test("只把勾选的相对路径与行数交给只读写作接口，按用途限长，保留可编辑草稿", async () => {
  let count = 0;
  const engine: NativeEnginePort = {
    subscribe: () => () => {},
    async request(req) {
      if (req.type !== "generate_text") throw Error();
      assert.equal(req.projectDir, "/project");
      assert.deepEqual(
        req.paths,
        items.map((i) => i.path),
      );
      assert.ok(req.input.startsWith(t.external));
      assert.equal(Array.from(req.input).length, req.purpose === "commit" ? 4000 : 6000);
      assert.ok(!req.input.includes("file contents"));
      count++;
      return {
        type: "generate_text",
        source: "model",
        text: "调整页面排版",
        requestId: req.requestId,
      };
    },
  };
  const items = Array.from({ length: 160 }, (_, i) => ({
    path: `文稿/页面${i}.md`,
    kind: "modified",
    additions: 5,
    content: "file contents",
  }));
  for (const purpose of ["commit", "pull_request"] as const) {
    assert.deepEqual(await generate(engine, "/project", purpose, items), {
      text: "调整页面排版",
      local: false,
    });
  }
  for (const path of [
    "../other",
    "C:\\test",
    "/.env",
    ".env.local",
    "private.key",
    "ghp_fixture",
    "",
  ]) {
    assert.ok((await generate(engine, "/project", "commit", [{ path }])).local);
  }
  assert.equal(count, 2);
  for (const text of ["", "ghp_fixture", "授权失败"]) {
    engine.request = async (req) => {
      if (req.type !== "generate_text" || text === "授权失败") throw Error();
      return { type: "generate_text", requestId: req.requestId, source: "model", text };
    };
    assert.deepEqual(await generate(engine, "/project", "commit", items.slice(0, 1)), {
      text: "文稿/页面0.md  +5 −0",
      local: true,
    });
  }
});

test("修改草稿带齐未解决的行评和代码，保留旧行提示，不带凭据或已解决意见", () => {
  const thread = {
    id: "t",
    version: "1",
    path: "a.ts",
    line: 38,
    side: "RIGHT" as const,
    outdated: true,
    resolved: false,
    canResolve: true,
    canReply: true,
    canReopen: false,
    incomplete: false,
    context: "const count = item.count;",
    comments: [
      { id: "c", author: "lin", at: 1, body: "防止空值" },
      { id: "d", author: "zhou", at: 2, body: "ghp_example" },
    ],
  };
  const draft = feedbackPrompt({
    number: 42,
    head: "v",
    timeline: [],
    runs: [],
    threads: [thread, { ...thread, id: "skip", resolved: true }],
  });
  for (const s of [
    "防止空值",
    "item.count",
    "lin",
    "a.ts",
    "38",
    "代码已变",
    "reply_pull",
    "replies",
  ])
    assert.ok(draft.includes(s));
  assert.doesNotMatch(draft, /skip|ghp_example/);
});

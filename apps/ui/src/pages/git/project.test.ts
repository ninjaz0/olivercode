import assert from "node:assert/strict";
import test from "node:test";
import {
  AppSettings,
  type ForgePull,
  gitPreferences,
  type NativeEnginePort,
  TaskSettings,
} from "@olivercode/contracts";
import { triggerAt } from "../../composer/model.ts";
import { feedbackPrompt, matchesPull } from "../pr/selection.ts";
import { generate } from "../pr/writing.ts";
import { projectLink, remoteRepo } from "./links.ts";
import { branchWord, startOnline, validStem } from "./start.ts";

test("Windows 项目逐项继承，自动更新确认只属于该项目，本机起点优先", () => {
  const settings = AppSettings.parse({
    git: { remoteStart: true, mergeMethod: "squash", prefix: "team/", autoKey: "a".repeat(64) },
    projectSettings: { "D:\\Demo": { git: { mergeMethod: "rebase", autoKey: "b".repeat(64) } } },
  });
  const prefs = gitPreferences(settings, "d:/demo");
  assert.equal(prefs.mergeMethod, "rebase");
  assert.equal(prefs.prefix, "team/");
  assert.equal(prefs.autoKey, "b".repeat(64));
  assert.equal(gitPreferences(settings, "D:\\other").autoKey, undefined);
  assert.equal(startOnline(prefs, "p", {}), true);
  assert.equal(startOnline(prefs, "p", { localStart: "p" }), false);
  assert.equal(startOnline(prefs, "p", { base: { dir: "p", branch: "main" } }), false);
  assert.equal(branchWord("修复 导航！\n内容"), "修复-导航");
  assert.equal(branchWord("password=demo"), "task");
  assert.equal(validStem("fix/修复-导航"), true);
  for (const value of ["..", "aux", "test.lock", "a/.git", "a\\b", "/broken", "bad//x"])
    assert.equal(validStem(value), false);
});
test("对话、输入框可定位合并请求或分支，忽略危险或无效链接", () => {
  const repo = { host: "github.com", owner: "a", name: "b" };
  assert.deepEqual(projectLink("https://github.com/a/b/pull/42/files#diff-1"), {
    repo,
    number: 42,
  });
  assert.deepEqual(projectLink("https://github.com/a/b/tree/feat/%E5%AF%BC%E8%88%AA"), {
    repo,
    branch: "feat/导航",
  });
  assert.deepEqual(remoteRepo("git@github.com:a/b.git"), repo);
  assert.deepEqual(remoteRepo("https://github.com/a/b.git"), repo);
  for (const link of [
    "http://github.com/a/b/pull/42",
    "https://a:b@github.com/a/b/pull/42",
    "https://github.com/a/b/tree/%2e%2e",
    "https://github.com/a/b/pull/0",
    "https://github.com/a/b/pull/2/x",
  ])
    assert.equal(projectLink(link), undefined);
  assert.deepEqual(triggerAt("看看 #42", 6), { symbol: "#", query: "42", from: 3, to: 6 });
  assert.equal(triggerAt("x#42", 4), undefined);
  assert.equal(
    TaskSettings.shape.reviewUrl.safeParse("https://review.example.org/source/1").success,
    true,
  );
  assert.ok(TaskSettings.shape.reviewUrl.safeParse("https://review.example.org/r?id=7").success);
  assert.ok(
    !TaskSettings.shape.reviewUrl.safeParse("https://review.example.org/r?token=abc").success,
  );
  assert.equal(
    TaskSettings.shape.reviewUrl.safeParse("https://a:pw@review.example.org/1").success,
    false,
  );
});
test("按编号、分支、完整短语和合并进度筛选，按意见改只准备草稿", () => {
  const p = {
    number: 42,
    head: "abc",
    title: "修复 顶部 导航",
    baseBranch: "main",
    headBranch: "topic/nav",
    state: "open",
    author: "tester",
    review: "required",
    draft: false,
    ready: false,
  } as ForgePull;
  assert.ok(matchesPull(p, "#42", "review"));
  assert.ok(!matchesPull(p, "#4"));
  assert.ok(matchesPull(p, 'topic "顶部 导航"'));
  assert.ok(!matchesPull(p, "“修复 导航”"));
  assert.ok(!matchesPull(p, "", "ready"));
  assert.ok(matchesPull({ ...p, review: "approved", ready: true }, "42", "ready"));
  const input = feedbackPrompt({
    ...p,
    timeline: [
      { id: "a", kind: "comment", at: 1, author: "a", body: "修复跳转" },
      { id: "b", kind: "comment", at: 2, author: "a", body: "ghp_example" },
    ],
    runs: [],
  });
  assert.match(input, /修复跳转/);
  assert.doesNotMatch(input, /ghp_example/);
});
test("仓库文风、模板和近期标题只按选择加入，普通 token 文件可写说明", async () => {
  let prompt = "";
  const engine: NativeEnginePort = {
    subscribe: () => () => {},
    async request(q) {
      if (q.type !== "generate_text") throw Error();
      prompt = q.input;
      return { type: q.type, requestId: q.requestId, source: "model", text: "调整导航" };
    },
  };
  const context = { titles: ["feat: 首页"], template: "## 验证" };
  const items = [{ path: "src/token.ts" }];
  await generate(
    engine,
    "dir",
    "pull_request",
    items,
    { style: "project", writing: "先交代背景" },
    context,
  );
  for (const s of ["先交代背景", "## 验证", "feat: 首页", "src/token.ts"])
    assert.ok(prompt.includes(s));
  await generate(engine, "dir", "commit", items, { style: "conventional" }, context);
  assert.match(prompt, /Conventional Commits/);
  assert.doesNotMatch(prompt, /## 验证|feat: 首页/);
});

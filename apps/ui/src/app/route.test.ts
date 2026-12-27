/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { openAsTool, taskForRoute } from "../pages/tools/openAsTool.ts";
import { currentRoute, go, type Route, registerLeaveGuard, requestQuit } from "./route.ts";

test("放弃跳转不发布临时路由，确认后原样保留搜索锚点和任务草稿", (t) => {
  const from = { page: "tools", toolId: "edit" } as const;
  go(from);
  const attempts: { target: Route | "quit"; proceed: () => void }[] = [];
  t.after(registerLeaveGuard((target, proceed) => attempts.push({ target, proceed })));
  const to = { page: "task", taskId: "abc", entryId: "line" } as const;
  go(to);
  assert.equal(currentRoute(), from);
  assert.equal(attempts[0]?.target, to);
  const task = { title: "整理", text: "整理文件" };
  openAsTool(task);
  assert.equal(currentRoute(), from);
  attempts[1]?.proceed();
  assert.deepEqual(taskForRoute(currentRoute()), task);
  attempts[0]?.proceed();
  assert.deepEqual(taskForRoute(currentRoute()), task);
});
test("旧页面的确认与清理不能越过新页面的确认，退出只能继续一次", (t) => {
  go({ page: "settings" });
  let stale: (() => void) | undefined;
  const off = registerLeaveGuard((_, proceed) => {
    stale = proceed;
  });
  go({ page: "new", scratch: true });
  let approve: (() => void) | undefined;
  t.after(
    registerLeaveGuard((next, proceed) => {
      if (next === "quit") approve = proceed;
    }),
  );
  off();
  stale?.();
  go({ page: "board" });
  assert.equal(currentRoute().page, "settings");
  let count = 0;
  requestQuit(() => count++);
  assert.equal(count, 0);
  approve?.();
  approve?.();
  assert.equal(count, 1);
});
test("撤销登记后同步跳转，不再等待旧的确认", () => {
  const off = registerLeaveGuard(() => {});
  const next = { page: "tools", toolId: "other" } as const;
  go(next);
  assert.notEqual(currentRoute(), next);
  off();
  go(next);
  assert.equal(currentRoute(), next);
});

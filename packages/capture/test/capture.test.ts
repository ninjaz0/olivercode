import assert from "node:assert/strict";
import { test } from "node:test";
import { CaptureSettings } from "@olivercode/contracts";
import { createCapture } from "../src/index.ts";

const ticket = { requestId: "one" };
const order = { id: "window:38:0", name: "订单" };
test("默认关闭，清单无图无句柄，不能挑整屏、自己、过期窗口或重复截图", async () => {
  const preferences = CaptureSettings.parse({});
  let calls = 0;
  const capture = createCapture({
    preferences: () => preferences,
    available: () => true,
    windows: async () => {
      calls++;
      return [order, { id: "window:22:1", name: "自己" }, { id: "screen:7:0", name: "屏幕" }];
    },
  });
  const api = capture.handlers;
  await assert.rejects(api.captureList(ticket), { code: "capture_disabled" });
  assert.equal(calls, 0);
  preferences.enabled = true;
  const { windows } = await api.captureList(ticket);
  assert.equal(windows.length, 1);
  const id = windows[0]?.id ?? "";
  assert.notEqual(id, order.id);
  assert.deepEqual(windows, [{ id, title: order.name }]);
  await assert.rejects(api.captureList(ticket), { code: "capture_busy" });
  await assert.rejects(api.captureChoose({ ...ticket, id: order.id }), { code: "capture_expired" });
  await api.captureChoose({ ...ticket, id });
  assert.equal(capture.armed(), true);
  assert.equal(capture.take(), order);
  assert.equal(capture.take(), undefined);
  await assert.rejects(api.captureText({ ...ticket, image: "x" }));
  await api.captureCancel(ticket);
  await assert.rejects(api.captureChoose({ ...ticket, id }));
});
test("取消后忽略系统选窗和文字识别的迟到结果，不影响新一轮", async () => {
  const first = Promise.withResolvers<string>();
  const text = Promise.withResolvers<string>();
  const capture = createCapture({
    preferences: () => CaptureSettings.parse({ enabled: true, includeText: true }),
    available: () => true,
    windows: async () => [],
    portal: () => first.promise,
    read: () => text.promise,
  });
  const api = capture.handlers;
  const list = api.captureList(ticket);
  await api.captureCancel(ticket);
  first.resolve("png");
  await assert.rejects(list, { code: "capture_expired" });
  const next = { requestId: "two" };
  assert.deepEqual(await api.captureList(next), { image: "png", windows: [] });
  await api.captureCancel(ticket);
  const reading = api.captureText({ ...next, image: "png" });
  capture.reset();
  text.resolve("不可发送");
  await assert.rejects(reading, { code: "capture_expired" });
});
test("权限失败可以再试，隐藏窗口或关闭设置时收回选择", async () => {
  let allowed = false;
  const capture = createCapture({
    preferences: () => CaptureSettings.parse({ enabled: true }),
    available: () => true,
    windows: async () => {
      if (!allowed) throw Error("denied");
      return [order];
    },
  });
  await assert.rejects(capture.handlers.captureList(ticket), /denied/);
  allowed = true;
  const { windows } = await capture.handlers.captureList(ticket);
  await capture.handlers.captureChoose({ ...ticket, id: windows[0]?.id ?? "" });
  capture.reset();
  assert.equal(capture.take(), undefined);
});

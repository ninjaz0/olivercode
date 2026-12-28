import assert from "node:assert/strict";
import { test } from "node:test";
import { doubleTap, oneFrame } from "./frame.ts";

test("两次完整辅助键按放才选择窗口，组合键、输入法、长按和切窗打断", () => {
  const keys = doubleTap("Shift");
  const press = (
    type: string,
    timeStamp: number,
    key = "Shift",
    repeat = false,
    isComposing = false,
  ) =>
    keys.press({
      type,
      timeStamp,
      key,
      repeat,
      isComposing,
      shiftKey: type === "keydown",
      metaKey: false,
      ctrlKey: false,
      altKey: false,
    });
  function tap(at: number) {
    assert.equal(press("keydown", at), false);
    return press("keyup", at + 30);
  }
  assert(!tap(0));
  assert(tap(200));
  assert(!tap(300));
  press("keydown", 320, "A");
  assert(!tap(400));
  press("keydown", 450, "Shift", true);
  assert(!tap(500));
  press("keydown", 550, "Shift", false, true);
  assert(!tap(600));
  keys.reset();
  assert(!tap(700));
  assert(!tap(1200));
});
test("系统选择迟到时也立刻关掉全部轨道", async (t) => {
  let stops = 0;
  const controller = new AbortController();
  const old = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getDisplayMedia: async () => ({
        getTracks: () => [{ stop: () => stops++ }, { stop: () => stops++ }],
      }),
    },
  });
  t.after(() => {
    if (old) Object.defineProperty(navigator, "mediaDevices", old);
    else Reflect.deleteProperty(navigator, "mediaDevices");
  });
  const result = oneFrame(controller.signal);
  controller.abort();
  await assert.rejects(result);
  assert.equal(stops, 2);
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("手机每次启动只记一次异常，七天过期，拒绝存储也不打断启动", async () => {
  const script = await readFile(new URL("../src/phone-startup.js", import.meta.url), "utf8");
  const now = Date.now();
  let saved = JSON.stringify([
    [now - 8 * 86400000, "script"],
    [now - 2000, "promise", "private"],
    [now, "private"],
    ["private", "error"],
  ]);
  function boot(blocked = false) {
    const window = new EventTarget();
    let stop = () => {};
    runInNewContext(script, {
      window,
      document: new EventTarget(),
      AbortController,
      setTimeout(fn: () => void) {
        stop = fn;
      },
      localStorage: {
        getItem() {
          if (blocked) throw Error();
          return saved;
        },
        setItem(_: string, value: string) {
          if (blocked) throw Error();
          saved = value;
        },
        removeItem() {
          saved = "";
        },
      },
    });
    return { window, stop };
  }
  const { window } = boot();
  assert.deepEqual(JSON.parse(saved), [[now - 2000, "promise"]]);
  window.dispatchEvent(
    Object.assign(new Event("error"), { message: "private", filename: "/private" }),
  );
  window.dispatchEvent(new Event("unhandledrejection"));
  const events = JSON.parse(saved);
  assert.equal(events.length, 2);
  assert.equal(events[1][1], "error");
  assert.doesNotMatch(saved, /private/);
  const next = boot();
  next.stop();
  next.window.dispatchEvent(new Event("error"));
  assert.deepEqual(JSON.parse(saved), events);
  assert.doesNotThrow(() => boot(true).window.dispatchEvent(new Event("error")));
});

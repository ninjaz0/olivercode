/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { AppSettings } from "@olivercode/contracts";
import { settingsWriter } from "./settingsWriter.ts";

const initial = AppSettings.parse({});
test("写入和回读都失败时恢复已确认值，将原来的写入错误交还调用者", async () => {
  const saved = { ...initial, theme: "dark" } as const;
  const failure = new Error("write_error");
  let visible = initial;
  let reads = 0;
  const writer = settingsWriter(
    {
      set: async (patch) => {
        if (patch.theme === "dark") return saved;
        throw failure;
      },
      get: async () => {
        reads++;
        throw new Error("read_error");
      },
    },
    initial,
    (value) => {
      visible = value;
    },
  );
  await writer.update({ theme: "dark" });
  const pending = writer.update({ theme: "light" });
  assert.equal(visible.theme, "light");
  await assert.rejects(pending, (e) => e === failure);
  assert.equal(reads, 1);
  assert.equal(visible, saved);
  const notified = { ...saved, textSize: "large" } as const;
  writer.sync(notified);
  await assert.rejects(writer.update({ textSize: "small" }), (e) => e === failure);
  assert.equal(visible, notified);
});
test("保存失败时先回读，保留排队的新修改，下一次写入仍能成功", async () => {
  let visible = initial;
  const calls: string[] = [];
  const restored = { ...initial, theme: "dark" } as const;
  const second = Promise.withResolvers<AppSettings>();
  const writer = settingsWriter(
    {
      set: async (patch) => {
        if (patch.theme) {
          calls.push("first");
          throw new Error("first");
        }
        calls.push("second");
        return second.promise;
      },
      get: async () => {
        calls.push("read");
        return restored;
      },
    },
    initial,
    (value) => {
      visible = value;
    },
  );
  const a = writer.update({ theme: "light" });
  const b = writer.update({ textSize: "large" });
  assert.equal(visible.theme, "light");
  assert.equal(visible.textSize, "large");
  await assert.rejects(a, /first/);
  assert.deepEqual(calls, ["first", "read", "second"]);
  assert.equal(visible.theme, "dark");
  assert.equal(visible.textSize, "large");
  const saved = { ...restored, textSize: "large" } as const;
  second.resolve(saved);
  await b;
  assert.equal(visible, saved);
});

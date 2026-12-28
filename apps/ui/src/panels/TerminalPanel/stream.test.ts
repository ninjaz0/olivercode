/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { follow } from "./stream.ts";

type Source = Parameters<typeof follow>[0];
type Replay = Awaited<ReturnType<Source["replay"]>>;
const info = { terminalId: "t", instance: "1" };
function setup() {
  const output: string[] = [];
  const faults: string[] = [];
  const requests: { after?: number; resolve: (r: Replay) => void }[] = [];
  let emit: Parameters<Source["subscribe"]>[0] = () => {};
  const source: Source = {
    subscribe(fn) {
      emit = fn;
      return () => {
        emit = () => {};
      };
    },
    replay({ after }) {
      const reply = Promise.withResolvers<Replay>();
      requests.push({ after, resolve: reply.resolve });
      return reply.promise;
    },
  };
  const stream = follow(
    source,
    info,
    async (data, reset) => {
      if (reset) output.length = 0;
      output.push(data);
    },
    (reason) => faults.push(reason),
  );
  return {
    stream,
    output,
    faults,
    requests,
    push(seq: number, data: string, instance = "1") {
      emit({ type: "output", terminalId: "t", instance, seq, data });
    },
  };
}
test("快照与直播交错、重复和缺号只补一次，旧进程的迟到消息不混进来", async () => {
  const { stream, output, requests, push, faults } = setup();
  push(1, "旧");
  push(2, "乙");
  requests[0]?.resolve({ ...info, kind: "snapshot", seq: 1, data: "甲" });
  await tick();
  push(2, "重复");
  push(3, "错", "0");
  push(4, "丁");
  push(5, "戊");
  assert.equal(requests[1]?.after, 2);
  requests[1]?.resolve({ ...info, kind: "delta", seq: 4, data: "丙丁" });
  await tick();
  assert.equal(output.join(""), "甲乙丙丁戊");
  stream.sync();
  requests[2]?.resolve({ kind: "replaced", seq: 1, instance: "new", data: "不能拼上" });
  await tick();
  assert.deepEqual(faults, ["replaced"]);
  assert.equal(output.join(""), "甲乙丙丁戊");
  stream.stop();
});
test("写入堵塞时不攒无限输出，改取完整快照，卸载后丢掉迟到回复", async () => {
  const { stream, output, requests, push } = setup();
  push(1, "中".repeat(320000));
  requests[0]?.resolve({ ...info, kind: "snapshot", seq: 0, data: "" });
  await tick();
  assert.equal(requests[1]?.after, 0);
  requests[1]?.resolve({ ...info, kind: "snapshot", seq: 1, data: "最新" });
  await tick();
  stream.sync();
  stream.stop();
  requests[2]?.resolve({ ...info, kind: "delta", seq: 2, data: "迟到" });
  await tick();
  assert.equal(output.join(""), "最新");
});
test("严格模式立即卸载的登录页不消耗一次性首屏，聚焦也不重放", async () => {
  let reads = 0;
  const output: string[] = [];
  const attach = () =>
    follow(
      {
        subscribe: () => () => {},
        replay: async () => ({ seq: 1, data: ++reads === 1 ? "一次性提示" : "" }),
      },
      { terminalId: "test", loginAgentId: "mock" },
      async (data) => {
        output.push(data);
      },
      assert.fail,
    );
  attach().stop();
  const live = attach();
  await tick();
  live.sync();
  await tick();
  assert.equal(reads, 1);
  assert.deepEqual(output, ["一次性提示"]);
  live.stop();
});

import assert from "node:assert/strict";
import test from "node:test";
import { processTable, unixListeners, windowsListeners } from "../src/listeners.ts";
import { addresses, discover } from "../src/urls.ts";

test("中文 Windows TCP 表和双栈监听，换进程或同端口混用时不允许停止", () => {
  const listeners = windowsListeners(`
    TCP  0.0.0.0:4200  0.0.0.0:0  正在侦听  8
    TCP  [::1]:4200   [::]:0     LISTENING  12
    TCP  127.0.0.1:61234  127.0.0.1:123  ESTABLISHED  8
    TCP  10.0.0.8:4300  0.0.0.0:0  LISTENING  12
  `);
  assert.deepEqual(listeners, unixListeners("p8\ntIPv4\nn*:4200\np12\ntIPv6\nn[::1]:4200"));
  const table = {
    parents: new Map([
      [8, 7],
      [7, 6],
    ]),
    listeners,
  };
  const url = "https://127.0.0.1:4200/demo/path?q=1#section";
  const launch = { pid: 6, action: true, url };
  const output = addresses(`${url} http://localhost:4200/one http://[::1]:4300/two`);
  const [configured, mixed, notLive] = discover(output, launch, table);
  assert.equal(configured?.service.url, url);
  assert.equal(configured?.service.source, "action");
  assert.ok(configured?.owner);
  assert.equal(mixed?.service.owned, false);
  assert.equal(notLive?.service.state, "unconfirmed");
  assert.equal(discover(output, { ...launch, action: false }, table)[0]?.owner, undefined);
  table.parents.delete(8);
  assert.equal(discover(output, launch, table)[0]?.owner, undefined);
});

test("监听没变时不重新列出全部进程，端口或进程一变、点停止时都重新查", async () => {
  let rows = unixListeners("p8\ntIPv4\nn*:4200");
  let lists = 0;
  const table = processTable({
    ports: async () => rows,
    processes: async () => new Map([[8, ++lists]]),
  });
  assert.equal((await table(false)).parents.get(8), 1);
  assert.equal((await table(false)).parents.get(8), 1);
  assert.equal((await table(true)).parents.get(8), 2);
  assert.equal((await table(false)).parents.get(8), 2);
  rows = unixListeners("p9\ntIPv4\nn*:4200");
  await table(false);
  rows = [];
  assert.deepEqual((await table(false)).listeners, []);
  await table(false);
  assert.equal(lists, 4);
});

test("列进程失败的结果不留着，下次重新查", async () => {
  const rows = unixListeners("p8\ntIPv4\nn*:4200");
  const results = [new Map<number, number>(), new Map([[8, 7]])];
  const table = processTable({
    ports: async () => rows,
    processes: async () => results.shift() ?? assert.fail("多查了一次"),
  });
  assert.equal((await table(false)).parents.size, 0);
  assert.equal((await table(false)).parents.get(8), 7);
  assert.equal((await table(false)).parents.get(8), 7);
});

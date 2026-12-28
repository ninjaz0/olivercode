import assert from "node:assert/strict";
import test from "node:test";
import { appProtocol } from "./appProtocol.ts";

test("小应用必须握手，限原工具且不可并发重入，关闭后丢弃晚到的结果", async () => {
  const messages: object[] = [];
  const answer = Promise.withResolvers<{ text: string; isError: boolean }>();
  const seen: object[] = [];
  const session = appProtocol(
    { live: true, tool: "reserve", input: "{}", structuredContent: { seats: 2 } },
    (msg) => messages.push(msg),
    async (action) => {
      seen.push(action);
      return answer.promise;
    },
    () => {},
  );
  const rpc = (method: string, name = "reserve") =>
    session.receive({ jsonrpc: "2.0", id: 1, method, params: { name, arguments: { count: 2 } } });
  await rpc("tools/call");
  await rpc("ui/initialize");
  await rpc("ui/notifications/initialized");
  assert.match(JSON.stringify(messages.at(-1)), /"structuredContent":\{"seats":2\}/);
  await rpc("tools/call", "other");
  await rpc("ui/message");
  assert.deepEqual(seen, []);
  const job = rpc("tools/call");
  await rpc("tools/call");
  assert.deepEqual(seen, [{ tool: "reserve", args: { count: 2 } }]);
  session.close();
  answer.resolve({ text: "未交付的结果", isError: false });
  await job;
  assert.doesNotMatch(JSON.stringify(messages), /未交付/);
});

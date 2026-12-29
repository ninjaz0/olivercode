import assert from "node:assert/strict";
import test from "node:test";
import { deviceContent } from "../src/devices.ts";
import { declarations, parseCall } from "../src/tools.ts";

test("手机工具仅桌面写入轮次可用，禁用、任意命令、授权、关机和越界坐标不透传", () => {
  const menu = { devices: true };
  const args = { sessionId: "id", operation: { action: "tap", x: 0, y: 1 } };
  const request = { name: "device_act", arguments: args };
  assert.equal(declarations("write", menu).filter((t) => t.name.startsWith("device_")).length, 5);
  assert.ok(parseCall(request, "write", menu));
  for (const access of ["notify", "read"] as const)
    assert.equal(parseCall(request, access, menu), undefined);
  assert.equal(parseCall(request, "write"), undefined);
  assert.equal(parseCall(request, "write", { ...menu, hidden: ["device_act"] }), undefined);
  for (const patch of [
    { taskId: "other" },
    { turnId: "other" },
    { allow: true },
    { operation: { action: "shell" } },
    { operation: { action: "tap", x: -1, y: 0 } },
  ])
    assert.equal(
      parseCall({ ...request, arguments: { ...args, ...patch } }, "write", menu),
      undefined,
    );
  assert.equal(
    parseCall(
      { name: "device_close", arguments: { sessionId: "id", powerOff: true } },
      "write",
      menu,
    ),
    undefined,
  );
});
test("手机截图是图片块，失败时不返回截图、设备内容或原始错误", () => {
  const result = { untrusted: "secret", jpeg: "eA==" };
  assert.match(JSON.stringify(deviceContent(result)), /image\/jpeg/);
  assert.doesNotMatch(JSON.stringify(deviceContent({ ...result, error: "taken" })), /secret|eA==/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionScope } from "../../agents/src/vendors/instance.ts";

const original = "a".repeat(64);
const other = "b".repeat(64);
const cliSession = "session:one";

test("同账号登录过期后重新登录，继续使用厂商原会话", () => {
  const saved = sessionScope("codex", "initial", original).wrap(cliSession);
  const restored = sessionScope("codex", "again", original);
  assert.equal(restored.unwrap(saved), cliSession);
});

test("账号改变、身份未知、明确退出后仅接受当次确认，不跨实例或重用旧确认", () => {
  const saved = sessionScope("codex", "initial", original).wrap(cliSession);
  for (const current of [
    sessionScope("codex", "again", other),
    sessionScope("codex", "again"),
    sessionScope("codex", "again", original, "logout"),
  ]) {
    assert.throws(() => current.unwrap(saved), /account_changed/);
    const approval = current.challenge(saved);
    assert.ok(approval);
    assert.equal(current.unwrap(saved, approval), cliSession);
    assert.throws(
      () => sessionScope("codex", "later", other).unwrap(saved, approval),
      /account_changed/,
    );
    assert.throws(
      () => sessionScope("claude", "again", other).unwrap(saved, approval),
      /session_lost/,
    );
  }
});

test("旧版未标记的会话升级后可续用，换过登录则先确认", () => {
  assert.equal(sessionScope("codex").unwrap(cliSession), cliSession);
  const now = sessionScope("codex", "again");
  assert.throws(() => now.unwrap(cliSession), /account_changed/);
  assert.equal(now.unwrap(cliSession, now.challenge(cliSession)), cliSession);
});

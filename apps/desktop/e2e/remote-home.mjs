// Exercise the actual desktop bundle through one phone viewport and the loopback household fixture.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { parseRemoteInvite } from "@olivercode/contracts";
import { chromium } from "@playwright/test";
import { household } from "../../../packages/remote/test/household.ts";

test("家庭 HTTP 无 Web Crypto：配对、看任务、同意后掉线、查回执、撤销", async (t) => {
  const dir = join(import.meta.dirname, "../dist/remote-web");
  const { host, f, config, origin, start } = await household(t, dir);
  let browser;
  try {
    const invitation = await start();
    const pin = parseRemoteInvite(new URL(invitation).hash);
    assert.ok(pin?.fingerprint);
    browser = await chromium.launch({ channel: process.env.OC_BROWSER });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    page.setDefaultTimeout(5500);
    await page.addInitScript(() => {
      Reflect.deleteProperty(Crypto.prototype, "subtle");
      Reflect.deleteProperty(Crypto.prototype, "randomUUID");
    });
    const issues = [];
    page.on("pageerror", () => issues.push("页面脚本出错"));
    page.on("console", (message) => {
      if (message.text().includes(pin.code)) issues.push("控制台包含配对码");
    });
    const clean = (value) =>
      ![
        pin.code,
        pin.hostId,
        "核对进度",
        "git status",
        "optionId",
        "taskId",
        "allow_once",
        "commandId",
      ].some((s) => value.includes(s));
    await page.route("**/*", (route) => {
      const req = route.request();
      if (!clean(req.url()) || !clean(req.postData() ?? "") || !clean(req.headers().referer ?? ""))
        issues.push("请求泄漏明文");
      return new URL(req.url()).origin === origin ? route.continue() : route.abort();
    });
    const responses = [];
    page.on("response", (response) => {
      if (response.request().method() === "POST")
        responses.push(
          response.text().then(
            (body) => {
              if (!clean(body)) issues.push("回复泄漏明文");
            },
            () => {},
          ),
        );
    });
    await page.goto(invitation).catch(() => assert.fail("无法打开家庭配对页"));
    assert.equal(
      await page.evaluate(() => !crypto.subtle && !crypto.randomUUID && !!crypto.getRandomValues),
      true,
    );
    await page.getByText("请在电脑上核对数字", { exact: false }).waitFor();
    assert.ok(page.url() === `${origin}/`);
    const history = await page.context().newCDPSession(page);
    const navigation = await history.send("Page.getNavigationHistory");
    assert.ok(navigation.entries.every((entry) => !entry.url.includes(pin.code)));
    await history.detach();
    const claim = (await host.status({})).pending;
    assert.ok(claim);
    assert.ok((await page.locator("h2").textContent()).replaceAll(" ", "") === claim.digits);
    const title = page.getByText("核对进度");
    assert.equal(await title.count(), 0);
    await host.decide({
      requestId: claim.requestId,
      allow: true,
      permissions: ["progress", "details", "respond"],
    });
    await title.waitFor();
    const engine = f.backend.engine;
    let approvals = 0;
    const normal = engine.request;
    engine.request = async (command) => {
      const result = await normal(command);
      // Lose the reply after the simulated engine committed the decision.
      if (command.type === "approve") {
        approvals++;
        await host.disable({});
      }
      return result;
    };
    await title.click();
    await page.getByText("git status", { exact: true }).waitFor();
    await page.getByRole("button", { name: "这次允许" }).click();
    await page.getByText("已离线", { exact: false }).first().waitFor();
    // Reload with the persisted pending write. Only the receipt may be looked up.

    assert.equal(f.receipts.size, 1);
    assert.equal(f.approval.status, "answered");
    const again = await host.plan(config);
    assert.equal(again.confirmation, undefined);
    await host.enable({ planId: again.planId });
    await page.reload();
    await title.waitFor();
    await page.getByText("已经生效", { exact: true }).waitFor();
    assert.equal(f.receipts.size, 1);
    assert.equal(approvals, 1);
    const paired = (await host.status({})).devices;
    assert.equal(paired.length, 1);
    await host.revoke({ deviceId: paired[0].deviceId });
    await title.waitFor({ state: "detached" });
    await page.reload();
    await page.getByText("连接已失效", { exact: false }).waitFor();
    assert.equal(await title.count(), 0);
    await Promise.all(responses);
    assert.ok(responses.length > 10);
    assert.deepEqual(issues, []);
  } finally {
    await browser?.close();
  }
});

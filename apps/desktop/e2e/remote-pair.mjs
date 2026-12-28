// Run against the host-only build, using one clean, loopback-only browser page.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { createRemote } from "@olivercode/remote";
import { chromium } from "@playwright/test";
import { fixture } from "../../../packages/remote/test/fixture.ts";

async function availablePort() {
  const socket = createServer();
  await new Promise((resolve, reject) =>
    socket.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

test("手机入口清掉配对片段，等电脑确认，刷新复用钥匙，撤销后重新配对", async (t) => {
  const f = fixture(t);
  const service = createRemote({
    ...f.backend,
    webDir: join(import.meta.dirname, "../dist/remote-web"),
    dataDir: f.dir,
    machine: { interfaces: async () => [], start: () => assert.fail(), read: () => assert.fail() },
  });
  const host = service.handlers;
  let browser;
  try {
    const { planId, origin } = await host.plan({ mode: "local", port: await availablePort() });
    await host.enable({ planId });
    browser = await chromium.launch({ channel: process.env.OC_BROWSER });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    const errors = [];
    const invite = await host.invite({});
    const code = new URL(invite.url).hash.split(".").at(-1);
    assert.ok(code);
    page.on("pageerror", () => errors.push("页面脚本出错"));
    page.on("console", (message) => {
      if (message.text().includes(code)) errors.push("控制台包含配对码");
    });
    await page.route("**/*", (route) => {
      const request = route.request();
      if (request.url().includes(code) || request.headers().referer?.includes(code))
        errors.push("配对码出现在请求网址或来源里");
      return new URL(request.url()).origin === origin ? route.continue() : route.abort();
    });
    page.setDefaultTimeout(6000);
    await page.goto(invite.url).catch(() => assert.fail("无法打开回环配对页"));
    await page.getByText("请在电脑上核对数字", { exact: false }).waitFor();
    const pending = (await host.status({})).pending;
    assert.ok(pending);
    assert.ok((await page.locator("h2").textContent()).replaceAll(" ", "") === pending.digits);
    assert.ok(page.url() === `${origin}/`);
    const history = await page.context().newCDPSession(page);
    const navigation = await history.send("Page.getNavigationHistory");
    assert.ok(navigation.entries.every((entry) => !entry.url.includes(code)));
    await history.detach();
    const title = page.getByText("核对进度");
    assert.equal(await title.count(), 0);
    await host.decide({ requestId: pending.requestId, allow: true, permissions: ["progress"] });
    await title.waitFor();
    await title.click();
    await page.getByText("这台设备只能看进度", { exact: false }).waitFor();
    assert.equal(await page.getByText("git status").count(), 0);
    assert.equal(await page.getByRole("button", { name: "这次允许" }).count(), 0);
    await page.getByRole("button", { name: "返回" }).click();
    await title.waitFor();
    await page.reload();
    await title.waitFor();
    const devices = (await host.status({})).devices;
    assert.equal(devices.length, 1);
    await host.revoke({ deviceId: devices[0].deviceId });
    await title.waitFor({ state: "detached" });
    await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
    await page.reload();
    await page.getByText("连接已失效", { exact: false }).waitFor();
    assert.equal(await title.count(), 0);
    const next = await host.invite({});
    const input = page.getByLabel("粘贴新的配对链接");
    const paste = (value) =>
      input.evaluate((field, url) => {
        const data = new DataTransfer();
        data.setData("text/plain", url);
        field.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: data }));
      }, value);
    await paste(next.url.replace(origin, "https://example.invalid"));
    await page.getByRole("alert").waitFor();
    assert.equal((await host.status({})).pending, undefined);
    await paste(next.url);
    await page.getByText("请在电脑上核对数字", { exact: false }).waitFor();
    assert.ok(page.url() === `${origin}/`);
    const nextClaim = (await host.status({})).pending;
    assert.ok(nextClaim);
    await host.decide({ requestId: nextClaim.requestId, allow: false, permissions: [] });
    await page.getByText("电脑拒绝了连接", { exact: false }).waitFor();
    await page.addInitScript(() => {
      const now = Date.now;
      Date.now = () => now() + 600000;
    });
    await page.reload();
    await page.getByText("两台设备的时间相差", { exact: false }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await service.close();
  }
});

// One clean Chrome page. Only this temporary test build exposes the already
// authenticated client's operations. No test entry point ships in the app.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseRemoteInvite } from "@olivercode/contracts";
import { chromium } from "@playwright/test";
import { build } from "vite";
import { household } from "../../../packages/remote/test/household.ts";

async function fixturePage(outDir) {
  await build({
    root: join(import.meta.dirname, "../../../packages/remote/web"),
    configFile: false,
    logLevel: "error",
    plugins: [
      {
        name: "test-phone-actions",
        enforce: "pre",
        transform(source, id) {
          if (!id.endsWith("/remote/web/client.ts")) return;
          const point = "  let cursor:";
          assert.ok(source.includes(point));
          const action = "  window.testPhone = {request: client.request,remoteUUID};";
          return {
            code: `import {remoteUUID} from "@olivercode/contracts";\n${source.replace(point, `${action}\n${point}`)}`,
            map: null,
          };
        },
      },
    ],
    build: { outDir, emptyOutDir: true, target: "es2022" },
  });
}
test("家庭 HTTP 无 Web Crypto：配对、看任务、同意后掉线、查回执、撤销", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oc-phone-test-"));
  t.after(() => rm(dir, { force: true, recursive: true, maxRetries: 3 }));
  await fixturePage(dir);
  const { host, service, f, config, origin, start } = await household(t, dir);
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
    const normal = engine.request;
    engine.request = async (command) => {
      const result = await normal(command);
      // Lose the reply after the simulated engine committed the decision.
      if (command.type === "approve") await host.disable({});
      return result;
    };
    const commandId = await page.evaluate(async () => {
      const { request, remoteUUID } = window.testPhone;
      const {
        tasks: [task],
      } = await request({ type: "tasks" });
      const { entries } = await request({ type: "conversation", taskId: task.taskId });
      const card = entries.find((e) => e.kind === "approval");
      const selected = card.options.find((o) => o.kind === "allow_once");
      const id = remoteUUID();
      try {
        await request({
          type: "approve",
          taskId: task.taskId,
          turnId: task.turnId,
          requestId: card.requestId,
          optionId: selected.optionId,
          commandId: id,
        });
        return null;
      } catch {
        return id;
      }
    });
    assert.ok(commandId);
    assert.equal(f.receipts.size, 1);
    assert.equal(f.approval.status, "answered");
    const again = await host.plan(config);
    assert.equal(again.confirmation, undefined);
    await host.enable({ planId: again.planId });
    await page.reload();
    await title.waitFor();
    const receipt = await page.evaluate(
      (id) => window.testPhone.request({ type: "receipt", commandId: id }),
      commandId,
    );
    assert.equal(receipt.status, "done");
    assert.equal(f.receipts.size, 1);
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
    await service.close();
  }
});

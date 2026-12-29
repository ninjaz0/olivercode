// Run with node apps/desktop/e2e/devices.mjs [chrome]. Only the web mock is served.
// Set OLIVERCODE_SCREENSHOTS to an output directory to keep the twelve views.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const out = process.env.OLIVERCODE_SCREENSHOTS;
if (out) await mkdir(out, { recursive: true });
const server = await createServer({
  root: join(import.meta.dirname, "../../ui"),
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0 },
});
let browser;
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  const errors = [];
  browser = await chromium.launch({ channel: process.argv[2], headless: true });
  const p = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(10000);
  p.on("pageerror", (e) => errors.push(e.message));
  await p.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(base).origin) return route.abort();
    if (url.pathname === "/favicon.ico") return route.fulfill({ status: 204 });
    return route.continue();
  });
  const shot = async (name) => {
    await p.waitForTimeout(320);
    const panel = p.locator(".device-panel");
    if (await panel.count()) {
      assert.ok(
        await panel.evaluate(
          (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
        ),
        name,
      );
    }
    if (out) await p.screenshot({ path: join(out, `${name}.png`), animations: "disabled" });
  };
  const btn = (name) => p.getByRole("button", { name, exact: true });
  const load = async (mode = "android", theme = "light", scene = "tdev") => {
    await p.goto(
      base +
        "?scene=" +
        scene +
        "&devices=" +
        mode +
        "&os=" +
        (mode === "ios" ? "mac" : "win") +
        "&theme=" +
        theme +
        "&still",
    );
    if (scene === "tdev" && mode !== "empty") await p.locator(".device-holder img").waitFor();
  };
  await load("android", "light", "done");
  await btn("手机").first().click();
  const img = p.locator(".device-holder img");
  await img.waitFor();
  await shot("01-安卓-浅色-1440");
  const frame = p.locator(".device-holder .phs");
  const box = await frame.boundingBox();
  await frame.click({ position: { x: box.width * 0.48, y: box.height * 0.64 } });
  await btn("输入文字").click();
  await p.getByRole("textbox", { name: "输入文字" }).fill("Chen");
  await btn("输入").click();
  await p.waitForFunction(() => !document.querySelector(".device-form"));
  await p.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.68);
  await p.mouse.down();
  await p.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.37, { steps: 8 });
  await p.mouse.up();
  await frame.click({ position: { x: box.width * 0.5, y: box.height * 0.75 } });
  await p.waitForTimeout(250);
  await btn("截图放进输入框").click();
  await p.getByText("手机截图已放进输入框").waitFor();
  await shot("02-安卓-输入与截图");
  await btn("更多操作").click();
  await btn("读屏标签").click();
  await p.locator("pre.device-output").getByText("确认预约", { exact: false }).waitFor();
  await p.keyboard.press("Escape");
  await btn("转一下").click();
  await p.waitForFunction(() => {
    const el = document.querySelector(".device-holder img");
    return el && el.width > el.height;
  });
  await btn("选择手机").click();
  await p.getByRole("button", { name: /Pixel Fold/ }).click();
  await btn("更多操作").click();
  await btn("折叠").click();
  await btn("浮动窗口").click();
  await p.getByRole("button", { name: /改动/, pressed: true }).first().waitFor();
  await shot("03-安卓-第二台浮窗");
  await p.getByRole("button", { name: "文件", exact: true }).first().click();
  await btn("放回右侧").waitFor();
  await btn("放回右侧").click();
  await btn("选择手机").click();
  await btn("关画面，保留设备").click();
  await img.waitFor();
  await p.setViewportSize({ width: 1120, height: 660 });
  await load("android", "dark");
  await shot("04-安卓-深色-1120");
  await load("empty", "light");
  await p
    .getByText("还没创建虚拟机")
    .or(p.getByText(/缺少 Android SDK/))
    .waitFor();
  await shot("05-缺少工具");
  await p.setViewportSize({ width: 1920, height: 1080 });
  await load("ios", "dark");
  await btn("深色").click();
  await btn("字大一点").click();
  await btn("标准字号").waitFor();
  assert.equal(await btn("返回").count(), 0);
  await shot("06-苹果-大字号-1920");
  await btn("模拟通知").click();
  await p.getByRole("textbox", { name: "测试应用标识" }).fill("com.example.test");
  await p.getByRole("textbox", { name: "通知内容" }).fill("预约成功");
  await btn("应用").click();
  const saved = await img.getAttribute("src");
  await btn("截图放进输入框").click();
  await p.getByText("手机截图已放进输入框").waitFor();
  await btn("选择手机").click();
  await btn("关画面，保留设备").click();
  await img.waitFor({ state: "hidden" });
  await btn("重新连接").click();
  await img.waitFor();
  assert.ok(saved && saved === (await img.getAttribute("src")));
  await p.setViewportSize({ width: 1440, height: 900 });
  for (const mode of ["usb", "low"]) {
    await load(mode, "light");
    await btn("选择手机").click();
    await btn("连真手机").click();
    if (mode === "usb") await shot("07-真机-选择设备");
    await p.getByRole("button", { name: /Pixel 8/ }).click();
    if (mode === "usb") {
      await p.getByText(/68%/).waitFor();
      await shot("08-真机-电量");
    } else {
      await p.getByText(/电量不超过/).waitFor();
      await shot("09-真机-低电量停测");
    }
  }
  await load("android", "dark");
  await btn("选择手机").click();
  await btn("手机设置").click();
  await btn("检查工具版本").waitFor();
  await shot("10-手机设置");
  await p.locator(".settings-search input").fill("Xcode");
  await btn("检查工具版本").click();
  await p.getByText("Platform-Tools", { exact: true }).waitFor();
  await load("ask", "light");
  await btn("允许本轮").waitFor();
  await shot("11-允许模拟器");
  await btn("这个任务里允许").click();
  await btn("我来接手").waitFor();
  await shot("12-任务接手");
  await btn("我来接手").click();
  await btn("我来接手").waitFor({ state: "hidden" });
  assert.equal(await p.getByRole("checkbox", { name: "AI 可以用" }).isChecked(), false);
  assert.deepEqual(errors, []);

  console.log("手机场景通过");
} finally {
  await browser?.close();
  await server.close();
}

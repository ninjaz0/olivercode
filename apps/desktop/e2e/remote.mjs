// After building the UI, run node apps/desktop/e2e/remote.mjs [chrome] against the browser fixture.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { preview } from "vite";

const root = join(import.meta.dirname, "../../..");
const dir = join(root, "design/shots/线25");
await mkdir(dir, { recursive: true });
const server = await preview({
  root: join(root, "apps/ui"),
  configFile: false,
  preview: { host: "127.0.0.1", port: 0 },
});
const origin = server.resolvedUrls.local[0];
let browser;
try {
  browser = await chromium.launch({ channel: process.argv[2] });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(5500);
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === new URL(origin).origin
      ? route.continue()
      : route.abort(),
  );
  const button = (name) => page.getByRole("button", { name, exact: true });
  const toggle = (name) => page.getByRole("switch", { name, exact: true });
  const shot = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(270);
    await page.screenshot({ path: join(dir, `${name}.png`) });
  };
  await page.goto(`${origin}?scene=s_remote&theme=light&still&scan`);
  const enable = toggle("允许设备连接");
  await enable.waitFor();
  assert.equal(await enable.getAttribute("aria-checked"), "false");
  assert.equal(await button("连手机").count(), 0);
  await shot("01-关闭-浅色宽屏");
  await enable.click();
  await page.getByPlaceholder("指向所选地址的域名").fill("home.example.invalid");
  await shot("02-家庭网卡");
  await button("出门也能用").click();
  await button("查看配置").click();
  await page.getByText(/tailscale serve --https/).waitFor();
  await shot("03-私网转发确认");
  await button("开启连接").click();
  await button("连手机").click();
  await page.getByText("用手机扫一扫").waitFor();
  await shot("04-扫码-浅色宽屏");
  await page.getByText("48 21").waitFor();
  assert.equal(await toggle("回答和同意").getAttribute("aria-checked"), "false");
  await toggle("回答和同意").click();
  await shot("05-核对数字");
  await button("允许").click();
  await button("检测").click();
  await button("复制诊断").waitFor();
  await shot("06-设备与检测");
  await page.locator(".remote-host").getByRole("button", { name: "权限", exact: true }).click();
  await toggle("回答和同意").click();
  await button("保存").click();
  await button("断开这部手机").click();
  await button("断开").click();
  await page.getByText("还没有配对的设备").waitFor();
  await enable.click();
  await button("停止连接").click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await enable.click();
  await button("仅本机测试").click();
  await button("开启连接").click();
  await button("仅供本机测试").click();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1120, height: 660 });
  await page.goto(`${origin}?scene=pair&theme=dark&still&scan`);
  await button("连手机").click();
  await page.getByText("用手机扫一扫").waitFor();
  await shot("07-扫码-深色窄屏");
  await page.getByText("48 21").waitFor();
  await toggle("回答和同意").click();
  await shot("08-核对-深色窄屏");
  await button("允许").click();
  await button("断开这部手机").last().click();
  await shot("09-断开确认");
  await button("取消").click();
  await shot("10-设备-深色窄屏");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await button("改名字和图标").click();
  await page.getByPlaceholder("在另一台设备上显示的名字").fill("工作电脑");
  await button("保存").click();
  await page.getByText("工作电脑").waitFor();
  await page.locator(".settings-search input").fill("Tailscale");
  await page.locator(".settings-main button.sr").filter({ hasText: "手机和其他电脑" }).click();
  await enable.waitFor();
  assert.deepEqual(errors, []);
  console.log("手机配对、权限收窄、检测、断开、设置搜索及三种宽度均通过");
} finally {
  await browser?.close();
  await server.close();
}

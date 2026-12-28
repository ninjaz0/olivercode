// Run after the UI build. One temporary browser, one tab. Fulfil local assets from
// the build directory and block everything else, including all model providers.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const requireDesktop = createRequire(
  new URL("../../../apps/desktop/package.json", import.meta.url),
);
const { chromium } = requireDesktop("@playwright/test");
const dist = fileURLToPath(new URL("../../../apps/ui/dist/", import.meta.url));
const output = process.argv[2];
if (output) await mkdir(output, { recursive: true });
const origin = "http://127.0.0.1";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  });
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.log("pageerror", e.message);
  });
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const path = resolve(dist, decodeURIComponent(url.pathname.slice(1)) || "index.html");
    if (url.origin !== origin || !path.startsWith(resolve(dist) + sep)) {
      errors.push(url.origin);
      return route.abort();
    }
    await route.fulfill({ path }).catch(() => route.abort());
  });
  page.setDefaultTimeout(4500);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const status = (name) => page.getByRole("switch", { name, exact: true });
  const input = (name) => page.getByLabel(name, { exact: true });
  const settle = async () => {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(230);
  };
  const shot = async (name) => {
    await settle();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (output)
      await page.screenshot({ path: join(output, `${name}.png`), animations: "disabled" });
  };
  const open = async (scene, theme) => {
    await page.goto(`${origin}/?scene=${scene}&still&theme=${theme}`);
    await page.locator(".win").waitFor();
    await settle();
  };
  const rows = page.locator(".oc-side button.row");
  const find = async (word) => {
    await input("搜索设置").fill(word);
    await settle();
  };
  async function capture(theme, suffix) {
    await open("s_threads", theme);
    await find("截图");
    for (const option of ["允许截取其他窗口", "附上屏幕文字", "截图提示音"]) {
      const control = status(option);
      const checked = await control.getAttribute("aria-checked");
      await control.click();
      await page
        .locator(
          `[aria-label="${option}"][aria-checked="${checked === "true" ? "false" : "true"}"]`,
        )
        .waitFor();
    }
    await button("检查按键").click();
    await page.keyboard.press("Control+Shift+g");
    await page.getByText("已收到截图快捷键。检查时没有截图。").waitFor();
    assert.equal(await page.locator(".oc-window-list").count(), 0);
    await button("Shift").click();
    await button("返回").click();
    await rows.first().waitFor();
    const pick = button("截取其他窗口");
    await pick.click();
    await button("订单详情 · 门店管理").click();
    const img = page.locator(".oc-mask img");
    await img.waitFor();
    await page.waitForFunction(() => document.querySelector(".oc-mask img")?.naturalWidth === 1040);
    assert.match(await input("屏幕文字").inputValue(), /138/);
    const rect = await img.boundingBox();
    const move = (x, y) =>
      page.mouse.move(rect.x + x * rect.width, rect.y + y * rect.height, { steps: 5 });
    await move(0.158, 0.563);
    await page.mouse.down();
    await move(0.412, 0.644);
    await page.mouse.up();
    await page.getByText("已涂黑，原图和识别文字已丢弃。").waitFor();
    assert.equal(await input("屏幕文字").count(), 0);
    await img.evaluate((i) => i.decode());
    const pixels = await img.evaluate((i) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1040;
      canvas.height = 540;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(i, 0, 0);
      return ctx
        .getImageData(179, 312, 180, 28)
        .data.every((c, i) => c === (i % 4 === 3 ? 255 : 0));
    });
    assert.ok(pixels);
    await shot(`窗口截图-${suffix}`);
    await button("放进草稿").click();
    await page.locator(".oc-mask").waitFor({ state: "detached" });
    const picture = page.locator('img[src^="data:image/png"]');
    await picture.first().waitFor({ state: "attached" });
    const before = await picture.first().getAttribute("src");
    const shortcut = await pick.getAttribute("title");
    await page.keyboard.press(/⌘|Command|Cmd/.test(shortcut) ? "Meta+Shift+g" : "Control+Shift+g");
    await button("订单详情 · 门店管理").waitFor();
    await page.keyboard.press("Escape");
    await button("订单详情 · 门店管理").waitFor({ state: "detached" });
    await page.keyboard.press("Shift");
    await page.keyboard.press("Shift");
    await button("订单详情 · 门店管理").click();
    await button("取消").last().click();
    assert.equal(await picture.first().getAttribute("src"), before);
    assert.ok(!(await page.locator("body").innerText()).includes("138 0000"));
    console.log(suffix, "capture OK", shortcut);
  }
  async function writing(theme, suffix) {
    await open("s_threads", theme);
    await find("文案");
    await button("添加文案服务").click();
    await page.getByRole("combobox", { name: "连接方式" }).selectOption("compatible");
    await input("服务名称").fill("本机小助手");
    await input("服务地址").fill("http://127.0.0.1:11434/v1");
    await button("刷新模型").click();
    await page.getByText("模型在服务列表中").waitFor();
    await shot(`文案服务-${suffix}`);
    await button("保存").click();
    await status("启用服务 本机小助手").waitFor();
    await page.getByRole("button", { name: /^任务标题，/ }).click();
    await button("本机小助手 · local-mini").click();
    await button("任务标题，本机小助手 · local-mini").waitFor();
    await button("怎样起任务标题").click();
    await input("起标题的要求").fill("用动词开头，保留产品名。");
    await page.getByRole("combobox", { name: "适用项目" }).selectOption({ index: 1 });
    await input("起标题的要求").fill("保留门店名称，控制在十五字内。");
    await button("保存").click();
    await button("怎样起任务标题").click();
    assert.match(await input("起标题的要求").inputValue(), /动词/);
    await page.getByRole("combobox", { name: "适用项目" }).selectOption({ index: 1 });
    assert.match(await input("起标题的要求").inputValue(), /门店/);
    await button("取消").last().click();
    await button("返回").click();
    await rows.nth(1).waitFor();
    const titles = async () =>
      rows.evaluateAll((nodes) =>
        Object.fromEntries(
          nodes.slice(0, 2).map((n) => [n.dataset.task, n.querySelector("span.el[title]").title]),
        ),
      );
    const before = await titles();
    await rows.first().click({ modifiers: ["ControlOrMeta"] });
    await rows.nth(1).click();
    await rows.first().click({ button: "right" });
    await page.getByText("让 AI 重新起标题", { exact: true }).click();
    await page.getByText("已更新 2 个标题", { exact: true }).waitFor();
    assert.equal(
      Object.entries(await titles()).filter(([id, s]) => s.startsWith("优化") && before[id] !== s)
        .length,
      2,
    );
    await button("撤销").click();
    await page.getByText("已撤销", { exact: true }).waitFor();
    assert.deepEqual(await titles(), before);
    console.log(suffix, "writing OK");
  }
  async function drawings(theme, suffix) {
    await open("html&brief", theme);
    const cards = page.locator(".oc-visual");
    await cards.nth(3).waitFor({ state: "attached" });
    assert.equal(await cards.count(), 4);
    for (let i = 0; i < 4; i++) {
      const card = cards.nth(i);
      await card.scrollIntoViewIfNeeded();
      await card.locator("canvas").evaluate((c) => c.scrollIntoView({ block: "center" }));
      if (i === 0) await shot(`销量折线-${suffix}`);
      const download = page.waitForEvent("download");
      await card.getByRole("button", { name: i === 3 ? "保存预览图" : "存成图片" }).click();
      const file = await download;
      const data = await readFile(await file.path());
      assert.equal(data.readUInt32BE(0), 0x89504e47);
      assert.ok(
        data.length > 2000 && data.readUInt32BE(16) <= 4096 && data.readUInt32BE(20) <= 4096,
      );
      await file.delete();
      await card.getByRole("button", { name: i === 3 ? "打开简报" : "打开互动图" }).click();
      const viewer = page.locator(".oc-visual-frame");
      assert.equal(await viewer.getAttribute("sandbox"), "");
      const frame = viewer.contentFrame();
      await frame
        .locator(["svg polyline", ".pie .disc", ".flow .step", ".report .card"][i])
        .first()
        .waitFor({ state: "attached" });
      assert.equal(await frame.locator("script,img,a,iframe,object,link,form").count(), 0);
      if (i === 3) {
        await shot(`一周简报-${suffix}`);
        await frame.locator("summary").click();
        await frame.locator("details[open] td").first().waitFor();
        await frame.getByText("744 杯").waitFor();
      }
      await page
        .locator(".shade.dim")
        .last()
        .click({ position: { x: 8, y: 8 } });
      await viewer.waitFor({ state: "detached" });
    }
    console.log(suffix, "drawings OK");
  }
  try {
    for (const [width, height] of [
      [1440, 900],
      [1120, 660],
      [1920, 1080],
    ]) {
      await page.setViewportSize({ width, height });
      for (const theme of ["light", "dark"]) {
        const suffix = `${theme === "dark" ? "深" : "浅"}-${width}`;
        await capture(theme, suffix);
        await writing(theme, suffix);
        await drawings(theme, suffix);
      }
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error((await page.locator("body").innerText()).slice(-650));
    console.error(
      await page.locator("button,[role=switch]").evaluateAll((ls) =>
        ls
          .filter((l) => l.getBoundingClientRect().height)
          .map((l) => l.ariaLabel || l.textContent.trim())
          .filter(Boolean)
          .slice(-30),
      ),
    );
    throw error;
  }
} finally {
  await browser.close();
}

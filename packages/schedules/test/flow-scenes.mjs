// Run after the UI build. One temporary browser, one tab. Fulfil local assets from
// the build directory and block everything else, including all model providers.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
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
  const cards = page.locator(".fl-card");
  const panel = page.locator(".fl-sheet");
  const wait = page.locator(".oc-wait");
  const close = async () => {
    await panel.getByRole("button", { name: "关闭", exact: true }).click();
    await panel.waitFor({ state: "detached" });
  };
  await open("flow", "light");
  await cards.first().waitFor();
  assert.equal(await cards.count(), 4);
  await shot("01-工作流-浅色");
  await wait.click();
  await page.locator("button.row").filter({ hasText: "处理新工单" }).click();
  await button("继续").waitFor();
  await shot("02-等你核对");
  await input("回答").fill("已核对。");
  await button("继续").click();
  await button("继续").waitFor({ state: "detached" });
  await close();
  assert.equal(await cards.first().getByText("查看").count(), 0);

  await button("改工作流").nth(2).click();
  const steps = panel.locator("button[draggable=true]");
  await steps.first().click();
  await input("要 AI 做什么").fill("汇总昨天的订单，用收款记录核对每笔金额。");
  await shot("03-改步骤");
  await steps.nth(1).click();
  const choice = panel.getByRole("group", { name: "等于" });
  await choice.getByText("否").click();
  await choice.getByText("是").click();
  await input("工作流名称").scrollIntoViewIfNeeded();
  await shot("11-按结果选择");
  await button("存好").click();
  await panel.waitFor({ state: "detached" });
  await cards.nth(2).getByText("先试一次").click();
  await input("回答").waitFor();
  await panel.getByText(/订单合计 1,326 元/).waitFor();
  await page.getByText("存好了", { exact: true }).waitFor({ state: "hidden" });
  await shot("04-订单核对");
  await button("继续").click();
  await button("继续").waitFor({ state: "detached" });
  await close();

  await button("改工作流").last().click();
  await steps.first().dragTo(steps.nth(1));
  assert.match(await steps.first().innerText(), /比较单价/);
  await button("上移").nth(1).click();
  assert.match(await steps.first().innerText(), /读取报价单/);
  await button("编辑 JSON").click();
  const raw = input("编辑 JSON");
  const old = JSON.parse(await raw.inputValue());
  await raw.fill(JSON.stringify({ ...old, version: 2 }));
  await button("存好").click();
  await panel.locator('[role="alert"]').waitFor();
  await raw.fill(JSON.stringify(old));
  await button("回到步骤").click();
  await button("存好").click();
  await panel.waitFor({ state: "detached" });
  await button("运行记录").last().click();
  await panel.locator("button.sr").first().click();
  await button("从这一步再来").waitFor();
  await shot("05-第三步失败");
  await button("从这一步再来").click();
  await button("从这一步再来").last().click();
  await page.getByText("从这里重新做？").waitFor({ state: "detached" });
  await panel.getByText("做完了", { exact: false }).first().waitFor();
  await close();

  await page.setViewportSize({ width: 1120, height: 660 });
  await open("flow", "light");
  await cards.first().waitFor();
  await shot("12-工作流-浅色窄窗");
  await button("写一个工作流").click();
  await input("工作流名称").fill("核对库存");
  await input("步骤名称").fill("核对门店库存");
  await input("要 AI 做什么").fill("把即将用完的原料列给我。");
  await button("存好").click();
  await cards.first().getByText("核对库存", { exact: true }).waitFor();
  await cards.first().getByText("先试一次").click();
  await panel.getByText("核对门店库存", { exact: true }).waitFor();
  await close();
  await open("flow", "dark");
  await shot("06-工作流-深色窄窗");
  await open("jobhk", "dark");
  const address = page.getByRole("textbox", { name: "本机网址" });
  const before = await address.inputValue();
  assert.ok(before.startsWith("http://127.0.0.1:"));
  await shot("07-本机收件");
  await button("换一个").click();
  await settle();
  assert.notEqual(await address.inputValue(), before);
  await input("共享密钥").fill("simulation");
  await button("存好").click();
  await settle();
  assert.equal(await input("共享密钥").inputValue(), "");
  await close();
  await button("改工作流").nth(1).click();
  await shot("08-收件条件");
  await button("取消").click();

  await page.setViewportSize({ width: 1920, height: 1080 });
  await open("flow", "dark");
  await shot("09-工作流-深色宽窗");
  await open("s_threads", "light");
  await input("搜索设置").fill("工作流");
  const enabled = page.getByRole("switch", { name: "启用工作流", exact: true });
  await enabled.waitFor();
  await enabled.click();
  await page.locator('[aria-label="启用工作流"][aria-checked="false"]').waitFor();
  await shot("10-设置搜索");
  assert.deepEqual(errors, []);
  console.log("工作流界面走查通过");
} finally {
  await browser.close();
}

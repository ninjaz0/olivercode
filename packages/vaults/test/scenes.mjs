// Run after the UI build. Route every request to local files, on one page.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = createRequire(new URL("../../../apps/desktop/package.json", import.meta.url));
const { chromium } = desktop("@playwright/test");
const root = fileURLToPath(new URL("../../../apps/ui/dist", import.meta.url));
const shots = process.argv[2];
const browser = await chromium.launch({ channel: process.argv[3] });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const origin = "http://127.0.0.1";
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const path = resolve(root, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
    if (url.origin !== origin || !path.startsWith(root + sep)) return route.abort();
    return route.fulfill({ path });
  });
  async function open(scene, theme = "light", width = 1440, height = 900) {
    await page.setViewportSize({ width, height });
    await page.goto(`${origin}/?scene=${scene}&theme=${theme}&still`);
    await page.locator(".win").waitFor();
    if (scene.startsWith("s_vaults"))
      await page.locator(".settings-side [aria-current]").scrollIntoViewIfNeeded();
  }
  const button = (name, where = page) => where.getByRole("button", { name, exact: true });
  const click = (name, where) => button(name, where).click();
  const dialog = page.getByRole("dialog");
  const composer = page.locator(".oc-composer textarea").first();
  const card = page.locator(".oc-secret");
  const secret = card.locator("input");
  async function shot(name) {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`), animations: "disabled" });
  }
  async function paste(value) {
    await composer.focus();
    await composer.evaluate((el, text) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      const event = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      });
      el.dispatchEvent(event);
      if (!event.defaultPrevented) throw new Error("not intercepted");
    }, value);
  }
  await open("s_vaults&emptyVaults");
  const search = page.locator(".settings-search input");
  await search.fill("密码");
  await click("添加密码管家");
  await dialog.getByLabel("名字").fill("工作");
  await dialog.getByLabel("账号简称或登录域名").fill("team");
  await click("保存", dialog);
  await search.fill("");
  await click("检查");
  await page.getByText("可用", { exact: true }).waitFor();
  await click("改名");
  await dialog.getByLabel("名字").fill("团队");
  await click("保存", dialog);
  await page.getByText("团队", { exact: true }).waitFor();
  await click("添加常用密钥");
  await dialog.getByRole("searchbox").fill("测试环境");
  await dialog.locator(".sr").filter({ hasText: "短信平台" }).click();
  await dialog.getByLabel("常用名").fill("测试站");
  await click("保存", dialog);
  const saved = page.locator(".sr").filter({ hasText: "测试站" });
  await click("检查", saved);
  await saved.getByText("可用", { exact: true }).waitFor();
  await search.fill("测试站");
  await saved.waitFor();
  await search.fill("");
  await page.getByText("团队", { exact: true }).waitFor();
  await click("添加密码管家");
  await dialog.getByLabel("名字").fill("团队");
  await click("保存", dialog);
  await saved.getByText(/团队 · team · 测试环境/).waitFor();
  await click("移除 测试站", saved);
  await dialog.getByText(/团队 · team · 测试环境/).waitFor();
  await page.keyboard.press("Escape");
  console.log("1 ok");
  await open("s_vaults");
  await button("检查").first().click();
  await button("检查").nth(2).click();
  await shot("01-密码管家-浅宽");
  await click("添加常用密钥");
  await dialog.getByText("短信平台", { exact: true }).first().waitFor();
  await shot("02-选条目-浅宽");
  await page.keyboard.press("Escape");
  await open("secret", "dark", 1120, 660);
  await click("自动填写", card);
  await dialog.getByText(/有同名密钥/).waitFor();
  await shot("03-同名密钥-深窄");
  await dialog.locator(".sr").filter({ hasText: "测试环境" }).click();
  await card.getByText(/测试环境/).waitFor();
  assert.equal(await secret.inputValue(), "");
  await shot("04-确认用途-深窄");
  await click("给它用", card);
  await card.waitFor({ state: "detached" });
  await open("secret&unique");
  await secret.fill("synthetic-value");
  assert.equal(await button("自动填写", card).count(), 0);
  await secret.fill("");
  await click("自动填写", card);
  await card.getByText(/测试环境/).waitFor();
  await click("清除选择", card);
  await click("从密码管家选", card);
  await dialog.locator(".sr").filter({ hasText: "正式环境" }).click();
  await click("选用", dialog);
  await card.getByText(/正式环境/).waitFor();
  await click("不给", card);
  await card.waitFor({ state: "detached" });
  console.log("2 ok");
  await open("secret", "light", 1120, 660);
  await composer.fill("先核对。");
  await composer.press("End");
  const raw = "发布配置\nAPI_KEY=sample-987654\nTOKEN=sample-123456";
  await paste(raw);
  await dialog.getByText(/发现 2 处/).waitFor();
  assert.equal(await composer.inputValue(), "先核对。");
  assert.ok(!(await page.content()).includes("sample-987654"));
  await shot("05-粘贴前确认-浅窄");
  await click("换成代号", dialog);
  const masked = await composer.inputValue();
  assert.match(masked, /^先核对。发布配置\nAPI_KEY=【密钥·[\da-f]+】\nTOKEN=【密钥·[\da-f]+】$/);
  assert.ok(!masked.includes("sample-"));
  await click("粘贴的密钥", card);
  await dialog.locator(".sr").filter({ hasText: "API_KEY" }).click();
  await card.getByText(/第 2 行/).waitFor();
  await click("给它用", card);
  await card.waitFor({ state: "detached" });
  await open("done", "dark");
  const example = "abcd1234".repeat(5);
  await composer.fill("");
  await paste(example);
  await click("取消", dialog);
  assert.equal(await composer.inputValue(), "");
  await paste(example);
  await click("原样粘贴", dialog);
  assert.equal(await composer.inputValue(), example);
  await composer.fill("");
  await paste(`${"x".repeat(34000)}\nTOKEN=sensitive-example`);
  await click("换成代号", dialog);
  await page.locator(".oc-composer .att").first().waitFor();
  assert.ok(!(await page.content()).includes("sensitive-example"));
  await open("s_vaults", "dark");
  await click("移除 工作");
  await dialog.getByText(/2 条常用密钥/).waitFor();
  await shot("06-移除影响-深宽");
  await click("移除", dialog);
  await page.getByText("还没有常用密钥", { exact: true }).waitFor();
  await page.getByText("个人", { exact: true }).waitFor();
  await open("s_vaults&failure=vault", "light", 1920, 1080);
  await button("检查").first().click();
  await page.getByText(/请解锁/).waitFor();
  await click("添加常用密钥");
  await dialog.getByRole("alert").waitFor();
  await click("重试", dialog);
  await dialog.getByRole("alert").waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
  console.log("3 ok");
} finally {
  await browser.close();
}

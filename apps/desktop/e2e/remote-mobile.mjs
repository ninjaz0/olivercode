// One browser page and a loopback host. Run after building @olivercode/remote-web.
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { AgentStatus, Approval, Project } from "@olivercode/contracts";
import { createRemote } from "@olivercode/remote";
import { chromium } from "@playwright/test";
import { fixture } from "../../../packages/remote/test/fixture.ts";

const dist = join(import.meta.dirname, "../../remote-web/dist");
async function port() {
  const socket = createServer();
  await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

test("手机单页：核对文件后同意、断网查回执、草稿和派活、假推送回到原任务、缩权与退出", async (t) => {
  const f = fixture(t);
  const photos = process.env.OC_MOBILE_SHOTS;
  if (photos) mkdirSync(photos, { recursive: true });
  const ids = new Map();
  const now = Date.now();
  const f1 = "整理 11 月的发票";
  const paths = ["发票-0113.pdf", "发票-0208.pdf", "发票-0341.pdf"];
  const task = (id, title, state, extra = {}) => ({
    ...f.task,
    projectDir: join(f.dir, "餐厅网站"),
    taskId: id,
    title,
    state,
    turnId: `turn-${id}`,
    agentId: "claude",
    updatedAt: now - ids.size * 120000,
    ...extra,
  });
  const approval = Approval.parse({
    title: "要删除 3 个文件",
    toolKind: "delete",
    status: "pending",
    requestId: "delete",
    detailsMissing: false,
    command: 'Remove-Item "重复\\*.pdf"',
    paths,
    options: [
      { optionId: "once", kind: "allow_once", name: "允许" },
      { optionId: "no", kind: "reject_once", name: "不允许" },
    ],
  });
  function set(task, entries = []) {
    ids.set(task.taskId, {
      task,
      entries: entries.map((e, i) => ({
        ...e,
        taskId: task.taskId,
        turnId: task.turnId,
        at: now + i,
        entryId: task.taskId + i,
      })),
    });
  }
  set(task("invoices", f1, "awaiting_approval", { pending: approval.title }), [
    { kind: "message", role: "user", text: "把 11 月的发票按公司分好文件夹，重复的删掉" },
    { kind: "message", role: "assistant", text: "43 张已经按公司分好了。有 3 张是重复下载的。" },
    { kind: "approval", approval },
  ]);
  set(task("slide", "把周报做成演示文稿", "awaiting_answer", { pending: "问你用哪种风格" }), [
    {
      kind: "question",
      question: {
        message: "你想用哪种风格？",
        requestId: "q",
        status: "pending",
        schema: {
          type: "object",
          properties: {
            style: { title: "风格", type: "string", enum: ["简约", "活泼"] },
            note: { title: "补充", type: "string" },
          },
          required: ["style"],
        },
      },
    },
  ]);
  set(task("plan", "给记账加上预算提醒", "completed", { planReady: "entry" }), [
    { kind: "plan", markdown: "先核对本月支出。", steps: [] },
  ]);
  set(
    task("form", "给首页加一个预约表单", "running", {
      agentId: "codex",
      progress: { current: 3, total: 5, label: "第 3 步，写提交和检查" },
    }),
  );
  set(
    task("site", "检查整个网站的错字和坏链接", "running", {
      progress: { current: 2, total: 3, label: "第 2 步，等帮手做完" },
    }),
  );
  set(
    task("tool", "写一个记账小工具", "running", {
      progress: { current: 4, total: 6, label: "第 4 步，按月统计" },
    }),
  );
  set(
    task("prices", "把价目表换成新版", "completed", {
      agentId: "codex",
      summary: { files: 4, additions: 23, deletions: 7 },
    }),
    [
      {
        kind: "message",
        role: "assistant",
        text: "已更新价目表。",
        visual: {
          kind: "bars",
          items: [
            { value: 12, label: "周一" },
            { value: 18, label: "周二" },
          ],
          alt: "按天统计",
          title: "订单",
        },
      },
    ],
  );
  const approveAgain = () =>
    set(task("signal", "核对当前进度", "awaiting_approval", { pending: "查看项目状态" }), [
      { kind: "approval", approval: f.approval },
    ]);
  const calls = [];
  const changes = ["首页.ts", "预约.ts"].map((path) => ({
    kind: "modified",
    path,
    additions: 1,
    deletions: 1,
    binary: false,
  }));
  f.backend.engine.request = async (c) => {
    if (c.type === "groups")
      return {
        type: "groups",
        groups: [{ groupId: "restaurant", name: "预约网站", createdAt: now }],
      };
    if (c.type === "tasks") return { type: "tasks", tasks: [...ids.values()].map((s) => s.task) };
    if (c.type === "conversation")
      return { type: "conversation", ...ids.get(c.taskId), queue: [], turns: [] };
    if (c.type === "projects")
      return {
        type: "projects",
        projects: [
          Project.parse({
            trusted: true,
            projectDir: join(f.dir, "餐厅网站"),
            recoveryPending: false,
          }),
        ],
      };
    if (c.type === "agents")
      return {
        type: "agents",
        agents: ["Codex", "Claude"].map((name, i) => ({
          status: AgentStatus.parse({
            agentId: name.toLowerCase(),
            name,
            installed: true,
            login: "authenticated",
            loginMethods: [],
            models: [],
            capabilities: {
              resume: true,
              steer: true,
              fork: false,
              quota: true,
              logout: false,
              authStatus: true,
            },
          }),
          quota: {
            kind: "known",
            pools: [
              { poolId: "p", meters: [{ meterId: "m", label: "本周", usedPercent: i ? 28 : 62 }] },
            ],
          },
        })),
      };
    if (c.type === "task_changes") return { type: c.type, changes };
    if (c.type === "task_diff")
      return {
        type: c.type,
        change: changes.find((k) => k.path === c.path),
        before: "旧内容",
        after: "新内容",
      };
    calls.push(c);
    const status = { type: "receipt", status: "done", commandId: c.commandId };
    if (c.type === "approve" || c.type === "answer") {
      const record = ids.get(c.taskId);
      record.task.state = "running";
      delete record.task.pending;
      const card = record.entries.at(-1);
      (card.approval ?? card.question).status = "answered";
    }
    if (c.type === "create")
      set(task(c.taskId, c.text, "running", { agentId: c.agentId, updatedAt: Date.now() }), [
        { kind: "message", role: "user", text: c.text },
      ]);
    if (c.type === "stop") ids.get(c.taskId).task.state = "stopped";
    if (c.type === "set_box") ids.get(c.taskId).task.box = c.box;
    f.receipts.set(c.commandId, status);
    return status;
  };
  const img = readFileSync(join(dist, "icon192.png"));
  writeFileSync(join(f.dir, "预约说明.md"), "欢迎预约");
  const deliveries = [];
  const service = createRemote({
    ...f.backend,
    webDir: dist,
    dataDir: f.dir,
    review: (t) =>
      t.taskId === "prices" ? "https://example.invalid/restaurant/pull/3" : undefined,
    reviews: async () => [
      {
        taskId: "prices",
        repo: { name: "菜单" },
        number: 3,
        title: "更新价目表",
        checks: "passed",
        state: "open",
      },
      {
        taskId: "hidden",
        repo: { name: "保密" },
        number: 4,
        title: "不可见",
        checks: "passed",
        state: "closed",
      },
    ],
    picture: async () => img.toString("base64"),
    noticeOptions: {
      deliver: async (packet) => {
        deliveries.push(packet);
        return 201;
      },
    },
    machine: { interfaces: async () => [], start: () => assert.fail(), read: () => assert.fail() },
  });
  const host = service.handlers;
  let browser;
  try {
    const { planId, origin } = await host.plan({ mode: "local", port: await port() });
    await host.enable({ planId });
    browser = await chromium.launch({ channel: process.env.OC_BROWSER });
    const page = await browser.newPage({
      viewport: { width: 375, height: 812 },
      isMobile: true,
      hasTouch: true,
      colorScheme: "light",
    });
    page.setDefaultTimeout(4900);

    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (e) => {
      if (e.type() === "error" && e.text().includes("React")) errors.push(e.text());
    });
    const sub = {
      auth: randomBytes(16).toString("base64url"),
      p256dh: createECDH("prime256v1").generateKeys().toString("base64url"),
    };
    await page.addInitScript((keys) => {
      const fake = {
        endpoint: "https://fcm.googleapis.com/fcm/send/fixture",
        toJSON: () => ({ keys }),
      };
      Notification.requestPermission = async () => "granted";
      PushManager.prototype.getSubscription = async () => null;
      PushManager.prototype.subscribe = async () => fake;
    }, sub);
    let lose;
    let mixedSources = false;
    const decisions = [];
    await page.route("**/*", async (route) => {
      const req = route.request();
      if (new URL(req.url()).origin !== origin) return route.abort();
      if (req.method() === "POST") {
        const { payload } = req.postDataJSON();
        if (mixedSources && payload && JSON.parse(payload).type === "tasks") {
          // The fixture simulates one origin returning a second machine's source tag.
          const response = await route.fetch();
          const data = await response.json();
          const other = data.tasks?.find((t) => t.taskId === "site");
          if (other) other.source = { hostId: "second", name: "书房电脑" };
          return route.fulfill({ response, json: data });
        }
        if (payload && JSON.parse(payload).type === "approve") {
          decisions.push(JSON.parse(payload).commandId);
          if (!lose) return route.continue();
          const drop = lose;
          lose = undefined;
          if (drop === "reply") await route.fetch();
          await page.context().setOffline(true);
          return route.abort();
        }
      }
      return route.continue();
    });
    const click = (name) => page.getByRole("button", { name, exact: true }).first().click();
    const text = (value) => page.getByText(value, { exact: true }).first();
    const shot = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      if (photos)
        await page.screenshot({ path: join(photos, `${name}.png`), animations: "disabled" });
    };
    let requests = 0;
    const off = service.subscribe((e) => {
      if (e.pairing) requests++;
    });
    const invite = await host.invite({});
    const slow = await page.context().newCDPSession(page);
    await slow.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await slow.send("Network.enable");
    await slow.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 40,
      downloadThroughput: 1250000,
      uploadThroughput: 625000,
    });
    const load = Date.now();
    await page.goto(invite.url).catch(() => assert.fail("回环配对失败"));
    await page.locator(".middle h2").waitFor();
    console.log("模拟 4 倍 CPU 降速、10 Mbps、40 ms，从空白页到核对数字", Date.now() - load, "ms");
    await slow.detach();
    assert.equal(page.url(), `${origin}/`);
    const { pending } = await host.status({});
    assert.ok(pending);
    off();
    assert.equal(requests, 1);
    await shot("01-核对数字");
    const start = Date.now();
    await host.decide({
      requestId: pending.requestId,
      allow: true,
      permissions: ["progress", "details", "respond", "compose"],
      ceiling: "edit",
    });
    await text(f1).waitFor();
    console.log("配对获准至列表可见", Date.now() - start, "ms");
    await text("用量").waitFor();
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await shot("02-任务-浅色375");
    await text(f1).click();
    for (const file of paths) await text(file).waitFor();
    await shot("03-逐项看删除");
    const approved = Date.now();
    await click("删除");
    await text("已经生效").waitFor();
    console.log("删除至回执", Date.now() - approved, "ms");
    assert.equal(calls.filter((c) => c.type === "approve").length, 1);
    assert.equal(ids.get("invoices").task.state, "running");
    await click("返回");
    await text("把周报做成演示文稿").click();
    await page.getByLabel("风格", { exact: false }).selectOption("简约");
    await shot("04-表单");
    await click("提交回答");
    await text("已经生效").waitFor();
    assert.equal(calls.at(-1).answer.style, "简约");
    await click("返回");
    approveAgain();
    await click("刷新");
    await text("核对当前进度").click();
    lose = "reply";
    await click("这次允许");
    await page.getByText("已离线", { exact: false }).first().waitFor();
    await shot("05-断网待核对");
    await click("接着说");
    const next = page.getByRole("textbox", { name: "接着说" });
    await next.fill("回来后继续核对");
    await page.context().setOffline(false);
    await text("已经生效").waitFor();
    assert.equal(await next.inputValue(), "回来后继续核对");
    assert.equal(calls.filter((c) => c.type === "approve").length, 2);
    await click("返回");
    f.approval.status = "pending";
    f.approval.requestId = "offline2";
    approveAgain();
    await click("刷新");
    await text("核对当前进度").click();
    lose = "request";
    await click("这次允许");
    await page.getByText("已离线", { exact: false }).first().waitFor();
    await page.context().setOffline(false);
    await text("电脑还没收到，要再点一次。").waitFor();
    await shot("06-未收到");
    assert.equal(calls.filter((c) => c.type === "approve").length, 2);
    await click("这次允许");
    await text("已经生效").waitFor();
    await click("返回");
    assert.equal(decisions.length, 4);
    assert.equal(decisions.at(-2), decisions.at(-1));
    await text("把价目表换成新版").click();
    await text("按天统计").waitFor();
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.emulateMedia({ colorScheme: "dark" });
    await shot("07-平板深色图表");
    await click("改动");
    await text("首页.ts").waitFor();
    await page.locator(".inspect").evaluate((el) => {
      for (const [type, clientX] of [
        ["touchstart", 225],
        ["touchend", 45],
      ]) {
        const finger = new Touch({ identifier: 1, target: el, clientX, clientY: 180 });
        el.dispatchEvent(
          new TouchEvent(type, {
            touches: type === "touchstart" ? [finger] : [],
            changedTouches: [finger],
            bubbles: true,
          }),
        );
      }
    });
    await text("预约.ts").waitFor();
    await shot("08-平板深色改动");
    await click("文件");
    await click("预约说明.md");
    await text("欢迎预约").waitFor();
    await click("网页预览");
    await page.locator(".inspect img").waitFor();
    await page.locator(".inspect .photo").click({ button: "right" });
    await page.getByRole("link", { name: "保存图片" }).waitFor();
    await page.getByRole("dialog").getByRole("button", { name: "返回" }).click();
    await click("对话");
    await page.getByRole("textbox", { name: "接着说" }).fill("信号恢复后再继续");
    await page.context().setOffline(true);
    await page.getByText("已离线", { exact: false }).first().waitFor();
    await page.reload();
    await text("把价目表换成新版").click();
    await text("按天统计").waitFor();
    assert.equal(
      await page.getByRole("textbox", { name: "接着说" }).inputValue(),
      "信号恢复后再继续",
    );
    await shot("09-平板离线草稿");
    await click("返回");
    await click("合并");
    await page.getByText("待合并 · 检查通过", { exact: false }).waitFor();
    assert.equal(await page.getByText("不可见", { exact: false }).count(), 0);
    await shot("14-离线合并请求");
    await click("任务");
    await click("更多操作 · 把价目表换成新版");
    await click("收好");
    await page.getByText("尚未发送 · 收好", { exact: false }).waitFor();
    ids.get("prices").task.sidebarRevision = 1;
    await page.context().setOffline(false);
    await text("电脑上的任务已变化，已放弃离线整理。").waitFor();
    assert.equal(calls.filter((c) => c.type === "set_box").length, 0);
    await click("知道了");
    await page.setViewportSize({ width: 390, height: 844 });
    await shot("10-任务-深色390");
    await click("新任务");
    await page.getByLabel("AI", { exact: true }).selectOption("claude");
    await page.getByLabel("权限", { exact: true }).selectOption("edit");
    assert.equal(await page.getByLabel("权限", { exact: true }).locator("option").count(), 2);
    await page.getByRole("textbox").fill("整理本周的预约");
    await page
      .locator("input[type=file][multiple]")
      .setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: img });
    await page.locator(".thumb img").waitFor();
    await shot("11-新任务选图");
    const asked = Date.now();
    await click("发送");
    await page.locator(".taskLine").getByText("整理本周的预约").waitFor();
    console.log("带图新建至列表", Date.now() - asked, "ms");
    const created = calls.find((c) => c.type === "create");
    assert.equal(created.agentId, "claude");
    assert.equal(created.permission, "edit");
    assert.equal(created.attachments.length, 1);
    await click("设置");
    await page.evaluate(() => {
      Notification.requestPermission = async () => "denied";
    });
    await page.getByRole("switch", { name: "任务提醒" }).click();
    await page.getByText("通知权限已关闭", { exact: false }).waitFor();
    assert.equal(deliveries.length, 0);
    await page.evaluate(() => {
      Notification.requestPermission = async () => "granted";
    });
    await page.getByRole("switch", { name: "任务提醒" }).click();
    await page.locator('[role="switch"][aria-checked="true"]').waitFor();
    await shot("12-主动开提醒");
    const finished = ids.get(created.taskId).task;
    finished.state = "completed";
    for (const fn of f.listeners) fn({ type: "task", task: finished, seq: 10, at: Date.now() });
    for (let i = 0; i < 30 && !deliveries.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(deliveries.length, 1);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(f.dir, "devices.sqlite"), { readOnly: true });
    const locator = db.prepare("SELECT id FROM notice_links WHERE task=?").get(created.taskId).id;
    db.close();
    const worker = page.context().serviceWorkers()[0];
    assert.ok(worker);
    await worker.evaluate(async (id) => {
      let shown;
      self.registration.showNotification = async (_title, data) => {
        shown = data;
      };
      const event = new Event("push");
      const tasks = [];
      Object.assign(event, {
        data: { json: () => ({ body: "有任务做完了", locator: id, event: "test" }) },
        waitUntil: (p) => tasks.push(p),
      });
      self.dispatchEvent(event);
      await Promise.all(tasks);
      if (shown.body !== "有任务做完了") throw new Error("通知不符");
      const click = new Event("notificationclick");
      Object.assign(click, {
        notification: { ...shown, close() {} },
        waitUntil: (p) => tasks.push(p),
      });
      self.dispatchEvent(click);
      await Promise.all(tasks);
    }, locator);
    await page.locator(".detail .me").getByText(created.text).waitFor();
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1024, height: 768 });
    await shot("13-点击提醒回到任务");
    await click("返回");
    await page.getByRole("button", { name: "退出这台设备" }).waitFor();
    await click("任务");
    await page.getByRole("button", { name: "新任务" }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    mixedSources = true;
    for (const taskId of ["form", "site"]) ids.get(taskId).task.groupId = "restaurant";
    set(task("unsafe", "核对缺失的操作", "awaiting_approval"), [
      {
        kind: "approval",
        approval: {
          ...f.approval,
          requestId: "no-details",
          status: "pending",
          detailsMissing: true,
          command: undefined,
        },
      },
    ]);
    set(task("login", "等待登录", "login_required"));
    await click("刷新");
    await page.getByRole("heading", { name: "预约网站" }).waitFor();
    await page.keyboard.press("Control+k");
    await page.getByLabel("电脑", { exact: true }).selectOption("second");
    assert.equal(await page.locator(".taskLine").count(), 1);
    await shot("15-按电脑筛选");
    await click("搜索");
    await text("核对缺失的操作").click();
    await page.getByText("缺少操作详情", { exact: false }).waitFor();
    assert.equal(await page.getByRole("button", { name: "这次允许" }).count(), 0);
    await shot("16-只有拒绝");
    await click("不允许");
    await text("已经生效").waitFor();
    assert.equal(calls.at(-1).optionId, "no");
    await click("返回");
    await text("等待登录").click();
    await page.locator(".detail").getByText("请在电脑上填").first().waitFor();
    assert.equal(await page.getByRole("textbox").count(), 0);
    await click("返回");
    await page.getByRole("button", { name: "刷新" }).waitFor();
    const [device] = (await host.status({})).devices;
    await host.narrow({
      deviceId: device.deviceId,
      revision: device.revision,
      permissions: ["progress"],
    });
    await click("刷新");
    await page.getByRole("button", { name: "新任务" }).waitFor({ state: "detached" });
    assert.equal(await page.getByRole("button", { name: "合并" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "用量" }).count(), 0);
    await click("设置");
    page.once("dialog", (dialog) => dialog.accept());
    await click("退出这台设备");
    await page.getByText("已清除", { exact: false }).waitFor();
    assert.deepEqual(errors, []);
    assert.equal(
      await page.evaluate(async () => {
        const db = await new Promise((resolve) => {
          const r = indexedDB.open("oc-host");
          r.onsuccess = () => resolve(r.result);
        });
        return new Promise((resolve) => {
          const r = db.transaction("records").objectStore("records").count();
          r.onsuccess = () => resolve(r.result);
        });
      }),
      0,
    );
    assert.equal(page.context().pages().length, 1);
  } finally {
    await browser?.close();
    await service.close();
  }
});

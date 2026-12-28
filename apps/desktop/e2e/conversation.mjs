// Run against pnpm dev:ui with node apps/desktop/e2e/conversation.mjs PORT [chrome].
// Load the real React entry and a private copy of the browser fixture. No adapter starts.
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

const port = Number(process.argv[2]);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
const origin = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({ channel: process.argv[3] });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname !== "/src/main.tsx" || url.searchParams.has("ui")) return route.continue();
    return route.fulfill({
      contentType: "text/javascript",
      body: `
   import {createMockClient} from "/src/mock/client.ts";
   const client=window.olivercode=createMockClient();
   const c=client.engine.conversations.get("done");
   c.entries=Array.from({length:10000},(_,i)=>({
    kind:"message",entryId:"e"+i,messageId:"m"+i,at:i,
    turnId:c.task.turnId,taskId:"done",role:i%10 ? "assistant":"user",
    text:i===5001 ? "x".repeat(1048576-12)+"大段末尾" : i===501 ? "旧记录中的测试目标" : "消息 "+i
   }));
   const request=client.engine.request.bind(client.engine);
   window.pages=[];
   client.engine.request=q=>{
    if(q.type==="conversation" && q.taskId==="done") pages.push(q.page);
    return request(q);
   };
   const begin=performance.now();
   const observer=new MutationObserver(()=>{
     if(document.querySelector(".oc-scroll [data-row]")){
       observer.disconnect();
       requestAnimationFrame(()=>requestAnimationFrame(()=>window.elapsed=performance.now()-begin));
     }
   });
   observer.observe(document.body,{childList:true,subtree:true});
   await import("/src/main.tsx?ui");
   `,
    });
  });
  await page.goto(`${origin}/?scene=done&still`);
  await page.waitForFunction(() => window.elapsed > 0);
  const { elapsed, pages } = await page.evaluate(() => ({
    elapsed: window.elapsed,
    pages: window.pages,
  }));
  console.log(`10,000 messages, UI entry to two frames after first row: ${elapsed.toFixed(1)} ms`);
  assert.deepEqual(pages, [{ limit: 60 }]);
  const scroll = page.locator(".oc-scroll");
  const top = () =>
    scroll.evaluate((el) => {
      const y = el.getBoundingClientRect().top;
      const first = [...el.querySelectorAll("[data-row]")].find(
        (row) => row.getBoundingClientRect().bottom > y + 18,
      );
      return [first?.textContent, Math.round(first?.getBoundingClientRect().top - y)];
    });
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          let i = 0;
          const tick = () => (++i < 10 ? requestAnimationFrame(tick) : resolve());
          requestAnimationFrame(tick);
        }),
    );
  await scroll.evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.waitForFunction(() => window.pages.some((p) => p.direction === "before"));
  await settle();
  await scroll.evaluate((el) => {
    el.scrollTop = 900;
  });
  await settle();
  const saved = await top();
  assert.match(saved[0], /^消息 99[0-3]\d$/);
  await page.locator("[data-task=form]").click();
  await page.locator("[data-task=done]").click();
  await page.waitForFunction(() => window.pages.some((p) => p.direction === "around"));
  await settle();
  assert.deepEqual(await top(), saved);
  console.log("After switching tasks", saved);
  await page.keyboard.press("Control+f");
  const input = page.locator(".oc-find input");
  await input.fill("大段末尾");
  await scroll.locator("mark").waitFor();
  assert.equal(await scroll.locator("mark").textContent(), "大段末尾");
  assert.ok((await scroll.innerText()).length < 32768);
  await input.fill("测试目标");
  await scroll.getByText("旧记录中的测试目标").waitFor();
  await settle();
  const match = await top();
  await input.press("Escape");
  await settle();
  await page.evaluate(() => {
    const engine = window.olivercode.engine;
    engine.entry(engine.conversations.get("done"), {
      kind: "message",
      role: "assistant",
      messageId: "new",
      text: "收到新消息",
    });
  });
  await settle();
  assert.deepEqual(await top(), match);
  await page.getByRole("button", { name: "回到最新", exact: true }).click();
  await scroll.getByText("收到新消息").waitFor();
  const timing = await page.evaluate(async () => {
    const engine = window.olivercode.engine,
      c = engine.conversations.get("done");
    const start = performance.now();
    let emitted = 0,
      frames = 0,
      last = start,
      max = 0;
    await new Promise((resolve) => {
      function tick() {
        const now = performance.now();
        frames++;
        max = Math.max(max, now - last);
        last = now;
        while (emitted < Math.min(200, Math.floor((now - start) / 5))) {
          emitted++;
          engine.entry(c, {
            kind: "message",
            role: "assistant",
            messageId: "stream",
            text: emitted === 200 ? "完毕" : "字",
          });
        }
        if (emitted === 200) resolve();
        else requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });
    return { emitted, frames, ms: Math.round(last - start), maxFrameMs: Math.round(max) };
  });
  console.log("Stream", timing);
  await scroll.getByText(`${"字".repeat(199)}完毕`, { exact: true }).waitFor();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { childEnvironment } from "../src/config.ts";

type Fixture = { root: string; data: string; launch(): Promise<ElectronApplication>; page(): Page };

// Use the shipped UI and its browser mock, in a disposable window with no
// preload. Neither this window nor a failed test can request a real device.
async function simulated(
  app: ElectronApplication,
  code: string,
  query: Record<string, string>,
  run: (page: Page) => Promise<void>,
) {
  const opened = app.waitForEvent("window");
  const id = await app.evaluate(
    async ({ BrowserWindow }, { index, query }) => {
      const win = new BrowserWindow({
        show: false,
        width: 1440,
        height: 900,
        webPreferences: {
          partition: `speech-ui-${Date.now()}`,
          sandbox: true,
          contextIsolation: true,
          backgroundThrottling: false,
        },
      });
      const session = win.webContents.session;
      session.setPermissionCheckHandler(() => false);
      session.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
      await win.loadFile(index, { query });
      // A window that was never shown gets no frames on Windows and Linux, and
      // each Playwright click would wait seconds for a stable layout.
      win.showInactive();
      return win.id;
    },
    { index: join(code, "ui", "index.html"), query },
  );
  const page = await opened;
  // CI displays are only 1024 wide, where the window is clamped and the app
  // folds its sidebar away. Fix the layout these tests navigate.
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    expect(await page.evaluate(() => !!window.olivercode)).toBe(false);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const input = (page: Page) => page.locator(".oc-composer textarea");
const spoken = "把首页的标题改成蓝色。";
async function record(page: Page) {
  await button(page, "说话输入").click();
  await expect(page.locator(".oc-listen")).toContainText("模拟录音");
  await expect(page.locator(".oc-partial")).toBeVisible();
}

export function speechTests(code: string, executable: string, fixture: () => Fixture) {
  test.describe("语音", () => {
    test("中文用户和安装路径中实际加载原生库，用合成波形运行人声检测并退出", async () => {
      const { root } = fixture();
      const app = join(root, "安装 目录", "语音 程序");
      const dir = join(root, "模型 数据");
      const native = `sherpa-onnx-${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
      await mkdir(dir, { recursive: true });
      for (const name of ["sherpa-onnx-node", native])
        await cp(join(code, "node_modules", name), join(app, "node_modules", name), {
          recursive: true,
        });
      await cp(join(code, "vad.onnx"), join(dir, "vad.onnx"));
      await expect(readFile(join(code, "model.int8.onnx"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      const script = join(app, "本地 检测.cjs");
      await writeFile(
        script,
        `
        const assert = require("node:assert/strict");
        const native = require("sherpa-onnx-node");
        assert.equal(typeof native.OfflineRecognizer, "function");
        assert.ok(Object.keys(require.cache).some(path => path.endsWith("sherpa-onnx.node")));
        const vad = new native.Vad({
          sileroVad: {
            model: "vad.onnx", threshold: .55, minSilenceDuration: .5,
            minSpeechDuration: .22, windowSize: 512, maxSpeechDuration: 10,
          },
          sampleRate: 16000, numThreads: 1, provider: "cpu", debug: 0,
        }, 20);
        for (let i = 0; i < 100; i++) {
          const samples = Float32Array.from({ length: 512 }, (_, j) =>
            i < 50 ? .2 * Math.sin((i * 512 + j) * 2 * Math.PI * 440 / 16000) : 0);
          vad.acceptWaveform(samples);
        }
        vad.flush();
        assert.ok(vad.isEmpty());
        console.log("vad-ok");
      `,
      );
      const { stdout } = await promisify(execFile)(executable, [script], {
        cwd: dir,
        env: { ...childEnvironment(root), CFFIXED_USER_HOME: root, ELECTRON_RUN_AS_NODE: "1" },
        windowsHide: true,
        timeout: 15000,
        killSignal: "SIGKILL",
      });
      expect(stdout.trim()).toBe("vad-ok");
      expect(await readdir(dir)).toEqual(["vad.onnx"]);
    });
    test("首次下载可以中断再继续，下载中能打字、发送、换任务，结束不录音", async () => {
      const app = await fixture().launch();
      await simulated(app, code, { scene: "micget", speechMs: "4000" }, async (page) => {
        await expect(page.getByRole("dialog")).toContainText("声音只在这台电脑上识别");
        await button(page, "不用了").click();
        await button(page, "说话输入").click();
        await button(page, "下载").click();
        const progress = page.locator(".oc-voice-progress");
        await expect(progress).toContainText("语音模型");
        await progress.click();
        await expect(page.getByText("不下载了", { exact: true })).toBeVisible();
        await button(page, "说话输入").click();
        await button(page, "下载").click();
        await input(page).fill("下载时照常发送");
        await input(page).press("Enter");
        await expect(input(page)).toHaveValue("");
        await page.locator('button[data-task="form"]').click();
        await expect(progress).toBeVisible();
        await expect(page.getByText("可以说话了", { exact: true })).toBeVisible({
          timeout: 15_000,
        });
        await expect(page.locator(".oc-listen")).toHaveCount(0);
        await expect(button(page, "说话输入")).toBeVisible();
      });
    });
    test("关闭语音或当前设备不支持时不显示麦克风", async () => {
      const app = await fixture().launch();
      await simulated(app, code, { scene: "s_voice" }, async (page) => {
        await expect(page.getByText("来自魔搭", { exact: true })).toBeVisible();
        await button(page, "关掉").click();
        await expect(button(page, "关掉")).toHaveAttribute("aria-pressed", "true");
        await button(page, "返回").click();
        await expect(input(page)).toBeVisible();
        await expect(button(page, "说话输入")).toHaveCount(0);
      });
      await simulated(app, code, { scene: "done", failure: "speech_unsupported" }, async (page) => {
        await expect(input(page)).toBeVisible();
        await input(page).fill("仍然可以打字");
        await expect(button(page, "说话输入")).toHaveCount(0);
      });
    });
    test("说话时改草稿、移动光标、选字、取消和切换任务", async () => {
      const app = await fixture().launch();
      await simulated(app, code, { scene: "done" }, async (page) => {
        const draft = input(page);
        await draft.fill("开头结尾");
        await record(page);
        await draft.press("End");
        await draft.pressSequentially("ABC");
        await draft.dispatchEvent("compositionstart");
        for (const key of ["Enter", "Escape"]) {
          await draft.dispatchEvent("keydown", { key, isComposing: true });
          await expect(page.locator(".oc-listen")).toBeVisible();
        }
        await draft.dispatchEvent("compositionend");
        for (let i = 0; i < 3; i++) await draft.press("ArrowLeft");
        await draft.press("Shift+ArrowLeft");
        await draft.press("Shift+ArrowLeft");
        await button(page, "说完了").click();
        await expect(draft).toHaveValue(`开头${spoken}结尾ABC`);
        await record(page);
        await page.keyboard.press("Escape");
        await expect(page.locator(".oc-listen")).toHaveCount(0);
        await record(page);
        await page.locator('button[data-task="form"]').click();
        await expect(page.locator(".oc-listen")).toHaveCount(0);
        await page.locator('button[data-task="done"]').click();
        await expect(draft).toHaveValue(`开头${spoken}结尾ABC`);
      });
    });
    test("录音中点发送或按回车，等识别结束后只发一次最新草稿", async () => {
      const app = await fixture().launch();
      for (const key of [true, false])
        await simulated(app, code, { scene: "done", speechMs: "4000" }, async (page) => {
          const draft = input(page);
          await record(page);
          if (key) await draft.press("Enter");
          else await page.locator(".oc-listen .send").click();
          await expect(page.locator(".oc-listen")).toContainText("正在识别");
          await draft.fill("刚补的文字");
          await draft.press("Enter");
          await expect(draft).toHaveValue("");
          await expect(page.getByText(`刚补的文字${spoken}`, { exact: true })).toHaveCount(1);
        });
    });
    test("点发送后切任务或开始选字，都不能用迟到的结果自动发送", async () => {
      const app = await fixture().launch();
      await simulated(app, code, { scene: "done", speechMs: "4000" }, async (page) => {
        const draft = input(page);
        await draft.fill("要保留");
        await record(page);
        await draft.press("Enter");
        await expect(page.locator(".oc-listen")).toContainText("正在识别");
        await page.locator('button[data-task="form"]').click();
        await expect(page.locator(".oc-listen")).toHaveCount(0);
        await expect(draft).toHaveValue("");
        await page.locator('button[data-task="done"]').click();
        await record(page);
        await expect(draft).toHaveValue("要保留");
        await draft.press("Enter");
        await expect(page.locator(".oc-listen")).toContainText("正在识别");
        await draft.dispatchEvent("compositionstart");
        await draft.dispatchEvent("keydown", { key: "Escape", keyCode: 229 });
        await expect(page.locator(".oc-listen")).toHaveCount(0);
        await expect(draft).toHaveValue("要保留");
        await draft.dispatchEvent("compositionend");
        await expect(draft).toHaveValue(`要保留${spoken}`, { timeout: 15_000 });
        await expect(page.locator(".me").filter({ hasText: "要保留" })).toHaveCount(0);
      });
    });
    test("识别失败、静音、识别期间删除任务都不能发送", async () => {
      const app = await fixture().launch();
      for (const failure of ["speech_failed", "silence"])
        await simulated(app, code, { scene: "done", failure }, async (page) => {
          await input(page).fill("我的草稿");
          await record(page);
          await input(page).press("Enter");
          await expect(page.locator(".oc-listen")).toHaveCount(0);
          await expect(input(page)).toHaveValue("我的草稿");
        });
      await simulated(app, code, { scene: "done", speechMs: "4000" }, async (page) => {
        await input(page).fill("不能发到另一项任务");
        await record(page);
        await input(page).press("Enter");
        await expect(page.locator(".oc-listen")).toContainText("正在识别");
        const task = page.locator('button[data-task="done"]');
        await task.click({ button: "right" });
        await button(page, "删除").last().click();
        await page.getByRole("dialog").getByRole("button", { name: "删除", exact: true }).click();
        await expect(task).toHaveCount(0);
        await page.locator('button[data-task="form"]').click();
        await expect(input(page)).toHaveValue("");
        await expect(page.getByText(`不能发到另一项任务${spoken}`, { exact: true })).toHaveCount(0);
      });
    });
    test("下载出错时在原处说明原因，重试后继续显示进度", async () => {
      const app = await fixture().launch();
      for (const [failure, reason] of Object.entries({
        offline: "网络中断",
        no_space: "空间不足",
        damaged: "模型校验失败",
      }))
        await simulated(app, code, { scene: "micget", failure }, async (page) => {
          await button(page, "下载").click();
          const retry = button(page, `${reason}，重试`);
          await expect(retry).toBeVisible();
          await retry.click();
          await expect(page.locator(".oc-voice-progress")).toBeVisible();
          await page.locator(".oc-voice-progress").click();
          await expect(button(page, "说话输入")).toBeVisible();
        });
    });
    test("编辑排队的话时，回车只把识别结果放进正在编辑的草稿", async () => {
      const app = await fixture().launch();
      await simulated(app, code, { scene: "steer" }, async (page) => {
        await button(page, "改一改").click();
        await expect(input(page)).toHaveValue("按钮用咖啡色");
        await record(page);
        await expect(page.locator(".oc-listen .send")).toHaveCount(0);
        await input(page).press("Enter");
        await expect(input(page)).toHaveValue(`按钮用咖啡色${spoken}`);
        await expect(button(page, "保存")).toBeVisible();
        await expect(page.getByText("按钮用咖啡色", { exact: true })).toBeVisible();
      });
    });
    test("朗读只用本机中文声音，切换回答、改语速、换任务都会停止上一段", async () => {
      const app = await fixture().launch();
      await simulated(app, code, { scene: "run" }, async (page) => {
        await page.evaluate(() => {
          const voices = [false, true].map((localService) => ({
            localService,
            lang: "zh-CN",
            name: "测试",
            default: !localService,
            voiceURI: localService ? "local" : "remote",
          }));
          const log: string[] = [];
          Reflect.set(window, "speechEvents", log);
          Object.defineProperty(window, "SpeechSynthesisUtterance", {
            value: class {
              readonly text: string;
              constructor(text: string) {
                this.text = text;
              }
            },
          });
          const synth = window.speechSynthesis;
          let last: SpeechSynthesisUtterance | undefined;
          synth.getVoices = () => voices;
          synth.speak = (next) => {
            last = next;
            log.push(`${next.voice?.voiceURI} ${next.rate} ${next.text}`);
            next.onboundary?.({ charIndex: 3 } as SpeechSynthesisEvent);
          };
          synth.cancel = () => {
            log.push("stop");
            // Late callbacks from the previous utterance must not advance it.
            last?.onend?.({} as SpeechSynthesisEvent);
          };
          synth.dispatchEvent(new Event("voiceschanged"));
        });
        const read = button(page, "念出来");
        await expect(read).toHaveCount(2);
        await read.first().click();
        await expect(page.getByText("正在念", { exact: true })).toHaveCount(1);
        await read.click();
        await expect(page.getByText("正在念", { exact: true })).toHaveCount(1);
        await button(page, "1 倍").click();
        await expect(button(page, "1.25 倍")).toBeVisible();
        await page.locator('button[data-task="done"]').click();
        await expect(page.getByText("正在念", { exact: true })).toHaveCount(0);
        expect(await page.evaluate(() => Reflect.get(window, "speechEvents"))).toEqual([
          expect.stringMatching(/^local 1 我先看/),
          "stop",
          expect.stringMatching(/^local 1 页面用/),
          "stop",
          expect.stringMatching(/^local 1[.]25 的是/),
          "stop",
        ]);
      });
    });
    test("已经说完还在识别时点发送，只发一次最新草稿", async () => {
      const app = await fixture().launch();
      await simulated(app, code, { scene: "done", speechMs: "4000" }, async (page) => {
        await record(page);
        await button(page, "说完了").click();
        await expect(page.locator(".oc-listen")).toContainText("正在识别");
        await input(page).fill("加上");
        await page.locator(".oc-listen .send").click();
        await expect(button(page, "识别完就发送")).toBeDisabled();
        await expect(page.getByText(`加上${spoken}`, { exact: true })).toHaveCount(1, {
          timeout: 15000,
        });
        await expect(input(page)).toHaveValue("");
      });
    });
    test("试麦克风能回放，不留试录，保留的原录音直接作为草稿附件", async () => {
      const app = await fixture().launch();
      await simulated(app, code, { scene: "s_voice", ready: "1" }, async (page) => {
        await expect(button(page, "不保留")).toHaveAttribute("aria-pressed", "true");
        await button(page, "1 天").click();
        await button(page, "试麦克风").click();
        await expect(page.locator(".oc-listen")).toContainText("模拟录音");
        await expect(page.locator(".oc-listen .n")).toHaveText(/0:0[1-9]/);
        await button(page, "说完了").click();
        await expect(button(page, "回放")).toBeVisible();
        await expect(page.getByText("还没有录音", { exact: true })).toBeVisible();
        await button(page, "返回").click();
        await record(page);
        await button(page, "说完了").click();
        await button(page, "原录音").click();
        await expect(page.getByText(/只会当成文件/)).toBeVisible();
        await button(page, "作为附件").click();
        await expect(input(page)).toHaveValue(`${spoken}【附件 1】`);
        await expect(page.getByRole("dialog", { name: "原录音" })).toHaveCount(0);
        await button(page, "移除 录音.wav").click();
        await expect(input(page)).toHaveValue(spoken);
      });
    });
    test("从选区开念，标记当前词，暂停、继续和停止时读屏状态不冲突", async () => {
      const app = await fixture().launch();
      await simulated(app, code, { scene: "run" }, async (page) => {
        await page.evaluate(() => {
          Object.defineProperty(window, "SpeechSynthesisUtterance", {
            value: class {
              readonly text: string;
              constructor(text: string) {
                this.text = text;
              }
            },
          });
          const synth = window.speechSynthesis;
          const voice = {
            name: "本机",
            lang: "zh-CN",
            localService: true,
            default: true,
            voiceURI: "test",
          };
          const events: string[] = [];
          Reflect.set(window, "readingLog", events);
          synth.getVoices = () => [voice];
          synth.speak = (part) => {
            events.push(part.text);
            part.onboundary?.({ charIndex: 1, charLength: 1 } as SpeechSynthesisEvent);
          };
          synth.pause = () => events.push("paused");
          synth.resume = () => events.push("resumed");
          synth.cancel = () => events.push("stopped");
          synth.dispatchEvent(new Event("voiceschanged"));
        });
        await expect(button(page, "念出来")).toHaveCount(2);
        const body = page.locator(".oc-answer .oc-say").filter({ hasText: "页面用" }).last();
        await body.scrollIntoViewIfNeeded();
        await body.evaluate((root) => {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const pos = node.textContent?.indexOf("页面用") ?? -1;
            if (pos < 0) continue;
            const range = new Range();
            range.setStart(node, pos + 1);
            range.setEnd(node, pos + 3);
            const selection = window.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
            return;
          }
          throw new Error("no phrase");
        });
        await button(page, "从这里念").click();
        await expect(page.locator('.oc-announce [aria-live="off"]')).toHaveCount(2);
        await expect
          .poll(() =>
            page.evaluate(() => Array.from(CSS.highlights.get("oc-reading") ?? []).join("")),
          )
          .toBe("用");
        await button(page, "暂停").click();
        await button(page, "继续").click();
        // Use the rendered glyph position, including the selected font and wrapping.
        const point = await body.evaluate((root) => {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const pos = node.textContent?.indexOf("普通网页") ?? -1;
            if (pos < 0) continue;
            const glyph = new Range();
            glyph.setStart(node, pos);
            glyph.setEnd(node, pos + 1);
            const rect = glyph.getBoundingClientRect();
            return { x: rect.left + rect.width / 4, y: rect.top + rect.height / 2 };
          }
          throw new Error("no click target");
        });
        await page.mouse.click(point.x, point.y);
        await expect
          .poll(() =>
            page.evaluate(() => Array.from(CSS.highlights.get("oc-reading") ?? []).join("")),
          )
          .toBe("通");
        await button(page, "回到当前词").click();
        await button(page, "停下来").last().click();
        await expect(page.locator('.oc-announce [aria-live="polite"]')).toHaveCount(2);
        expect(await page.evaluate(() => CSS.highlights.has("oc-reading"))).toBe(false);
        expect(await page.evaluate(() => Reflect.get(window, "readingLog"))).toEqual([
          expect.stringMatching(/^面用/),
          "paused",
          "resumed",
          "stopped",
          expect.stringMatching(/^普通网页/),
          "stopped",
        ]);
      });
    });
    if (process.env.OLIVERCODE_TEST_SPEECH_REAL === "1")
      test("手动 · 下载真实模型，识别自带中文样例，兼容旧文件并删除", async () => {
        const { launch, data, page } = fixture();
        await launch();
        const wav = await fetch(
          "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/test_wavs/zh.wav",
        );
        expect(wav.ok).toBe(true);
        const bytes = Buffer.from(await wav.arrayBuffer()),
          start = bytes.indexOf("data");
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(
          "b77f1794fe374a0ba1ee1dc458bfaf9349496cbbfc32780c50ba3c5a7ad8e373",
        );
        expect(start).toBeGreaterThan(0);
        const pcm = bytes.subarray(start + 8, start + 8 + bytes.readUInt32LE(start + 4));
        const packets = Array.from({ length: Math.ceil(pcm.length / 6400) }, (_, i) =>
          pcm.subarray(i * 6400, i * 6400 + 6400).toString("base64"),
        );
        const installed = await page().evaluate(
          () =>
            new Promise<string>((resolve, reject) => {
              const speech = window.olivercode.speech;
              const off = speech.subscribe((event) => {
                if (event.type !== "model" || event.model.state === "downloading") return;
                off();
                resolve(event.model.error ?? event.model.state);
              });
              speech.download({}).catch(reject);
            }),
        );
        expect(installed).toBe("ready");
        const dir = join(data, "speech");
        expect(await readdir(dir)).not.toContain("vad.onnx");
        let originalTime: number | undefined;
        for (let i = 0; i < 2; i++) {
          const output = await page().evaluate(async (packets) => {
            const api = window.olivercode.speech,
              sessionId = crypto.randomUUID();
            await api.start({ sessionId, language: "zh", words: [] });
            for (const [seq, pcm] of packets.entries()) await api.push({ sessionId, seq, pcm });
            return api.finish({ sessionId });
          }, packets);
          expect(output.text).toBe("开放时间早上9点至下午5点。");
          const time = (await stat(join(dir, "vad.onnx"))).mtimeMs;
          if (i === 0) {
            originalTime = time;
            // A previous installation had the three verified files, but no source marker.
            await unlink(join(dir, "model.source"));
            expect(await page().evaluate(() => window.olivercode.speech.status({}))).toMatchObject({
              provider: "huggingface",
              state: "ready",
            });
          } else expect(time).toBe(originalTime);
        }
        await page().evaluate(() => window.olivercode.speech.removeModel({}));
        expect(await readdir(dir)).toEqual([]);
      });
  });
}

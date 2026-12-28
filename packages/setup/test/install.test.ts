import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { type InstallProgress, ServiceError, SetupApi } from "@olivercode/contracts";
import { processState } from "../../engine/test/process-state.ts";
import { downloadScript, runProgram } from "../src/index.ts";
import { fixture, put } from "./fixture.ts";

if (process.platform === "win32") {
  test("取消本地模拟安装时，PowerShell 和实际运行的子进程一起退出", async (t) => {
    const { options, start, root, dataDir } = await fixture(t);
    options.system.platform = "win32";
    options.system.systemRoot = process.env.SystemRoot;
    options.run = runProgram;
    const marker = join(root, "ready");
    const script = await put(
      join(root, "本地 安装.cjs"),
      'require("node:fs").writeFileSync(process.argv[2], JSON.stringify([process.ppid,process.pid]));setTimeout(()=>{},60000)',
    );
    const quote = (word: string) => `'${word.replaceAll("'", "''")}'`;
    options.download = async () =>
      Buffer.from(`& ${[process.execPath, script, marker].map(quote).join(" ")}`);
    const api = start().handlers;
    const spec = { agentId: "codex", runId: "local" };
    const result = api.install(spec).catch((error: unknown) => error);
    let text = "";
    // A busy Windows machine can take many seconds just to open PowerShell.
    for (let i = 0; i < 800 && !text; i++) {
      await delay(50);
      text = await readFile(marker, "utf8").catch(() => "");
    }
    assert.ok(text, "本地脚本没有启动");
    const pids: number[] = JSON.parse(text);
    assert.deepEqual(
      pids.map((pid) => processState(pid)),
      ["running", "running"],
    );
    await api.cancelInstall(spec);
    const error = await result;
    assert.ok(error instanceof ServiceError);
    assert.equal(error.code, "cancelled");
    for (const pid of pids) {
      for (let i = 0; i < 100 && processState(pid) === "running"; i++) await delay(10);
      assert.equal(processState(pid), "gone");
    }
    assert.deepEqual(await readdir(dataDir), []);
  });
}

test("plans show fixed sources and the actual runner, cancel and retry after network and verification failures", async (t) => {
  const { options, bin, start, dataDir } = await fixture(t);
  const fake = Buffer.from("# fake installer");
  const service = start();
  const api = service.handlers;
  const events: InstallProgress[] = [];
  service.subscribe((msg) => {
    const event = SetupApi.events.parse(msg);
    if (event.type === "install") events.push(event);
  });
  const input = { agentId: "codex", runId: "first" };
  const plan = await api.installPlan(input);
  assert.equal(plan.source, "https://chatgpt.com/codex/install.sh");
  assert.equal(plan.command, "/bin/sh ./install.sh");
  await assert.rejects(api.installPlan({ agentId: "custom" }), { code: "no_installer" });
  assert.equal(events.length, 0);
  const started = Promise.withResolvers<void>();
  options.download = ({ progress }) => {
    progress(12);
    started.resolve();
    return new Promise(() => {});
  };
  const pending = api.install(input);
  await started.promise;
  assert.equal((await api.status({})).installs?.[0]?.percent, 12);
  await assert.rejects(api.install({ ...input, runId: "overlap" }), { code: "install_busy" });
  await api.cancelInstall(input);
  await assert.rejects(pending, { code: "cancelled" });
  assert.equal(events.at(-1)?.phase, "cancelled");
  assert.deepEqual(await readdir(dataDir), []);
  options.download = async () => {
    throw new Error("never-send-connection-details");
  };
  await assert.rejects(api.install(input), { code: "download_failed", message: "download_failed" });
  options.download = async () => Buffer.from("<!doctype html>");
  await assert.rejects(api.install(input), { code: "download_failed" });
  let url = "";
  options.download = async (request) => {
    url = request.url;
    request.progress(45);
    request.progress(20);
    request.progress(Number.NaN);
    return fake;
  };
  let shouldWrite = false;
  options.run = async ({ command, args, cwd }) => {
    if (args[0] === "--version") return { exitCode: 0, stdout: "codex-cli 0.170.5" };
    assert.equal([command, ...args].join(" "), plan.command);
    assert.deepEqual(await readFile(join(cwd, "install.sh")), fake);
    if (shouldWrite) await put(join(bin, "codex"), "fake");
    return { exitCode: 0, stdout: "never-send-output" };
  };
  await assert.rejects(api.install(input), { code: "verify_failed" });
  assert.equal(url, plan.source);
  shouldWrite = true;
  await api.install(input);
  assert.equal((await api.status({})).agents[0]?.state, "ready");
  assert.deepEqual(
    events.slice(-5).map((e) => e.phase),
    ["starting", "downloading", "downloading", "installing", "done"],
  );
  assert.equal(JSON.stringify(events).includes("never-send"), false);
  assert.deepEqual(await readdir(dataDir), []);
});

test("cancel during execution propagates to the owned child, cleans files, then permits a fresh install", async (t) => {
  const { options, start, dataDir, homeDir } = await fixture(t);
  options.system.platform = "win32";
  const started = Promise.withResolvers<void>();
  let stopped = false;
  options.download = async () => Buffer.from("# fake");
  options.run = async ({ signal }) => {
    started.resolve();
    return new Promise((resolve) => {
      signal.addEventListener("abort", () => {
        stopped = true;
        resolve({ exitCode: 1, stdout: "discard" });
      });
    });
  };
  const api = start().handlers;
  const input = { agentId: "anti", runId: "fake" };
  const plan = await api.installPlan(input);
  assert.equal(plan.source, "https://antigravity.google/cli/install.ps1");
  const running = api.install(input);
  await started.promise;
  await api.cancelInstall(input);
  await assert.rejects(running, { code: "cancelled" });
  assert.equal(stopped, true);
  options.run = async ({ command, args }) => {
    if (args[0] === "--version") return { exitCode: 0, stdout: "1.0.0" };
    assert.deepEqual(args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
    assert.equal(`${command} -NoProfile -NonInteractive -Command "${args[3]}"`, plan.command);
    await put(join(homeDir, "AppData", "Local", "agy", "bin", "agy.exe"), "fake");
    return { exitCode: 0, stdout: "" };
  };
  assert.deepEqual(await api.install(input), { ok: true });
  assert.deepEqual(await readdir(dataDir), []);
});

test("a broken installer and service shutdown return sanitized errors and no active run", async (t) => {
  const { options, start, dataDir } = await fixture(t);
  options.download = async () => Buffer.from("# fake");
  options.run = async () => {
    throw new Error("private-output");
  };
  const service = start();
  const api = service.handlers;
  const input = { agentId: "buddy", runId: "fake" };
  await assert.rejects(api.install(input), { message: "install_failed" });
  const started = Promise.withResolvers<void>();
  options.download = async () => {
    started.resolve();
    return new Promise(() => {});
  };
  const failed = assert.rejects(api.install(input), { code: "cancelled" });
  await started.promise;
  await service.close();
  await failed;
  assert.deepEqual(await readdir(dataDir), []);
  await assert.rejects(api.status({}), { code: "closed" });
});

test("only the two verified HTTPS download hosts can receive a redirect, incomplete scripts fail", async () => {
  for (const [source, mirror] of [
    ["https://chatgpt.com/codex", "https://releases.openai.com"],
    ["https://claude.ai", "https://downloads.claude.ai"],
  ] as const) {
    const url = `${source}/install.sh`;
    const request = { url, signal: new AbortController().signal, progress: () => {} };
    const expected = "# test";
    const bytes = await downloadScript(request, async (path, init) => {
      assert.equal(init?.redirect, "manual");
      if (String(path) === url) return Response.redirect(`${mirror}/script`, 302);
      assert.equal(String(path), `${mirror}/script`);
      return new Response(expected);
    });
    assert.equal(Buffer.from(bytes).toString(), expected);
    for (const target of [
      "https://unrelated.invalid/x",
      `${mirror}.invalid/`,
      "http://downloads.claude.ai/",
    ]) {
      let calls = 0;
      await assert.rejects(
        downloadScript(request, async () => {
          calls++;
          return Response.redirect(target);
        }),
        { code: "download_failed" },
      );
      assert.equal(calls, 1);
    }
    await assert.rejects(
      downloadScript(
        request,
        async () => new Response("# partial", { headers: { "Content-Length": "1000" } }),
      ),
      { code: "download_failed" },
    );
  }
});

test("a stalled provider cannot hold the install lock or send progress after cancellation", async (t) => {
  const { start, options, dataDir } = await fixture(t);
  const started = Promise.withResolvers<void>();
  let report: (percent: number) => void = () => {};
  options.download = async ({ progress }) => {
    report = progress;
    return Buffer.from("# fixture");
  };
  options.run = () => {
    started.resolve();
    return new Promise(() => {});
  };
  const api = start().handlers;
  const input = { agentId: "trae", runId: "test" };
  const job = api.install(input);
  await started.promise;
  await api.cancelInstall(input);
  await assert.rejects(job, { code: "cancelled" });
  report(65);
  assert.deepEqual((await api.status({})).installs, []);
  assert.deepEqual(await readdir(dataDir), []);
  options.run = async () => ({ exitCode: 1, stdout: "" });
  await assert.rejects(api.install(input), { code: "install_failed" });
});

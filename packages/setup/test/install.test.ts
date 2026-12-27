import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { type InstallProgress, SetupApi } from "@olivercode/contracts";
import { downloadScript } from "../src/index.ts";
import { fixture, put } from "./fixture.ts";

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

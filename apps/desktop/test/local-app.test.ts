import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Data } from "resedit";
import { verified } from "../local/git.ts";
import { icons } from "../local/icons.ts";
import {
  aiEnvironment,
  devDirectory,
  macSearchPath,
  runtime,
  terminalEnvironment,
} from "../src/config.ts";

test("development profiles match the native long name used by async filesystem checks", async (t) => {
  const profile = devDirectory(import.meta.dirname, randomUUID());
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 5 }));
  assert.equal(profile, await realpath(profile));
});

test("no target accepts a corrupt Git download", () => {
  for (const target of ["macOS-arm64", "macOS-x64", "windows-x64"] as const)
    assert.equal(verified(Buffer.from("incomplete archive"), target), false);
});

test("the application icons contain PNGs at normal and high pixel densities", () => {
  const { icns, ico } = icons();
  assert.equal(icns.toString("ascii", 0, 4), "icns");
  assert.equal(icns.readUInt32BE(4), icns.length);
  const sizes = new Set<number>();
  for (let offset = 8; offset < icns.length; ) {
    const length = icns.readUInt32BE(offset + 4);
    assert.ok(length > 32 && offset + length <= icns.length);
    assert.equal(icns.toString("ascii", offset + 9, offset + 12), "PNG");
    sizes.add(icns.readUInt32BE(offset + 24));
    offset += length;
  }
  assert.deepEqual([...sizes], [16, 32, 64, 128, 256, 512, 1024]);
  const items = Data.IconFile.from(ico).icons;
  assert.deepEqual(
    items.map(({ data }) => data.width),
    [16, 20, 24, 32, 40, 48, 64, 128, 256],
  );
  assert.ok(items.every(({ data }) => data.isRaw() && data.height === data.width));
});

test("the packaged runtime ignores all developer overrides and fails closed without bundled Git", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "oc-local-runtime-")));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const before = process.env;
  t.after(() => {
    process.env = before;
  });
  process.env = {
    OLIVERCODE_REAL_AI: "1",
    OLIVERCODE_ADAPTER_NODE: "missing",
    OLIVERCODE_GIT: "missing",
    OLIVERCODE_DEV_PROFILE: "../invalid",
  };
  await writeFile(join(root, "fake.mjs"), "");
  await mkdir(join(root, "git", "bin"), { recursive: true });
  assert.throws(() => runtime(root, root, true));
  const git = join(root, "git", "bin", process.platform === "win32" ? "git.exe" : "git");
  await writeFile(git, "", { mode: 0o700 });
  const result = runtime(root, root, true);
  assert.equal(result.gitPath, git);
  assert.equal(result.adapter.executable, await realpath(process.execPath));
  assert.deepEqual(result.ai, { mode: "simulation" });
});

test("terminal keeps user tools and custom variables while AI only receives its allow list", () => {
  const source = {
    PATH: "/usr/bin:/bin",
    ELECTRON_RUN_AS_NODE: "1",
    electron_OTHER: "hidden",
    OLIVERCODE_REAL_AI: "1",
    OliverCode_Test: "hidden",
    PYTHONPATH: "example",
    CUSTOM_VAR: "private",
    OP_SERVICE_ACCOUNT_TOKEN: "hidden",
    op_session_work: "hidden",
    OP_CONNECT_TOKEN: "hidden",
    EMPTY: "",
    UNSET: undefined,
  };
  const env = terminalEnvironment(source);
  assert.deepEqual(env, {
    PATH: source.PATH,
    PYTHONPATH: "example",
    CUSTOM_VAR: "private",
    EMPTY: "",
  });
  const ai = aiEnvironment(tmpdir(), source);
  assert.equal(ai.PYTHONPATH, undefined);
  assert.equal(ai.CUSTOM_VAR, undefined);
  assert.equal(ai.OLIVERCODE_REAL_AI, undefined);
});
test("Finder search supplements short paths with Homebrew and npm prefixes", () => {
  const paths = macSearchPath("/Users/test", {
    PATH: "/usr/bin:/bin:.:/usr/bin",
    npm_config_prefix: "/opt/custom",
  }).split(":");
  assert.deepEqual(paths.slice(0, 5), [
    "/usr/bin",
    "/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/opt/custom/bin",
  ]);
  assert.ok(paths.includes("/Users/test/.npm-global/bin"));
});

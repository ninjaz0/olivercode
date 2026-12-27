// Manual, intentionally outside node --test. Needs about 3 GB of free temp space.
import { execFileSync } from "node:child_process";
import { randomFillSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Snapshots } from "./src/index.ts";

const gitPath = process.argv[2];
if (!gitPath) throw new Error("pass_absolute_git_path");
const base = mkdtempSync(join(tmpdir(), "snapshot-benchmark-"));
try {
  for (const [name, count, size] of [
    ["small", 20000, 128],
    ["big", 320, 4000000],
  ] as const) {
    const root = join(base, name);
    const dataDir = join(base, `data-${name}`);
    const bytes = Buffer.alloc(size);
    for (let i = 0; i < count; i++) {
      const dir = join(root, `dir${Math.floor(i / 200)}`);
      if (i % 200 === 0) mkdirSync(dir, { recursive: true });
      if (name === "big") randomFillSync(bytes);
      else bytes.fill(`text line ${i}\n`);
      writeFileSync(join(dir, `f${i}`), bytes);
    }
    const store = await Snapshots.open({ root, dataDir, gitPath });
    for (let run = 0; run < 4; run++) {
      if (run === 1) await delay(1200);
      const start = performance.now();
      const snap = await store.take();
      const ms = Math.round(performance.now() - start);
      if (snap.skipped.length || snap.files.length !== count)
        throw new Error("incomplete_snapshot");
      const KiB =
        process.platform === "win32"
          ? undefined
          : Number(execFileSync("du", ["-sk", dataDir], { encoding: "utf8" }).split(/\s+/)[0]);
      console.log({ name, run, ms, KiB });
    }
  }
} finally {
  rmSync(base, { force: true, recursive: true, maxRetries: 5 });
}

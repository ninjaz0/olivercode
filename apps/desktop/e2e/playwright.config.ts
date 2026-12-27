import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: import.meta.dirname,
  outputDir: join(tmpdir(), `olivercode-playwright-${process.pid}`),
  workers: 1,
  retries: 0,
  reporter: "line",
});

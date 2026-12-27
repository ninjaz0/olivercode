import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { createTerminals } from "../src/index.ts";

// Run outside node:test so a leaked ConPTY worker is observable by the parent.
const projectDir = realpathSync.native(process.cwd());
for (const terminalId of ["natural", "terminal", "service"]) {
  const natural = terminalId === "natural";
  const service = createTerminals({
    isTrusted: (root) => root === projectDir,
    shell: {
      file: process.execPath,
      args: [
        "-e",
        natural
          ? "process.exitCode=7;console.log('final-output')"
          : "console.log('ready');setTimeout(()=>{},20000)",
      ],
    },
  });
  const ready = Promise.withResolvers<void>();
  let output = "";
  let code: number | undefined;
  service.subscribe((event) => {
    if (event.type === "output") {
      output += event.data;
      if (!natural && output.includes("ready")) ready.resolve();
    }
    if (event.type === "terminal" && !event.terminal.running) {
      code = event.terminal.exitCode;
      ready.resolve();
    }
  });
  try {
    await service.handlers.create({ terminalId, projectDir, cols: 80, rows: 24 });
    await ready.promise;
    if (natural) {
      assert.equal(code, 7);
      assert.match(output, /final-output/);
    } else {
      assert.match(output, /ready/);
      assert.equal(code, undefined);
      if (terminalId === "terminal") await service.handlers.close({ terminalId });
    }
  } finally {
    await service.close();
  }
}
console.log("closed");

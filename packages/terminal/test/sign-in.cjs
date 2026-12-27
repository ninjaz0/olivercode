// Copied into the test directory. Only synthetic prompts and marker data.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const scenario = process.argv[2];
if (!process.stdin.isTTY || fs.readdirSync(".").length || process.env.FAKE_WINDOW !== "yes")
  process.exit(20);
process.stdin.setRawMode(true);
process.stdin.resume();
fs.writeFileSync("marker", "temporary");
if (scenario === "tree") {
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},500)"], { stdio: "ignore" });
  console.log(`tree_${process.pid}_${child.pid}_ready`);
} else if (scenario === "release-cwd") {
  // Let the test temporarily move the directory even on Windows.
  process.chdir("..");
  console.log("released-cwd");
} else if (scenario === "fail") {
  process.stdout.write("sample-account failure\r\n", () => process.exit(23));
} else if (scenario !== "hang") {
  process.stdout.write("\x1b[?1049h\x1b[2J\x1b[H\x1b[?25l");
  process.stdout.write("https://example.invalid/signin\r\n");
  process.stdout.write("\x1b]8;;https://example.invalid/step\x07Open\x1b]8;;\x07\r\n");
  process.stdout.write("\x1b]52;c;b2xk\x07sample-code ready\r\n");
  let received = "";
  process.stdin.on("data", (data) => {
    received += data.toString();
    if (received.includes("one")) {
      received = "";
      process.stdout.write("sample-live\r\n");
    }
    if (received.includes("two")) {
      process.stdout.write("finished\x1b[?25h\x1b[?1049l\r\n", () => process.exit(0));
    }
  });
}

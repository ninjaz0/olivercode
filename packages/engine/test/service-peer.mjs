// Offline ACP fixture. The only subprocess is this file's loopback HTTP server.
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline";

const scenario = process.argv[2];
if (scenario === "http" || scenario === "detached") {
  const server = createServer((_req, res) => res.end("demo"));
  server.listen(0, "127.0.0.1", () => console.log(server.address().port));
  if (scenario === "http") process.stdin.resume().on("end", () => server.close());
  else setTimeout(() => process.exit(0), 30000).unref();
} else {
  const send = (data) => console.log(JSON.stringify({ jsonrpc: "2.0", ...data }));
  const sessionId = "offline";
  const update = (data) => send({ method: "session/update", params: { sessionId, update: data } });
  const say = (text) =>
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  const toolCallId = "runner";
  const asyncTaskId = "job";
  const output = (data) =>
    update({
      sessionUpdate: "tool_call_update",
      toolCallId,
      _meta: { terminal_output_delta: { terminal_id: toolCallId, data } },
    });
  const state = (id, state) =>
    update({ sessionUpdate: "async_task_state_update", asyncTaskId: id, state });
  const later = (file, callback) => {
    const timer = setInterval(() => {
      if (!existsSync(file)) return;
      clearInterval(timer);
      callback();
    }, 30);
  };
  let server;
  function listen(ready) {
    const crash = scenario === "crash";
    server = spawn(process.execPath, [process.argv[1], crash ? "detached" : "http"], {
      stdio: ["pipe", "pipe", "ignore"],
      detached: crash && process.platform !== "win32",
    });
    if (crash) writeFileSync(".owned", JSON.stringify([process.pid, server.pid]));
    server.stdout.once("data", (data) => {
      const port = Number(data);
      output(`本地预览 http://127.0.0.1:${port}/\n`);
      ready(port);
    });
  }
  const wake = () => {
    if (scenario !== "mixed") server?.stdin.end();
    state(scenario === "mixed" ? "short" : asyncTaskId, "failed");
    setTimeout(() => {
      update({
        sessionUpdate: "async_task_spawned",
        taskType: "turn",
        asyncTaskId: "autonomous-turn-1",
        canStop: true,
      });
      if (scenario === "failure") {
        say("测试没有完成。");
        state("autonomous-turn-1", "failed");
        return;
      }
      say("测试没通过，我来改好。");
      send({
        id: "permission",
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: {
            toolCallId: "edit",
            title: "修正计算结果",
            kind: "edit",
            status: "pending",
            rawInput: { path: "answer.txt" },
          },
          options: [
            { kind: "allow_once", name: "允许", optionId: "yes" },
            { kind: "reject_once", name: "拒绝", optionId: "no" },
          ],
        },
      });
    }, 1150);
  };
  let started = false;
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params, result } = JSON.parse(line);
    const reply = (result) => send({ id, result });
    if (id === "permission") {
      if (result?.outcome?.optionId === "yes") writeFileSync("answer.txt", "42");
      update({ sessionUpdate: "tool_call_update", toolCallId: "edit", status: "completed" });
      say("已修好，测试通过。");
      state("autonomous-turn-1", "completed");
    } else if (method === "initialize") {
      if (scenario === "plain" && params.clientCapabilities._meta.jetbrains)
        throw Error("unexpected extension");
      reply({
        protocolVersion: 1,
        agentInfo: { name: "offline", version: "0.120.1" },
        agentCapabilities: { auth: { logout: {} }, sessionCapabilities: { resume: {} } },
        _meta: params.clientCapabilities._meta,
      });
    } else if (method === "session/new") {
      reply({ sessionId, configOptions: [] });
    } else if (method === "session/resume") {
      started = true;
      reply({ configOptions: [] });
    } else if (method === "session/prompt") {
      if (params.sessionId !== sessionId) throw Error("wrong session");
      const end = () => reply({ stopReason: "end_turn" });
      if (started || scenario === "plain" || params.prompt[0].text.includes("另一个任务")) {
        say("收到补充。");
        end();
        continue;
      }
      started = true;
      const web = ["dev", "late", "wake", "crash", "mixed"].includes(scenario);
      if (scenario === "dev") writeFileSync("index.html", "<h1>预览</h1>");
      const command = web ? "npm run dev" : "npm test";
      update({
        sessionUpdate: "tool_call",
        toolCallId,
        kind: "execute",
        title: command,
        status: "in_progress",
        rawInput: { command },
      });
      update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
      update({
        sessionUpdate: "async_task_spawned",
        taskType: "shell",
        toolCallId,
        asyncTaskId,
        name: command,
        canStop: true,
      });
      output(web ? "正在启动预览…\n" : "已通过 12 项，正在检查计算结果…\n");
      if (scenario === "mixed") {
        update({
          sessionUpdate: "async_task_spawned",
          taskType: "shell",
          toolCallId: "tests",
          asyncTaskId: "short",
          name: "npm test",
          canStop: true,
        });
        later(".finish", wake);
      }
      if (scenario === "late") later(".listen", () => listen(() => {}));
      if (scenario === "wake" || !web) later(".finish", wake);
      if (web && scenario !== "late")
        listen((port) => {
          say(`网站跑起来了，打开 http://127.0.0.1:${port}/ 就能看。`);
          end();
        });
      else {
        say(web ? "预览马上就好。" : "测试还在跑，我会根据结果修复。");
        end();
      }
    } else if (method === "_session/async_task/stop") {
      if (params.asyncTaskId === "autonomous-turn-1") {
        state(params.asyncTaskId, "stopped");
        reply({ stopped: true });
      } else if (params.asyncTaskId !== asyncTaskId) reply({ stopped: false });
      else {
        server?.stdin.end();
        state(asyncTaskId, "stopped");
        reply({ stopped: true });
        output("已停止。\n");
      }
    } else if (id !== undefined) reply({});
  }
  server?.stdin.end();
  process.exit(0);
}

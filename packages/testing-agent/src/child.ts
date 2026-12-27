import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import {
  AgentApp,
  ndJsonStream,
  type PromptResponse,
  RequestError,
  type SessionConfigOption,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import { z } from "zod";
import type { Script } from "./index.ts";

const dir = process.argv[2];
if (!dir) throw new Error("missing_script");
const script: Script = JSON.parse(readFileSync(join(dir, "script.json"), "utf8"));
const logPath = join(dir, "trace");
function log(value: string) {
  appendFileSync(logPath, `${value}\n`);
}
log(`start ${process.pid}`);
const quota = {
  pools: script.noQuotaData
    ? []
    : [{ poolId: "test", meters: [{ meterId: "daily", usedPercent: 32 }] }],
};
const configOptions: SessionConfigOption[] = [
  {
    id: "model",
    type: "select",
    category: "model",
    name: "模型",
    currentValue: "default",
    options: [{ value: "default", name: "测试" }],
  },
];
let stopped = false;
let login = "authenticated";
let wake = () => {};
const forever = () => new Promise<never>(() => {});
const app = new AgentApp()
  .onRequest("initialize", () => {
    if (script.hangOnInit) return forever();
    return {
      protocolVersion: 1,
      agentInfo: { name: "test", version: "1.0.0" },
      authMethods: [{ id: "browser", name: "测试登录" }],
      agentCapabilities: script.basic
        ? {}
        : {
            loadSession: true,
            quota: {},
            sessionCapabilities: { fork: {}, options: {} },
            auth: { logout: {}, status: {} },
          },
      _meta: script.basic ? {} : { steering: { supported: true } },
    };
  })
  .onRequest("auth/status", () => ({ state: login }))
  .onRequest("logout", () => {
    login = "unauthenticated";
    log("logout");
    return {};
  })
  .onRequest("authenticate", () => {
    login = "authenticated";
    log("login");
    return {};
  })
  .onRequest("quota/status", () => {
    log("quota");
    return quota;
  })
  .onRequest("session/options", () => ({ configOptions }))
  .onRequest("session/new", () => {
    const sessionId = randomUUID();
    log(`new ${sessionId}`);
    return { sessionId, configOptions };
  })
  .onRequest("session/set_config_option", () => ({ configOptions }))
  .onRequest("session/load", async ({ params, client }) => {
    const { sessionId } = params;
    if (!readFileSync(logPath, "utf8").split("\n").includes(`new ${sessionId}`))
      throw new RequestError(-32002, "missing");
    log(`resume ${sessionId}`);
    await client.notify("session/update", {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "replay" } },
    });
    return { configOptions };
  })
  .onRequest("session/fork", ({ params }) => {
    if (params.cursorId !== "cursor-1") throw new RequestError(-32602, "cursor");
    log(`fork ${params.sessionId}`);
    const sessionId = randomUUID();
    log(`new ${sessionId}`);
    return { sessionId, configOptions };
  })
  .onRequest(
    "_session/steering",
    z.object({
      sessionId: z.string(),
      prompt: z.array(z.object({ type: z.literal("text"), text: z.string() })),
      _meta: z.object({ steering: z.object({ idleBehavior: z.literal("promptRequired") }) }),
    }),
    ({ params }) => {
      log(`steer ${params.prompt[0]?.text}`);
      return { outcome: "injected" };
    },
  )
  .onNotification("session/cancel", () => {
    stopped = true;
    log("cancel");
    wake();
  })
  .onRequest("session/prompt", async ({ params, client, requestId }): Promise<PromptResponse> => {
    const { sessionId } = params;
    const update = (update: SessionUpdate) =>
      client.notify("session/update", { sessionId, update });
    const index = readFileSync(logPath, "utf8")
      .split("\n")
      .filter((line) => line === "prompt").length;
    log("prompt");
    stopped = false;
    for (const step of script.turns[index] ?? []) {
      if (stopped) break;
      switch (step.op) {
        case "text":
        case "thought":
          await update({
            sessionUpdate: step.op === "text" ? "agent_message_chunk" : "agent_thought_chunk",
            content: { type: "text", text: step.text },
            messageId: "m1",
          });
          break;
        case "echo": {
          const first = params.prompt[0];
          if (first?.type === "text")
            await update({ sessionUpdate: "agent_message_chunk", content: first });
          break;
        }
        case "tool":
          await update({
            sessionUpdate: "tool_call",
            toolCallId: "tool",
            title: "写文件",
            status: step.status ?? "in_progress",
          });
          break;
        case "write": {
          if (!step.name || /[\\/:]/.test(step.name) || /^\.git$/i.test(step.name))
            throw new Error("invalid_filename");
          const path = join(process.cwd(), step.name);
          const current = lstatSync(path, { throwIfNoEntry: false });
          if (current && (!current.isFile() || current.nlink !== 1)) throw new Error("unsafe_file");
          writeFileSync(path, step.text);
          await update({
            sessionUpdate: "tool_call_update",
            toolCallId: "tool",
            status: "completed",
            locations: [{ path }],
            content: [{ type: "diff", path, newText: step.text }],
          });
          break;
        }
        case "permission": {
          const response = await client.request("session/request_permission", {
            sessionId,
            toolCall: { title: "允许写文件？", toolCallId: "tool" },
            options: [
              { optionId: "allow:1", name: "仅这一次", kind: "allow_once" },
              { optionId: "deny", name: "不要", kind: "reject_once" },
            ],
          });
          log(`permission ${JSON.stringify(response.outcome)}`);
          if (response.outcome.outcome === "cancelled") return { stopReason: "cancelled" };
          if (response.outcome.optionId !== "allow:1") return { stopReason: "end_turn" };
          break;
        }
        case "question": {
          const result = await client.request("elicitation/create", {
            mode: "form",
            sessionId,
            message: "文件叫什么？",
            requestedSchema: {
              type: "object",
              properties: { name: { type: "string" } },
              required: ["name"],
            },
          });
          log(`answer ${JSON.stringify(result)}`);
          if (result.action !== "accept") return { stopReason: "cancelled" };
          break;
        }
        case "quota":
          await client.notify("quota/status_update", quota);
          break;
        case "limit":
          throw new RequestError(-32003, "limit", {
            poolId: "test",
            meterId: "daily",
            resetsAt: step.resetsAt,
          });
        case "login":
          throw new RequestError(-32000, "login");
        case "cursor":
          await update({
            sessionUpdate: "cursor_update",
            cursorId: "cursor-1",
            capabilities: { fork: {} },
            anchor: { type: "agent_message", messageId: "m1", position: "after" },
          });
          break;
        case "crash":
          process.exit(29);
          break;
        case "bad":
          process.stdout.write("{bad json\n");
          process.stdout.write(
            JSON.stringify({ jsonrpc: "2.0", id: requestId, result: { stopReason: 42 } }) + "\n",
          );
          return forever();
        case "hang":
          return forever();
        case "child": {
          const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
            stdio: "ignore",
            windowsHide: true,
          });
          log(`child ${child.pid}`);
          break;
        }
        case "late":
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          await update({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "late" },
          });
          log("late");
          break;
        case "wait":
          await delay(step.ms);
          break;
      }
    }
    return { stopReason: stopped ? "cancelled" : "end_turn" };
  });
const connection = app.connect(
  ndJsonStream(
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
  ),
);
await connection.closed;

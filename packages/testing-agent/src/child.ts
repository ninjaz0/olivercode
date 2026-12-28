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
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import { z } from "zod";
import type { Script } from "./index.ts";
import { testingTools } from "./mcp.ts";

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
    : [{ poolId: "test", meters: [{ meterId: "daily", usedPercent: script.usedPercent ?? 32 }] }],
};
const configOptions: SessionConfigOption[] = [
  {
    id: "model",
    type: "select",
    category: "model",
    name: "模型",
    currentValue: "default",
    options: script.modelIds?.map((value) => ({ value, name: value })) ?? [
      { value: "default", name: "测试" },
    ],
  },
  {
    id: "effort",
    type: "select",
    category: "thought_level",
    name: "思考强度",
    currentValue: "low",
    options: [
      {
        group: "levels",
        name: "选项",
        options: [
          { value: "low", name: "低" },
          { value: "high", name: "高" },
        ],
      },
    ],
  },
  {
    id: "permissions",
    type: "select",
    category: "mode",
    name: "权限",
    currentValue: "ask",
    options: [
      { value: "ask", name: "先询问" },
      { value: "read", name: "只读" },
    ],
  },
  {
    id: "flag",
    type: "boolean",
    name: "测试选项",
    currentValue: false,
    _meta: { example: "test" },
  },
];
if (!script.basic && !script.noModes)
  configOptions.push({
    id: "mode",
    type: "select",
    category: "mode",
    name: "工作方式",
    currentValue: "manual",
    options: [
      { value: "manual", name: "平时" },
      { value: "plan", name: "计划" },
      { value: "read", name: "只读" },
    ],
  });
function configure(entries?: { configId: string; value: string | boolean }[] | null) {
  for (const { configId, value } of entries ?? []) {
    const item = configOptions.find((o) => o.id === configId);
    if (!item || typeof item.currentValue !== typeof value)
      throw new RequestError(-32602, "unknown initial setting");
    item.currentValue = configId === "mode" && script.ignoreMode ? "wrong" : value;
    log(`initial ${configId} ${value}`);
  }
}
let stopped = false;
let reviewGate = Promise.withResolvers<void>();
let reviewReturned: PromiseWithResolvers<void> | undefined;
function waitForReview() {
  return reviewReturned?.promise;
}
let login = "authenticated";
let wake = () => {};
const forever = () => new Promise<never>(() => {});
function hangs(method: NonNullable<Script["hangOn"]>[number], signal: AbortSignal) {
  if (!script.hangOn?.includes(method) && !(method === "initialize" && script.hangOnInit))
    return false;
  log(`waiting ${method}`);
  signal.addEventListener("abort", () => log(`cancelled ${method}`), { once: true });
  return true;
}
const compactCommands = {
  sessionUpdate: "available_commands_update",
  availableCommands: [{ name: "compact", description: "压缩上下文" }],
} satisfies SessionUpdate;
let tools: ReturnType<typeof testingTools>;
function attach(servers: unknown) {
  if (!script.mcp) return;
  tools?.close();
  tools = testingTools(servers);
  log(tools ? "mcp attached" : "mcp unavailable");
}
const resumeOnly = script.resumeOnly;
const app = new AgentApp()
  .onRequest("initialize", ({ signal, params }) => {
    if (params.clientCapabilities?.session?.promptSuggestions) log("suggestions enabled");
    if (hangs("initialize", signal)) return forever();
    return {
      protocolVersion: 1,
      agentInfo: { name: "test", version: "1.0.0" },
      authMethods: [{ id: "browser", name: "测试登录" }],
      agentCapabilities: script.basic
        ? {}
        : {
            loadSession: !resumeOnly,
            promptCapabilities: { image: true },
            quota: {},
            sessionCapabilities: {
              ...(script.noFork ? {} : { fork: {} }),
              options: {},
              ...(resumeOnly ? { resume: {} } : {}),
            },
            auth: { logout: {}, status: {} },
          },
      _meta: script.basic
        ? {}
        : {
            steering: { supported: !script.noSteer },
            olivercode: { autoReview: !!script.review, mcp: !!script.mcp },
          },
    };
  })
  .onRequest(
    "_olivercode/review_permission",
    z.object({ sessionId: z.string(), toolCallId: z.string() }),
    async () => {
      reviewReturned = Promise.withResolvers<void>();
      log("review");
      if (script.reviewAfter) await reviewGate.promise;
      log("review returned");
      reviewReturned.resolve();
      return {
        optionId:
          script.review === "allow" ? "allow:1" : script.review === "reject" ? "deny" : undefined,
      };
    },
  )
  .onRequest("auth/status", ({ signal }) =>
    hangs("auth/status", signal) ? forever() : { state: login },
  )
  .onRequest("logout", () => {
    login = "unauthenticated";
    log("logout");
    return {};
  })
  .onRequest("authenticate", ({ signal }) => {
    if (hangs("authenticate", signal)) return forever();
    login = "authenticated";
    log("login");
    return {};
  })
  .onRequest("quota/status", ({ signal }) => {
    if (hangs("quota/status", signal)) return forever();
    log("quota");
    return quota;
  })
  .onRequest("session/options", ({ signal }) =>
    hangs("session/options", signal) ? forever() : { configOptions },
  )
  .onRequest("session/new", async ({ params, client, signal }) => {
    if (hangs("session/new", signal)) return forever();
    configure(params.configOptions);
    if (params._meta?.testing) log(`text-only ${JSON.stringify(params._meta.testing)}`);
    attach(params.mcpServers);
    const sessionId = randomUUID();
    log(`new ${sessionId}`);
    if (script.compact)
      await client.notify("session/update", {
        sessionId,
        update: compactCommands,
      });
    return { sessionId, configOptions };
  })
  .onRequest("session/set_config_option", ({ params }) => {
    const item = configOptions.find((o) => o.id === params.configId);
    if (!item || typeof item.currentValue !== typeof params.value)
      throw new RequestError(-32602, "unknown setting");
    item.currentValue = params.value;
    log(`config ${params.configId} ${params.value}`);
    return { configOptions };
  })
  .onRequest("session/resume", async ({ params, client, signal }) => {
    if (hangs("session/resume", signal)) return forever();
    if (!readFileSync(logPath, "utf8").split("\n").includes(`new ${params.sessionId}`))
      throw new RequestError(-32002, "missing");
    configure(params.configOptions);
    attach(params.mcpServers);
    log(`resume ${params.sessionId}`);
    if (script.compact && !script.hideCompactOnResume)
      await client.notify("session/update", {
        sessionId: params.sessionId,
        update: compactCommands,
      });
    return { configOptions };
  })
  .onRequest("session/load", async ({ params, client, signal }) => {
    if (hangs("session/load", signal)) return forever();
    const { sessionId } = params;
    if (!readFileSync(logPath, "utf8").split("\n").includes(`new ${sessionId}`))
      throw new RequestError(-32002, "missing");
    configure(params.configOptions);
    attach(params.mcpServers);
    log(`resume ${sessionId}`);
    if (script.compact && !script.hideCompactOnResume)
      await client.notify("session/update", { sessionId, update: compactCommands });
    await client.notify("session/update", {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "replay" } },
    });
    return { configOptions };
  })
  .onRequest("session/fork", ({ params, signal }) => {
    if (hangs("session/fork", signal)) return forever();
    configure(params.configOptions);
    attach(params.mcpServers);
    if (script.refuseFork || params.cursorId !== "cursor-1")
      throw new RequestError(-32602, "cursor");
    log(`fork ${params.sessionId}`);
    const sessionId = randomUUID();
    log(`new ${sessionId}`);
    return { sessionId, configOptions };
  })
  .onRequest(
    "_session/steering",
    z.object({
      sessionId: z.string(),
      prompt: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })),
      _meta: z.object({ steering: z.object({ idleBehavior: z.literal("promptRequired") }) }),
    }),
    ({ params }) => {
      log(`steer ${params.prompt[0]?.text}`);
      if (script.uncertainSteer) throw new Error("no_acknowledgement");
      if (script.reviewAfter === "steer") reviewGate.resolve();
      if (params.prompt.length > 1) log(`steer-files ${JSON.stringify(params.prompt)}`);
      return { outcome: "injected" };
    },
  )
  .onNotification("session/cancel", () => {
    stopped = true;
    log("cancel");
    wake();
  })
  .onRequest("session/prompt", async ({ params, client }): Promise<PromptResponse> => {
    const { sessionId } = params;
    const update = (update: SessionUpdate) =>
      client.notify("session/update", { sessionId, update });
    const index = readFileSync(logPath, "utf8")
      .split("\n")
      .filter((line) => line === "prompt").length;
    log("prompt");
    if (params.prompt[0]?.type === "text" && params.prompt[0].text === "/compact")
      log(`compact ${sessionId}`);
    if (params.prompt.length > 1) log(`files ${JSON.stringify(params.prompt)}`);
    stopped = false;
    const mode = configOptions.find((o) => o.id === "mode")?.currentValue;
    const special =
      mode === "plan" ? script.planTurn : mode === "read" ? script.readTurn : undefined;
    for (const step of special ?? script.turns[index] ?? []) {
      if (stopped) break;
      switch (step.op) {
        case "mcp": {
          await Promise.all(
            Array.from({ length: step.count ?? 1 }, async () => {
              const reply = await tools?.call(step.name, step.args ?? {}, (limit) =>
                log(`limit ${limit}`),
              );
              log(`mcp ${step.name}${reply ? " ok" : " denied"}`);
            }),
          );
          break;
        }
        case "checkStatus":
        case "answerHelper": {
          const text = params.prompt.find((p) => p.type === "text")?.text ?? "";
          const helper = /"helper":"([a-f0-9-]+)"/.exec(text)?.[1];
          const status = await tools?.call("status", {
            helper,
            offset: step.op === "checkStatus" ? step.offset : undefined,
          });
          if (step.op === "checkStatus") {
            const valid = z
              .object({
                untrusted: z.object({
                  total: z.literal(step.total),
                  result: z.literal(step.result),
                  hasMore: z.literal(step.hasMore),
                }),
              })
              .safeParse(status).success;
            log(valid ? "status verified" : "status mismatch");
            break;
          }
          const request = z
            .object({ untrusted: z.object({ question: z.object({ request: z.string() }) }) })
            .safeParse(status).data?.untrusted.question.request;
          if (request)
            await tools?.call("answer", { helper, request, answer: { name: "帮手.txt" } });
          break;
        }
        case "native": {
          const notify = () =>
            update({
              sessionUpdate: "tool_call_update",
              toolCallId: "task",
              _meta: {
                olivercode: {
                  child: { childId: step.childId, title: "检查文件", state: step.state },
                },
              },
            });
          if (step.delayMs) setTimeout(() => void notify().catch(() => {}), step.delayMs);
          else await notify();
          break;
        }
        case "text":
        case "thought":
          await update({
            sessionUpdate: step.op === "text" ? "agent_message_chunk" : "agent_thought_chunk",
            content: { type: "text", text: step.text },
            messageId: step.messageId ?? "m1",
          });
          break;
        case "suggestion": {
          const notify = () =>
            update({
              sessionUpdate: "prompt_suggestions_update",
              suggestions: step.text ? [{ prompt: [{ type: "text", text: step.text }] }] : [],
            });
          if (step.delayMs) setTimeout(() => void notify().catch(() => {}), step.delayMs);
          else await notify();
          break;
        }
        case "modeDrift":
          await update({ sessionUpdate: "current_mode_update", currentModeId: "wrong" });
          break;
        case "markdown":
          await update({
            sessionUpdate: "plan_update",
            plan: { type: "markdown", planId: "proposal", content: step.text },
          });
          break;
        case "exitPlan": {
          const reply = await client.request("session/request_permission", {
            sessionId,
            toolCall: {
              toolCallId: "implementation",
              title: "开始做？",
              kind: "switch_mode",
              rawInput: { plan: step.text },
            },
            options: [
              { optionId: "start-work", kind: "allow_once", name: "开始做" },
              { optionId: "keep-plan", kind: "reject_once", name: "保留方案" },
            ],
          });
          log(`exit ${JSON.stringify(reply.outcome)}`);
          if (reply.outcome.outcome !== "selected" || reply.outcome.optionId !== "start-work")
            return { stopReason: "end_turn" };
          break;
        }
        case "marker": {
          const first = params.prompt[0];
          const nonce =
            first?.type === "text" && /本轮识别码 ([0-9a-f]{32})\n/.exec(first.text)?.[1];
          if (!nonce) throw new Error("expected turn id");
          const token = `[[OC:${nonce}:${step.value}]]`;
          const sample = step.quote ? `例如\n\x60\x60\x60\n${token}\n\x60\x60\x60` : token;
          for (const text of sample)
            await update({
              sessionUpdate: step.thought ? "agent_thought_chunk" : "agent_message_chunk",
              content: { type: "text", text },
              messageId: "marker",
            });
          break;
        }
        case "echo": {
          const first = params.prompt[0];
          if (first?.type === "text")
            await update({ sessionUpdate: "agent_message_chunk", content: first });
          break;
        }
        case "commands":
          await update({
            sessionUpdate: "available_commands_update",
            availableCommands: step.names.map((name) => ({ name, description: name })),
          });
          break;
        case "config":
          await update({
            sessionUpdate: "config_option_update",
            configOptions: configOptions.filter((o) => o.id !== "flag"),
          });
          break;
        case "plan": {
          const entries = [
            {
              content: "核对文件",
              priority: "high" as const,
              status: step.done ? ("completed" as const) : ("in_progress" as const),
            },
          ];
          await update({ sessionUpdate: "plan", entries });
          await update({
            sessionUpdate: "plan_update",
            plan: { type: "items", planId: "p", entries },
          });
          break;
        }
        case "tokens":
          await update({
            sessionUpdate: "token_usage",
            usage: {
              inputTokens: step.input,
              outputTokens: step.output,
              cachedReadTokens: step.cached,
              totalTokens: step.input + step.output,
            },
          });
          break;
        case "usage":
          await update({
            sessionUpdate: "usage_update",
            used: step.used ?? 150,
            size: step.size ?? 1024,
            cost: { amount: 0.002, currency: "USD" },
          });
          break;
        case "tool":
          await update({
            sessionUpdate: "tool_call",
            toolCallId: step.toolId ?? "tool",
            title: "写文件",
            rawInput: step.input,
            ...(step.details
              ? {
                  kind: "execute" as const,
                  locations: [{ path: "目录/文件" }],
                  content: [
                    { type: "diff" as const, path: "目录/文件", oldText: "原文", newText: "新文" },
                  ],
                }
              : {}),
            status: step.status ?? "in_progress",
          });
          break;
        case "write": {
          if (!step.name || /[\\/:]/.test(step.name) || /^\.git$/i.test(step.name))
            throw new Error("invalid_filename");
          const mode = configOptions.find((o) => o.id === "mode")?.currentValue;
          if (mode && mode !== "manual") throw new RequestError(-32603, "read only");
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
          reviewGate = Promise.withResolvers<void>();
          reviewReturned = undefined;
          const response = await client.request<
            RequestPermissionResponse,
            RequestPermissionRequest
          >("session/request_permission", {
            sessionId,
            toolCall: {
              title: step.title ?? "允许写文件？",
              toolCallId: step.toolId ?? "tool",
              kind: step.kind,
              locations: step.paths?.map((path) => ({ path })),
              content: step.diffs?.map((path) => ({
                type: "diff" as const,
                path,
                newText: "新内容",
              })),
              rawInput: step.input,
            },
            options: [
              { optionId: "allow:1", name: "仅这一次", kind: "allow_once" },
              ...(step.noReject
                ? []
                : [{ optionId: "deny", name: "不要", kind: "reject_once" as const }]),
            ],
          });
          log(`permission ${JSON.stringify(response.outcome)}`);
          if (script.reviewAfter === "permission") {
            // Send the delayed review before finishing the prompt. Otherwise
            // the client can tear down the child while the review is queued.
            reviewGate.resolve();
            await waitForReview();
          }
          if (step.keepGoing) break;
          if (response.outcome.outcome === "cancelled") return { stopReason: "cancelled" };
          if (response.outcome.optionId !== "allow:1") return { stopReason: "end_turn" };
          break;
        }
        case "question": {
          const result = await client.request("elicitation/create", {
            mode: "form",
            sessionId,
            message: "文件叫什么？",
            ...(script.answerFiles
              ? { _meta: { "olivercode/attachments": { files: true, images: true } } }
              : {}),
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
        case "burst": {
          // One pipe write puts the terminal condition behind already received
          // messages, without depending on how the OS coalesces adjacent writes.
          const line = (update: SessionUpdate) =>
            `${JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: { sessionId, update },
            })}\n`;
          const text = (text: string) =>
            line({
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text },
            });
          const tool = { toolCallId: "burst", title: "文件", status: "in_progress" as const };
          const request = JSON.stringify({
            jsonrpc: "2.0",
            id: "buffered",
            method: "session/request_permission",
            params: {
              sessionId,
              toolCall: tool,
              options: [{ optionId: "ok", name: "允许", kind: "allow_once" }],
            },
          });
          // An unknown request requires a reply. If malformed input behind it
          // has already failed the writer, the rest must still be dispatched.
          const extra =
            step.end === "bad"
              ? `${JSON.stringify({
                  jsonrpc: "2.0",
                  id: "unknown",
                  method: "_testing/unknown",
                  params: {},
                })}\n`
              : "";
          const frames = Array.from(
            { length: 10 },
            (_, n) => (n === 3 ? extra : "") + text(String(n)),
          ).join("");
          const cancelled = new Promise<void>((resolve) => {
            wake = resolve;
          });
          const late = text("late");
          // A message begun before the stop, but only completed after it,
          // must be ignored along with messages entirely after the stop.
          const suffix =
            step.end === "stop"
              ? `${request}\n${late.slice(0, 12)}`
              : line({ sessionUpdate: "tool_call", ...tool }) +
                (step.end === "bad" || step.end === "bad-exit" ? `{bad json\n${late}` : "");
          await new Promise<void>((resolve) =>
            process.stdout.write(frames + suffix, () => resolve()),
          );
          if (step.end === "bad") return forever();
          if (step.end === "crash" || step.end === "exit" || step.end === "bad-exit")
            process.exit(step.end === "crash" ? 29 : 0);
          if (step.end === "stop") {
            await cancelled;
            process.stdout.write(late.slice(12) + late);
            log("late");
          }
          break;
        }
        case "crash":
          process.exit(29);
          break;
        case "bad":
          process.stdout.write("{bad json\n");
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
tools?.close();

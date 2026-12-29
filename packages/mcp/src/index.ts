import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BrowserReply,
  type BrowserRequest,
  type DeviceRequest,
  ServiceError,
} from "@olivercode/contracts";
import { z } from "zod";
import { AppProblem, appDefinition, appInputError } from "./app.ts";
import { browserContent } from "./browser.ts";
import { deviceContent, deviceDefinitions } from "./devices.ts";
import { type Access, type Call, declarations, parseCall, type ToolMenu } from "./tools.ts";

export { createRenderTool } from "@olivercode/render";
export * from "./app.ts";
export type { Access, Call, ToolMenu } from "./tools.ts";
export { acceptsAnswer } from "./tools.ts";

// Only fixed text may cross the bridge, never an upstream exception or response.
function toolFailure(error: unknown) {
  const code = error instanceof ServiceError ? error.code : "";
  switch (code) {
    case "denied":
      return "用户没有同意这次调用。请等待用户决定。";
    case "login_required":
    case "login_failed":
    case "connect_missing":
      return "需要用户先登录外接工具或补齐私密值。";
    case "connect_review":
    case "plan_expired":
      return "工具说明或设置已变化，请用户重新试连并确认清单。";
    case "connect_input":
      return "调用参数不合要求，请核对工具编号、参数类型、大小和私密值。";
    case "connect_failed":
    case "connect_unavailable":
      return "外接工具没有回应或等待超时，请先检查是否已执行。";
    default:
      return "操作未获允许或已失效。不要重试。";
  }
}
export class HelperLimit extends Error {
  readonly reason: "busy" | "turn";
  constructor(reason: "busy" | "turn") {
    super(reason);
    this.reason = reason;
  }
}

export interface Bridge {
  command: string;
  script: string;
  browser?: {
    device?(request: DeviceRequest, signal: AbortSignal): Promise<BrowserReply>;
    call(request: BrowserRequest, signal: AbortSignal): Promise<BrowserReply>;
    revoke(taskId: string, turnId: string): void;
  };
}
type Handler = (call: Call, id: string, signal: AbortSignal) => Promise<unknown>;
const rpcId = z.union([z.int(), z.string().max(128)]);
const envelope = z.object({
  jsonrpc: z.literal("2.0"),
  id: rpcId.optional(),
  method: z.string(),
  params: z.unknown().optional(),
});
const protocols = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const digest = (value: string) => createHash("sha256").update(value).digest();

function rpc(socket: Socket, access: Access, handle: Handler, menu?: ToolMenu) {
  const pending = new Map<string, AbortController>();
  const seen = new Set<string>();
  let initialized = false;
  let calls = 0;
  socket.once("close", () => {
    for (const control of pending.values()) control.abort();
  });
  return async (line: string) => {
    const request = envelope.safeParse(JSON.parse(line)).data;
    if (!request || ++calls > 1024) return socket.destroy();
    const { id, method, params } = request;
    if (id === undefined) {
      if (method === "notifications/cancelled") {
        const target = z.object({ requestId: rpcId }).safeParse(params).data;
        if (target) pending.get(JSON.stringify(target.requestId))?.abort();
      }
      return;
    }
    const key = JSON.stringify(id);
    function send(data: object) {
      if (socket.destroyed) return;
      const message = JSON.stringify({ jsonrpc: "2.0", id, ...data });
      if (Buffer.byteLength(message) > 65536 || socket.writableLength > 262144) socket.destroy();
      else socket.write(`${message}\n`);
    }
    const fail = (code = -32602) => send({ error: { code, message: "Request refused" } });
    if (seen.has(key)) return fail(-32600);
    seen.add(key);
    if (method === "ping") return send({ result: {} });
    if (!initialized && method === "initialize") {
      const version = z.object({ protocolVersion: z.string() }).safeParse(params)
        .data?.protocolVersion;
      if (!version) return fail();
      initialized = true;
      return send({
        result: {
          protocolVersion: protocols.includes(version) ? version : protocols[0],
          capabilities: { tools: {} },
          serverInfo: { name: "olivercode", version: "1" },
        },
      });
    }
    if (!initialized) return fail(-32600);
    if (method === "tools/list") return send({ result: { tools: declarations(access, menu) } });
    if (method !== "tools/call") return fail(-32601);
    const call = parseCall(params, access, menu);
    if (!call && z.object({ name: z.literal("html_render") }).safeParse(params).success)
      return send({
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text:
                access !== "write" || menu?.hidden?.includes("html_render")
                  ? "此任务当前不能展示图表。请改用文字说明。"
                  : "图表参数不符合格式。请对照工具里的 kind、数量限制、标题和说明，饼图合计要大于零，流程编号从 1 开始并且不能超出步骤数。",
            },
          ],
        },
      });
    if (
      !call &&
      menu?.gateway &&
      access === "write" &&
      z.object({ name: z.enum(["tool_call", "tool_search"]) }).safeParse(params).success
    )
      return send({
        result: {
          isError: true,
          content: [{ type: "text", text: toolFailure(new ServiceError("connect_input")) }],
        },
      });
    if (!call && z.object({ name: z.literal("app") }).safeParse(params).success) {
      const input = z.object({ arguments: appDefinition.schema }).safeParse(params);
      return send({
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: menu?.hidden?.includes("app")
                ? "操作软件已关闭，请用户在内置工具中查看。"
                : input.error
                  ? appInputError(input.error, "app")
                  : "请用空对象查目录，只传 name 查格式，用 name 和 args 对象执行。",
            },
          ],
        },
      });
    }
    if (!call || pending.size >= 8) return fail();
    const control = new AbortController();
    pending.set(key, control);
    try {
      const value = await handle(call, key, control.signal);
      if (Object.hasOwn(deviceDefinitions, call.name) && !control.signal.aborted)
        return send({ result: deviceContent(value) });
      if (call.name === "browser" && !control.signal.aborted) {
        return send({ result: browserContent(value) });
      }
      const result = JSON.stringify(value);
      if (!control.signal.aborted && result && Buffer.byteLength(result) < 28000)
        send({ result: { content: [{ type: "text", text: result }] } });
      else fail();
    } catch (error) {
      const text =
        call.name === "html_render" &&
        error instanceof ServiceError &&
        error.code === "invalid_visual"
          ? "网页片段含不支持的标签或属性、标签未配对，或内容太复杂。请只保留简短的静态内容，去掉脚本、事件和外部资源，或改用文字说明。"
          : call.name === "app" && error instanceof AppProblem
            ? error.message
            : error instanceof HelperLimit
              ? error.reason === "busy"
                ? "已有 4 个帮手在忙，结束本轮等帮手做完再派。"
                : "主任务本轮已派 6 个帮手，本轮不能再派。"
              : call.name === "request_secret"
                ? "用户没有提供密钥或私密卡已过期。请停下这项操作，等用户决定，不要在对话中索要明文。"
                : call.name === "tool_call" || call.name === "tool_search"
                  ? toolFailure(error)
                  : "操作未获允许或已失效。不要重试。";
      send({
        result: {
          isError: true,
          content: [{ type: "text", text }],
        },
      });
    } finally {
      pending.delete(key);
    }
  };
}

// One private endpoint per session. Consume the ticket before parsing any JSON,
// then stop accepting connections. No TCP fallback, including on Windows.
export async function openBridge(
  bridge: Bridge,
  access: Access,
  handle: Handler,
  lifetime: AbortSignal,
  menu?: ToolMenu,
  disconnected?: () => void,
) {
  const dir =
    process.platform === "win32"
      ? undefined
      : await mkdtemp(join(Buffer.byteLength(tmpdir()) < 80 ? tmpdir() : "/tmp", "oc-"));
  const path = dir ? join(dir, "m") : `\\\\.\\pipe\\oc-${randomBytes(24).toString("hex")}`;
  const token = randomBytes(32).toString("hex");
  const hash = digest(token);
  let consumed = false;
  let closed = false;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    if (consumed || closed || sockets.size >= 8) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.setTimeout(5000, () => socket.destroy());
    socket.once("close", () => sockets.delete(socket)).on("error", () => socket.destroy());
    let dispatch: ReturnType<typeof rpc> | undefined;
    let buffer = "";
    socket.setEncoding("utf8").on("data", (chunk: string) => {
      buffer += chunk;
      for (let n = buffer.indexOf("\n"); n >= 0; n = buffer.indexOf("\n")) {
        if (n > 32768) return socket.destroy();
        const line = buffer.slice(0, n);
        buffer = buffer.slice(n + 1);
        if (!dispatch) {
          if (closed || consumed || !timingSafeEqual(hash, digest(line))) return socket.destroy();
          consumed = true;
          clearTimeout(expires);
          server.close();
          for (const other of sockets) if (other !== socket) other.destroy();
          socket.setTimeout(0);
          socket.once("close", close);
          dispatch = rpc(socket, access, handle, menu);
        } else void dispatch(line).catch(() => socket.destroy());
      }
      if (buffer.length > 32768) return socket.destroy();
    });
  });
  const expires = setTimeout(close, 60000).unref();
  function close() {
    if (closed) return;
    closed = true;
    disconnected?.();
    clearTimeout(expires);
    lifetime.removeEventListener("abort", close);
    for (const socket of sockets) socket.destroy();
    if (server.listening) server.close();
    if (dir) void rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        server.on("error", close);
        resolve();
      });
    });
    lifetime.throwIfAborted();
    lifetime.addEventListener("abort", close, { once: true });
    return {
      close,
      server: {
        name: "olivercode",
        command: bridge.command,
        args: [bridge.script],
        env: [
          { name: "ELECTRON_RUN_AS_NODE", value: "1" },
          { name: "OC_PIPE", value: path },
          { name: "OC_TICKET", value: token },
        ],
      },
    };
  } catch {
    close();
    return undefined;
  }
}
export * from "./app-environment.ts";
export * from "./app-flows.ts";
export * from "./app-policy.ts";
export * from "./app-remote.ts";
export * from "./app-services.ts";

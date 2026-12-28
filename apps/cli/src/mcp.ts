import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { OutsideAction, ServiceError } from "@olivercode/contracts";
import { z } from "zod";
import { dial, version } from "../../host/src/channel.ts";

type Peer = Pick<Awaited<ReturnType<typeof dial>>, "call" | "close">;
const descriptions: Record<OutsideAction["name"], string> = {
  list_tasks: "列出获准项目的任务。after 是包含边界的 Unix 毫秒。",
  read_task: "读取对话。after 是包含边界的 Unix 毫秒，按消息 id 去重。用 cursor 取下一页。",
  wait_task: "等指定轮结束或需要人处理。仍在进行会返回 pending，继续用相同 turnId 等待。",
  get_result: "用原 requestId 找回结果，不会重新派任务。uncertain 时先核对列表。",
  start_task:
    "在获准项目用默认 AI 建任务。允许了多个项目时用 projectDir 指明，值见 list_tasks。为每次操作分配独立 requestId，重试沿用。",
  send_message: "给空闲任务发新消息，不能代替用户回答或同意。重试沿用 requestId。",
  stop_task: "停止指定任务。重试沿用 requestId。",
};
const readOnly = new Set(["list_tasks", "read_task", "wait_task", "get_result"]);
const tools = OutsideAction.options.map((schema) => {
  const name = schema.shape.name.value;
  const { name: _, ...shape } = schema.shape;
  const { $schema: _version, ...inputSchema } = z.toJSONSchema(z.strictObject(shape), {
    target: "draft-7",
  });
  return { name, description: descriptions[name], inputSchema };
});
const rpcId = z.union([z.string(), z.int()]);
const envelope = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.string(),
  id: rpcId.optional(),
  params: z.unknown().optional(),
});
const init = z.object({
  protocolVersion: z.string(),
  clientInfo: z.object({ name: z.string().trim().min(1).max(90) }),
});
const call = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  _meta: z.object({ progressToken: rpcId.optional() }).optional(),
});
const supported = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const errors: Record<string, string> = {
  outside_denied: "连接未获允许、已失效或操作超出权限。请回到 OliverCode 核对应用授权。",
  managed_policy: "组织规则禁止这个连接。请联系管理员。",
  outside_unknown: "找不到该任务、轮次或请求。请核对项目和编号。",
  command_id_reused: "请求编号已用于另一项操作。先用 get_result 核对原结果。",
  outside_project: "请用 projectDir 指明在哪个获准的项目里做，值见 list_tasks。",
  outside_private: "消息含疑似凭据。请移除私密值后再发。",
  agent_unavailable: "请在 OliverCode 为此项目设置可用的 AI。",
  untrusted_project: "请在 OliverCode 重新确认项目位置和信任。",
  invalid_transition: "这个任务正在进行或等待用户处理。请先等它结束。",
  engine_unavailable: "本机服务已断开。请打开 OliverCode 再连接，用原请求编号查询结果。",
};
export function mcpSession(peer: Peer, key: string, write: (message: object) => void) {
  let client: string | undefined;
  const running = new Map<string | number, AbortController>();
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    for (const item of running.values()) item.abort();
    peer.close();
  }
  async function invoke(method: "access" | "perform", action?: OutsideAction) {
    return (await peer.call({
      service: "outside",
      method,
      input: { client, key, ...(action ? { action } : {}) },
    })) as Record<string, unknown>;
  }
  async function receive(line: string) {
    let id: string | number | undefined;
    const send = (body: object) => {
      if (!closed) write({ jsonrpc: "2.0", id: id ?? null, ...body });
    };
    const error = (code: number, message = "请求格式不正确。请核对工具和参数。") =>
      send({ error: { code, message } });
    let control: AbortController | undefined;
    try {
      const req = envelope.parse(JSON.parse(line));
      id = req.id;
      if (id === undefined) {
        if (req.method === "notifications/cancelled") {
          const cancel = z.object({ requestId: rpcId }).safeParse(req.params).data;
          if (cancel) running.get(cancel.requestId)?.abort();
        }
        return;
      }
      if (running.has(id)) return error(-32600);
      control = new AbortController();
      running.set(id, control);
      const { signal } = control;
      if (req.method === "ping") return send({ result: {} });
      if (req.method === "initialize" && !client) {
        const params = init.parse(req.params);
        client = params.clientInfo.name;
        await invoke("access");
        return send({
          result: {
            protocolVersion: supported.includes(params.protocolVersion)
              ? params.protocolVersion
              : supported[0],
            capabilities: { tools: {} },
            serverInfo: { name: "olivercode", version },
          },
        });
      }
      if (!client) return error(-32600);
      if (req.method === "tools/list") {
        for (;;) {
          signal.throwIfAborted();
          const result = await invoke("access");
          if (result.permission)
            return send({
              result: {
                tools: tools.filter((t) => result.permission === "operate" || readOnly.has(t.name)),
              },
            });
          await delay(400, undefined, { signal });
        }
      }
      if (req.method !== "tools/call") return error(-32601);
      const params = call.parse(req.params);
      if (params.arguments && Object.hasOwn(params.arguments, "name")) return error(-32602);
      const action = OutsideAction.parse({ ...params.arguments, name: params.name });
      const progressToken = params._meta?.progressToken;
      const start = Date.now();
      let progress = 0;
      for (;;) {
        signal.throwIfAborted();
        const value = await invoke("perform", action);
        signal.throwIfAborted();
        if (action.name !== "wait_task" || !value.pending || Date.now() - start >= 25000)
          return send({
            result: {
              content: [{ type: "text", text: JSON.stringify(value) }],
              structuredContent: value,
            },
          });
        if (typeof value.turnId === "string") action.turnId = value.turnId;
        if (progressToken !== undefined && !closed)
          write({
            jsonrpc: "2.0",
            method: "notifications/progress",
            params: { progressToken, progress: ++progress, message: value.state },
          });
        await delay(1000, undefined, { signal });
      }
    } catch (e) {
      if (control?.signal.aborted) return;
      if (e instanceof SyntaxError) return error(-32700);
      if (e instanceof z.ZodError) return error(-32602);
      const code = e instanceof ServiceError ? e.code : "";
      error(
        -32001,
        errors[code] ?? "无法完成操作。请核对 OliverCode 中的授权、任务进度和原请求编号。",
      );
    } finally {
      if (control && id !== undefined) running.delete(id);
    }
  }
  return { receive, close };
}

export async function runMcp(root: string) {
  const key = process.env.OLIVERCODE_MCP_KEY;
  delete process.env.OLIVERCODE_MCP_KEY;
  if (!key || !/^[a-f0-9]{64}$/.test(key)) {
    process.stderr.write("请在 OliverCode 的「让别的 AI 用」复制本应用专用配置。\n");
    return 1;
  }
  const peer = await dial(root).catch(() => undefined);
  if (!peer) {
    process.stderr.write("请先打开 OliverCode 并确认本机服务可用。\n");
    return 1;
  }
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  const session = mcpSession(peer, key, (value) =>
    process.stdout.write(`${JSON.stringify(value)}\n`),
  );
  const stop = () => {
    session.close();
    lines.close();
  };
  process.stdout.on("error", stop);
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    for await (const line of lines) if (line.trim()) void session.receive(line);
  } finally {
    session.close();
  }
  return 0;
}

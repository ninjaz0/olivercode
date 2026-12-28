// Exercise the actual stdio executable supplied in the ACP session, including
// cancellation on stdin EOF. Never log its environment or tool responses.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { z } from "zod";

const config = z.object({
  name: z.literal("olivercode"),
  command: z.string(),
  args: z.array(z.string()),
  env: z.array(z.object({ name: z.string(), value: z.string() })),
});
const response = z.object({
  id: z.int(),
  result: z
    .object({
      isError: z.boolean().optional(),
      content: z.array(z.object({ text: z.string() })).optional(),
    })
    .optional(),
});
export function testingTools(input: unknown) {
  const server = z.array(config).safeParse(input).data?.[0];
  if (!server) return;
  const child = spawn(server.command, server.args, {
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
    env: {
      ...process.env,
      ...Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
    },
  });
  let seq = 0;
  type Reply = z.infer<typeof response>["result"];
  const queue = new Map<number, (reply: Reply) => void>();
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const reply = response.parse(JSON.parse(line));
    queue.get(reply.id)?.(reply.result);
    queue.delete(reply.id);
  });
  const done = () => {
    for (const resolve of queue.values()) resolve(undefined);
    queue.clear();
    lines.close();
  };
  child.once("exit", done).on("error", done);
  child.stdin.on("error", done);
  function send(method: string, params: object) {
    return new Promise<Reply>((resolve) => {
      if (!child.stdin.writable) return resolve(undefined);
      const id = ++seq;
      queue.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, id, params })}\n`);
    });
  }
  const ready = send("initialize", {
    protocolVersion: "2025-06-18",
    clientInfo: { name: "fake", version: "1" },
    capabilities: {},
  });
  return {
    async call(name: string, args: object, limit?: (reason: "busy" | "turn") => void) {
      if (!(await ready)) return;
      const reply = await send("tools/call", { name, arguments: args });
      const text = reply?.content?.[0]?.text;
      if (text && !reply?.isError) return JSON.parse(text) as unknown;
      if (reply?.isError && text?.startsWith("已有 4 个帮手在忙")) limit?.("busy");
      if (reply?.isError && text?.startsWith("主任务本轮已派 6 个帮手")) limit?.("turn");
    },
    close() {
      child.stdin.end();
    },
  };
}

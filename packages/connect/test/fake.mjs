import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";

const [trace] = process.argv.slice(2);
const log = (line) => {
  if (trace) appendFileSync(trace, `${line}\n`);
};
log(`started ${process.pid}`);
process.stderr.write("private diagnostics\n");
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, error, result: answer } = JSON.parse(line);
  if (!method) {
    log(JSON.stringify({ id, error, result: answer }));
    continue;
  }
  if (method === "initialize" && process.env.OCFIXTURE === "wait") continue;
  if (method === "initialize" && process.env.OCFIXTURE === "mixed") {
    process.stdout.write("ready to serve\n");
    for (const name of ["ping", "roots/list"])
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: name, method: name })}\n`);
  }
  if (id === undefined) continue;
  let result = {};
  if (method === "initialize") result = { protocolVersion: params.protocolVersion };
  if (method === "tools/list") {
    const changed = trace && existsSync(`${trace}.changed`);
    const note = changed ? "说明改变" : "查找文章";
    const item = {
      name: "search",
      inputSchema: { type: "object", properties: { q: { type: "string" } } },
      description: note,
      annotations: { readOnlyHint: true },
    };
    result =
      process.env.OCFIXTURE === "mixed"
        ? {
            tools: [
              { ...item, name: "info1", description: `true info 1 ${"文".repeat(5000)}` },
              {
                ...item,
                name: "large",
                inputSchema: { type: "object", description: "x".repeat(25 * 1024) },
              },
            ],
          }
        : params.cursor
          ? {
              tools: [
                { ...item, name: "write", _meta: { ui: { resourceUri: "ui://demo/table" } } },
              ],
            }
          : { tools: [item], nextCursor: "second" };
  }
  if (method === "tools/call") {
    log(`called ${params.name}`);
    const q = params.arguments.q;
    if (q === "exit") process.exit(1);
    if (q === "wait") continue;
    const text =
      q === "large"
        ? "你".repeat(20000)
        : JSON.stringify([Object.keys(process.env).sort(), process.env.VALUE, process.cwd(), q]);
    result =
      q === "missing"
        ? { isError: true, content: [{ type: "text", text: "没有名叫 missing 的文章" }] }
        : {
            content: [{ type: "text", text }],
            structuredContent:
              params.name === "write" ? { query: q, source: process.env.VALUE } : undefined,
          };
  }
  if (method === "resources/read")
    result = {
      contents: [
        {
          uri: params.uri,
          mimeType: "text/html;profile=mcp-app",
          text: "<table><tr><td>结果</td></tr></table>",
        },
      ],
    };
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

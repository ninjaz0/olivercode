import type { AppClient } from "@olivercode/contracts";
import { ToolRpc as rpc, ToolArguments as tool } from "@olivercode/contracts";

type Page = Awaited<ReturnType<AppClient["connect"]["showApp"]>>;

export function appProtocol(
  page: Page,
  send: (message: object) => void,
  run: (
    arg: Pick<Parameters<AppClient["connect"]["appAction"]>[0], "args" | "tool">,
  ) => ReturnType<AppClient["connect"]["appAction"]>,
  onEscape: () => void,
) {
  let active = true,
    initialized = false,
    busy = false;
  function emit(message: object) {
    if (active) send({ jsonrpc: "2.0", ...message });
  }
  return {
    close() {
      active = false;
    },
    async receive(data: unknown) {
      if (!active) return;
      const request = rpc.safeParse(data).data;
      if (!request) return;
      const { id, method, params } = request;
      const reject = () =>
        emit({ id, error: { code: -32602, message: "操作已取消、已过期或不在授权范围内。" } });
      if (method === "ui/notifications/escape") {
        onEscape();
        return;
      }
      if (method === "ui/initialize" && id !== undefined && !initialized) {
        initialized = true;
        emit({
          id,
          result: {
            protocolVersion: "2026-01-26",
            hostInfo: { name: "OliverCode", version: "1" },
            hostCapabilities: page.live ? { serverTools: { listChanged: false } } : {},
            hostContext: { displayMode: "inline", locale: "zh-CN" },
          },
        });
        return;
      }
      if (initialized && method === "ui/notifications/initialized") {
        emit({
          method: "ui/notifications/tool-input",
          params: { arguments: JSON.parse(page.input ?? "{}") },
        });
        emit({
          method: "ui/notifications/tool-result",
          params: {
            content: [{ type: "text", text: page.initial ?? "" }],
            structuredContent: page.structuredContent,
          },
        });
        return;
      }
      if (id === undefined) return;
      if (!initialized || !page.live || method !== "tools/call" || busy) return reject();
      const args = tool.safeParse(params).data;
      if (!args || args.name !== page.tool || JSON.stringify(args.arguments).length > 24576)
        return reject();
      busy = true;
      try {
        const result = await run({ tool: args.name, args: args.arguments });
        emit({
          id,
          result: {
            isError: result.isError,
            content: [{ type: "text", text: result.text }],
            structuredContent: result.structuredContent,
          },
        });
      } catch {
        reject();
      } finally {
        busy = false;
      }
    },
  };
}

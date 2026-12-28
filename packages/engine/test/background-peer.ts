// Synthetic stdio protocol peer. Never launches a shell or an assistant.
import { createInterface } from "node:readline";

const send = (frame: object) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
const update = (data: object) =>
  send({ method: "session/update", params: { sessionId: "session", update: data } });
const toolCallId = "cmd";
const asyncTaskId = "job";
let promptId: unknown;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const reply = (result: object) => send({ id, result });
  switch (method) {
    case "initialize":
      reply({
        protocolVersion: 1,
        agentInfo: { name: "synthetic", version: "0.120.1" },
        agentCapabilities: { sessionCapabilities: { resume: {} } },
        _meta: { steering: { supported: true }, ...params.clientCapabilities._meta },
      });
      break;
    case "session/new":
      reply({ sessionId: "session", configOptions: [] });
      break;
    case "session/prompt":
      promptId = id;
      update({
        sessionUpdate: "tool_call",
        toolCallId,
        kind: "execute",
        title: "检查进度",
        status: "in_progress",
        rawInput: { command: "slow" },
      });
      update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
      update({
        sessionUpdate: "async_task_spawned",
        asyncTaskId,
        toolCallId,
        name: "slow",
        taskType: "shell",
        canStop: true,
      });
      update({
        sessionUpdate: "tool_call_update",
        toolCallId,
        _meta: { terminal_output: { terminal_id: toolCallId, data: "一" } },
      });
      update({
        sessionUpdate: "tool_call_update",
        toolCallId,
        _meta: { terminal_output_delta: { terminal_id: toolCallId, data: "二" } },
      });
      break;
    case "_session/steering":
      reply({ outcome: "injected" });
      break;
    case "_session/async_task/stop":
      if (params.sessionId !== "session" || params.asyncTaskId !== asyncTaskId)
        reply({ stopped: false });
      else {
        update({
          sessionUpdate: "async_task_state_update",
          asyncTaskId,
          state: "stopped",
          summary: "进程已结束",
        });
        reply({ stopped: true });
        update({
          sessionUpdate: "tool_call_update",
          toolCallId,
          _meta: { terminal_output_delta: { terminal_id: toolCallId, data: "三" } },
        });
        update({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "父任务继续" },
        });
        send({ id: promptId, result: { stopReason: "end_turn" } });
      }
      break;
    default:
      if (id !== undefined) reply({});
  }
}

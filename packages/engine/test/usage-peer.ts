// Minimal synthetic ACP peer for the real transport, including cancellation.
import { createInterface } from "node:readline";

const model = "gpt-6.3-astra";
const send = (data: object) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...data })}\n`);
const update = (update: object) =>
  send({ method: "session/update", params: { sessionId: "session", update } });
const call = {
  sessionUpdate: "token_usage",
  usage: {
    inputTokens: 100,
    cachedReadTokens: 60,
    cachedWriteTokens: 5,
    outputTokens: 10,
    thoughtTokens: 8,
    totalTokens: 110,
  },
};
function cumulative(n: number) {
  return {
    sessionUpdate: "usage_update",
    used: 200,
    size: 200000,
    cumulativeUsage: {
      inputTokens: n * 100,
      cachedReadTokens: n * 60,
      cachedWriteTokens: n * 5,
      outputTokens: n * 10,
      totalTokens: n * 110,
    },
  };
}
const count = {
  inputTokens: 70,
  cachedInputTokens: 120,
  cacheWriteInputTokens: 10,
  outputTokens: 20,
  totalTokens: 220,
};
const quota = { token_count: count, model_usage: [{ model, token_count: count }] };
const configOptions = [
  {
    id: "fast-mode",
    type: "select",
    category: "speed",
    name: "Speed",
    currentValue: "fast",
    options: [{ value: "fast", name: "Fast" }],
  },
];
let pending: number | undefined;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  const reply = (result: object) => send({ id, result });
  switch (method) {
    case "initialize":
      reply({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } });
      break;
    case "session/new":
      reply({ sessionId: "session", configOptions });
      break;
    case "session/resume":
      update(call);
      reply({ configOptions });
      break;
    case "session/prompt": {
      const text = params.prompt[0].text;
      if (text === "cold" || text === "unknown") {
        update({
          ...call,
          model,
          usage: {
            ...call.usage,
            cachedReadTokens: text === "cold" ? 0 : undefined,
            cachedWriteTokens: 0,
          },
        });
        reply({ stopReason: "end_turn" });
      } else if (text === "fail") {
        update({ ...call, model });
        send({ id, error: { code: -32603, message: "failed" } });
      } else if (text === "stop") {
        pending = id;
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ready" } });
      } else if (text === "/compact") {
        update({ sessionUpdate: "usage_update", used: 12, size: 200000 });
        reply({ stopReason: "end_turn" });
      } else if (text === "after-stop") {
        update(cumulative(11));
        reply({ stopReason: "end_turn" });
      } else if (text === "result") {
        reply({ stopReason: "end_turn", _meta: { quota } });
      } else {
        update({
          sessionUpdate: "available_commands_update",
          availableCommands: [{ name: "compact", description: "shorten" }],
        });
        update(call);
        update({ sessionUpdate: "usage_update", used: 111, size: 200000 });
        update(call);
        update({ sessionUpdate: "usage_update", used: 222, size: 200000 });
        reply({ stopReason: "end_turn", _meta: { quota } });
      }
      break;
    }
    case "session/cancel":
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "late" } });
      update({ ...call, model });
      update(cumulative(10));
      send({ id: pending, result: { stopReason: "cancelled", _meta: { quota } } });
      break;
    default:
      if (id !== undefined) reply({});
  }
}

// Only synthetic ACP frames, never an adapter import or CLI. The same data
// file drives the handshake, setup and both sides of each interaction.
import assert from "node:assert/strict";
import { appendFileSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import {
  AgentApp,
  type CreateElicitationRequest,
  type InitializeResponse,
  ndJsonStream,
  type PromptResponse,
  type QuotaStatusResponse,
  RequestError,
  type RequestPermissionRequest,
  type SessionConfigOption,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";

type Frame =
  | { update: SessionUpdate }
  | { permission: RequestPermissionRequest; expect: string }
  | { question: CreateElicitationRequest; expect: unknown }
  | { quota: QuotaStatusResponse }
  | { write: string }
  | { error: { code: number; message: string; data?: unknown } }
  | { result: PromptResponse };
type Fixture = {
  initialize: InitializeResponse;
  configOptions: SessionConfigOption[];
  quota: QuotaStatusResponse;
  turns: Record<string, Frame[]>;
};

const [dir, name, override] = process.argv.slice(2);
assert.ok(dir && (name === "codex" || name === "claude"));
const log = (entry: string) => appendFileSync(join(dir, "trace"), `${entry}\n`);
const filename = join(process.cwd(), "样例 文件.txt");
const file = new URL(`../fixtures/${name}.json`, import.meta.url);
const fixture: Fixture = JSON.parse(readFileSync(file, "utf8"), (_, value) =>
  value === "$file" ? filename : value === "$cwd" ? process.cwd() : value,
);
const { configOptions } = fixture;
const configure = (
  method: string,
  entries?: { configId: string; value: string | boolean }[] | null,
) => {
  log(`${method} mode=${entries?.find((e) => e.configId === "mode")?.value}`);
  for (const { configId, value } of entries ?? []) {
    if (configId === "collaboration_mode") log(`${method} collaboration=${value}`);
    const option = configOptions.find((o) => o.id === configId);
    if (option && override !== "ignore") option.currentValue = value;
  }
  return { configOptions };
};

const app = new AgentApp()
  .onRequest("initialize", ({ params }) => {
    assert.equal(params.protocolVersion, 1);
    assert.ok(params.clientCapabilities?.elicitation?.form);
    assert.ok(params.clientCapabilities?.session?.cursors);
    assert.ok(params.clientCapabilities?.plan);
    return fixture.initialize;
  })
  .onRequest("auth/status", () => ({ state: "authenticated" }))
  .onRequest("logout", () => ({}))
  .onRequest("quota/status", () => fixture.quota)
  .onRequest("session/options", () => ({ configOptions }))
  .onRequest("session/new", ({ params }) => {
    if (params._meta) log(`new meta=${JSON.stringify(params._meta)}`);
    return { sessionId: "session-1", ...configure("new", params.configOptions) };
  })
  .onRequest("session/resume", ({ params }) => {
    if (params._meta) log(`resume meta=${JSON.stringify(params._meta)}`);
    return configure("resume", params.configOptions);
  })
  .onRequest("session/fork", ({ params }) => ({
    sessionId: "session-2",
    ...configure("fork", params.configOptions),
  }))
  .onRequest("session/set_config_option", ({ params }) => configure("set", [params]))
  .onRequest("session/prompt", async ({ params, client }): Promise<PromptResponse> => {
    const first = params.prompt[0];
    const scenario = first?.type === "text" ? first.text : "";
    const { sessionId } = params;
    log(`prompt ${scenario}`);
    const frames = fixture.turns[scenario.startsWith("请直接回答") ? "proposal" : scenario];
    assert.ok(Array.isArray(frames));
    for (const frame of frames) {
      if ("update" in frame)
        await client.notify("session/update", { sessionId, update: frame.update });
      else if ("quota" in frame) await client.notify("quota/status_update", frame.quota);
      else if ("permission" in frame) {
        const response = await client.request("session/request_permission", {
          ...frame.permission,
          sessionId,
        });
        log(`permission ${JSON.stringify(response.outcome)}`);
        assert.deepEqual(response.outcome, { outcome: "selected", optionId: frame.expect });
      } else if ("question" in frame) {
        const response = await client.request("elicitation/create", frame.question);
        log(`answer ${JSON.stringify(response)}`);
        assert.deepEqual(response, frame.expect);
      } else if ("write" in frame) {
        // Only the prepared, single-link regular file in this test's workspace.
        const current = lstatSync(filename);
        assert.ok(current.isFile() && current.nlink === 1);
        writeFileSync(filename, frame.write);
      } else if ("error" in frame) {
        const { code, message, data } = frame.error;
        throw new RequestError(code, message, data);
      } else return frame.result;
    }
    return { stopReason: "end_turn" };
  });
const connection = app.connect(
  ndJsonStream(
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
  ),
);
await connection.closed;

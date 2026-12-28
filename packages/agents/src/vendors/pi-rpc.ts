import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Settings } from "@olivercode/contracts";
import type { Launch } from "../config.ts";
import {
  type Agent,
  AgentError,
  type AgentFactory,
  type AgentSink,
  checkSettings,
  initialStatus,
} from "../port.ts";
import { endTree, startChild } from "../process.ts";
import { piArguments, piFlags } from "./pi.ts";

type RecordValue = Record<string, unknown>;
function record(data: unknown): RecordValue {
  return data && typeof data === "object" && !Array.isArray(data) ? (data as RecordValue) : {};
}

function modelKey(model: RecordValue) {
  if (
    typeof model.provider !== "string" ||
    typeof model.id !== "string" ||
    !model.provider ||
    !model.id ||
    model.provider.includes("/")
  )
    return;
  return model.provider + "/" + model.id;
}

function safeName(name: string) {
  return /^[a-z0-9_-][a-z0-9._-]{0,240}\.jsonl$/i.test(name);
}
async function unsupported(): Promise<never> {
  throw new AgentError("unsupported");
}

// Run outside the project even for probes. Each instance/project has its own
// session directory. Pi's extension confirm is not a pre-execution policy.
export function piFactory(launch: Launch, start = startChild): AgentFactory {
  function create(cwd: string, emit: AgentSink): Agent {
    const status = initialStatus(launch.id, launch.name);
    const pending = new Map<
      string,
      { command: string; done: (data: RecordValue) => void; fail: (error: AgentError) => void }
    >();
    const confirmations = new Map<string, string>();
    let child: ReturnType<typeof startChild> | undefined;
    let root = "";
    let closed = false;
    let opening: Promise<void> | undefined;
    let attached = false;
    let active: ((reason: string) => void) | undefined;
    let failed = false;
    let stopping = false;
    let sequence = 0;
    function write(data: RecordValue) {
      if (!child || closed || !child.stdin.writable) throw new AgentError("transport_lost");
      child.stdin.write(JSON.stringify(data) + "\n");
    }
    function call(
      command: string,
      args: RecordValue = {},
      timeout = launch.requestMs ?? launch.responseMs ?? 15000,
    ) {
      return new Promise<RecordValue>((resolve, reject) => {
        const id = String(++sequence);
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new AgentError("timeout"));
        }, timeout);
        pending.set(id, {
          command,
          done(data) {
            clearTimeout(timer);
            resolve(data);
          },
          fail(error) {
            clearTimeout(timer);
            reject(error);
          },
        });
        try {
          write({ ...args, type: command, id });
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          reject(error);
        }
      });
    }
    function finish(reason: string) {
      if (!active) return;
      for (const requestId of confirmations.keys()) emit({ type: "cancel_request", requestId });
      confirmations.clear();
      emit({ type: "end", reason });
      active(reason);
      active = undefined;
    }
    function lost() {
      for (const item of pending.values()) item.fail(new AgentError("transport_lost"));
      pending.clear();
      finish(stopping ? "cancelled" : "transport_lost");
    }
    function confirm(requestId: string, allowed: boolean) {
      const id = confirmations.get(requestId);
      if (!id) return;
      confirmations.delete(requestId);
      write({ type: "extension_ui_response", id, confirmed: allowed });
    }
    function receive(row: RecordValue) {
      if (row.type === "response" && typeof row.id === "string") {
        const item = pending.get(row.id);
        if (!item || item.command !== row.command) return;
        pending.delete(row.id);
        if (row.success === true) item.done(record(row.data));
        else item.fail(new AgentError("agent_failed"));
        return;
      }
      if (row.type === "extension_ui_request" && typeof row.id === "string") {
        if (row.method === "confirm" && active && !stopping && confirmations.size === 0) {
          const requestId = randomUUID();
          confirmations.set(requestId, row.id);
          const text = [row.title, row.message]
            .filter((v) => typeof v === "string")
            .join(" · ")
            .slice(0, 2048);
          emit({
            type: "approval",
            approval: {
              requestId,
              title: text || "Pi 请求确认",
              status: "pending",
              paths: [],
              diffs: [],
              rawInputTruncated: false,
              detailsMissing: true,
              options: [
                { kind: "allow_once", optionId: "confirm", name: "同意这次" },
                { kind: "reject_once", optionId: "cancel", name: "拒绝" },
              ],
            },
          });
        } else if (["confirm", "input", "editor", "select"].includes(String(row.method))) {
          write({ type: "extension_ui_response", id: row.id, cancelled: true });
        }
        return;
      }
      if (!active || stopping) return;
      if (row.type === "message_update") {
        const update = record(row.assistantMessageEvent);
        if (update.type === "text_delta" && typeof update.delta === "string")
          emit({ type: "message", text: update.delta, role: "assistant" });
      } else if (row.type === "message_end") {
        const message = record(row.message);
        if (message.role === "assistant")
          failed = message.stopReason === "error" || message.stopReason === "aborted";
      } else if (row.type === "agent_settled") finish(failed ? "agent_failed" : "end_turn");
      else if (row.type === "tool_execution_start") {
        // A peer ignoring --no-tools cannot be kept alive.
        void close().catch(() => {});
      }
    }
    async function close() {
      if (closed) return;
      closed = true;
      lost();
      if (child) await endTree(child);
    }
    async function open() {
      if (!launch.piRoot || !piArguments(launch.args ?? []))
        throw new AgentError("unsupported_config");
      const base = await realpath(launch.piRoot);
      root = join(
        base,
        "pi-" +
          createHash("sha256")
            .update(JSON.stringify([launch.id, cwd]))
            .digest("hex"),
      );
      await mkdir(root, { recursive: true, mode: 0o700 });
      if ((await realpath(root)) !== root || closed) throw new AgentError("agent_failed");
      child = start(
        { ...launch, args: [...piFlags, "--session-dir", root, ...(launch.args ?? [])] },
        root,
      );
      child.once("error", lost);
      child.once("close", lost);
      child.stdout.setEncoding("utf8");
      let buffer = "";
      child.stdout.on("data", (chunk: string) => {
        if (closed) return;
        buffer += chunk;
        try {
          while (true) {
            const index = buffer.indexOf("\n");
            if (index < 0) break;
            const line = buffer.slice(0, index);
            buffer = buffer.slice(index + 1);
            if (line.trim()) receive(record(JSON.parse(line)));
          }
          if (buffer.length > 8388608) void close().catch(() => {});
        } catch {
          void close().catch(() => {});
        }
      });
      const state = await call("get_state");
      const { models } = await call("get_available_models");
      status.installed = true;
      status.capabilities.resume =
        typeof state.sessionFile === "string" && dirname(state.sessionFile) === root;
      for (const m of Array.isArray(models) ? models : []) {
        const model = record(m);
        const id = modelKey(model);
        if (id)
          status.models.push({
            id,
            name: typeof model.name === "string" ? model.name + " · " + model.provider : id,
          });
      }
      if (status.models.length)
        status.configOptions = [
          {
            type: "select",
            id: "model",
            name: "模型",
            category: "model",
            currentValue: modelKey(record(state.model)) ?? "",
            options: status.models.map((m) => ({ name: m.name, value: m.id })),
          },
        ];
    }
    async function setModel(id: string) {
      const option = status.configOptions[0];
      if (!option || !status.models.some((m) => m.id === id))
        throw new AgentError("unsupported_config");
      const index = id.indexOf("/");
      await call("set_model", { provider: id.slice(0, index), modelId: id.slice(index + 1) });
      if (modelKey(record((await call("get_state")).model)) !== id)
        throw new AgentError("unsupported_config");
      option.currentValue = id;
      emit({ type: "config", configOptions: structuredClone(status.configOptions) });
    }
    async function setConfig(settings: Settings) {
      checkSettings(status.configOptions, settings);
      if (typeof settings.model === "string") await setModel(settings.model);
    }
    async function session(expected?: string) {
      const state = await call("get_state");
      const file = state.sessionFile;
      if (
        typeof file !== "string" ||
        dirname(file) !== root ||
        !safeName(basename(file)) ||
        (expected && basename(file) !== expected)
      )
        throw new AgentError("session_lost");
      attached = true;
      return basename(file);
    }
    return {
      async status() {
        opening ??= open();
        await opening;
        return structuredClone(status);
      },
      async newSession(settings = {}, mode = "do") {
        if (mode !== "do") return unsupported();
        if (attached && (await call("new_session")).cancelled !== false)
          throw new AgentError("agent_failed");
        const id = await session();
        await setConfig(settings);
        return id;
      },
      async resume(id, mode = "do") {
        if (mode !== "do" || !safeName(id)) throw new AgentError("session_lost");
        const file = join(root, id);
        const stat = await lstat(file).catch(() => undefined);
        if (!stat?.isFile() || stat.nlink !== 1 || (await realpath(file)) !== file)
          throw new AgentError("session_lost");
        if ((await call("switch_session", { sessionPath: file })).cancelled !== false)
          throw new AgentError("session_lost");
        return session(id);
      },
      setModel,
      setConfig,
      async prompt(message, attachments) {
        if (!attached || active || stopping || /^\s*\//.test(message)) return unsupported();
        if (attachments?.length) throw new AgentError("unsupported_file");
        failed = false;
        const result = new Promise<string>((resolve) => {
          active = resolve;
        });
        try {
          if ((await call("prompt", { message })).disposition === "handled") finish("end_turn");
        } catch (error) {
          finish("agent_failed");
          throw error;
        }
        return result;
      },
      async stop() {
        stopping = true;
        for (const id of confirmations.keys()) confirm(id, false);
        if (child && !closed && active) await call("abort", {}, launch.stopMs ?? 2000).catch(close);
        finish("cancelled");
      },
      close,
      approve: (id, option) => confirm(id, option === "confirm"),
      cancelPermission: (id) => confirm(id, false),
      answer: () => {},
      review: async () => undefined,
      quota: async () => ({ kind: "unknown" }),
      login: unsupported,
      logout: unsupported,
      steer: unsupported,
      fork: unsupported,
    };
  }
  return Object.assign(create, {
    label: launch.name,
    modes: { plan: false, readOnly: false, keys: new Set<string>() },
  });
}

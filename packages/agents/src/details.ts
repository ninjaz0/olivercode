import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { PromptRequest, ToolCallUpdate } from "@agentclientprotocol/sdk/unstable";
import {
  type Attachment,
  type Capabilities,
  RAW_INPUT_LIMIT,
  type ToolDetails,
} from "@olivercode/contracts";
import { AgentError, type AgentEvent } from "./port.ts";

type Tool = Extract<AgentEvent, { type: "tool" }>;
// ACP patches may omit any detail, including the title on permission requests.
// Keep the last input as one unit: never pair a new opaque input with a stale command.
export function mergeTool(patch: ToolCallUpdate, old?: Tool): Tool {
  const input = patch.rawInput;
  let rawInput = old?.rawInput,
    command = old?.command,
    rawInputTruncated = old?.rawInputTruncated ?? false;
  if (input != null) {
    const raw = typeof input === "string" ? input : JSON.stringify(input);
    rawInput = raw.slice(0, RAW_INPUT_LIMIT);
    rawInputTruncated = raw.length > RAW_INPUT_LIMIT;
    const value = typeof input === "object" && "command" in input ? input.command : undefined;
    command =
      typeof value === "string" && value.trim() && value.length <= RAW_INPUT_LIMIT
        ? value
        : undefined;
  }
  const diffs: ToolDetails["diffs"] =
    patch.content?.flatMap((c) =>
      c.type === "diff" ? [{ path: c.path, oldText: c.oldText, newText: c.newText }] : [],
    ) ??
    old?.diffs ??
    [];
  const paths = [
    ...new Set([
      ...(patch.locations?.map((l) => l.path) ?? old?.paths ?? []),
      ...diffs.map((d) => d.path),
    ]),
  ];
  const toolKind = patch.kind ?? old?.toolKind;
  const raw = rawInput?.trim();
  const hasInput = !!raw && !/^(?:\{\s*\}|\[\s*\])$/.test(raw);
  const hasDetails = () => {
    if (hasInput) return true;
    switch (toolKind) {
      case "execute":
        return !!command;
      case "edit":
        return diffs.length > 0;
      case "delete":
      case "move":
        return paths.length > 0;
      default:
        return paths.length > 0 || diffs.length > 0;
    }
  };
  return {
    type: "tool",
    toolCallId: patch.toolCallId,
    title: patch.title?.trim() ? patch.title : old?.title,
    status: patch.status ?? old?.status,
    toolKind,
    command,
    rawInput,
    rawInputTruncated,
    paths,
    diffs,
    detailsMissing: !hasDetails(),
  };
}

export function blocks(
  text: string,
  attachments: Attachment[] | undefined,
  cwd: string,
  caps: Capabilities,
): PromptRequest["prompt"] {
  const result: PromptRequest["prompt"] = [{ type: "text", text }];
  for (const file of attachments ?? []) {
    if (file.type === "image") {
      if (!caps.image) throw new AgentError("unsupported_image");
      result.push(file);
    } else {
      if (!caps.file) throw new AgentError("unsupported_file");
      const path = resolve(cwd, file.path);
      result.push({ type: "resource_link", name: basename(path), uri: pathToFileURL(path).href });
    }
  }
  return result;
}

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
  // Search tools may only include the root in the input, without locations.
  const suppliedPath =
    input && typeof input === "object" && "path" in input ? input.path : undefined;
  const paths = [
    ...new Set([
      ...(patch.locations?.map((l) => l.path) ?? old?.paths ?? []),
      ...diffs.map((d) => d.path),
      ...(typeof suppliedPath === "string" && suppliedPath.trim() ? [suppliedPath] : []),
    ]),
  ];
  let toolKind: string | undefined = patch.kind ?? old?.toolKind;
  // The public timeline groups ACP fetch and web searches under "web".
  if (
    toolKind === "fetch" ||
    (toolKind === "search" &&
      input &&
      typeof input === "object" &&
      "type" in input &&
      input.type === "webSearch")
  )
    toolKind = "web";
  if (toolKind === "edit") {
    const changes = patch.content?.filter((item) => item.type === "diff");
    if (changes?.length && changes.every((item) => item._meta?.kind === "delete"))
      toolKind = "delete";
    else if (!changes?.length && old?.toolKind === "delete") toolKind = "delete";
  }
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

// Some peers use "edit" for a batch containing deletes, renames or
// omitted hunks. A subsequent permission request can contain only locations.
// Check every reported target against the earlier preview before allowing it.
export function requiresReview(patch: ToolCallUpdate, tool: Tool) {
  if (tool.command !== undefined || (tool.toolKind && tool.toolKind !== "edit")) return true;
  if (tool.toolKind !== "edit") return false;
  for (const item of patch.content ?? []) {
    if (item.type !== "diff") return true;
    const kind = item._meta?.kind;
    if (kind !== undefined && kind !== "add" && kind !== "update") return true;
    if (kind === "update" && item.oldText === "" && item.newText === "") return true;
  }
  if (tool.rawInput === undefined && tool.diffs.length > 0) {
    const previewed = new Set(tool.diffs.map(({ path }) => path));
    if (tool.paths.some((path) => !previewed.has(path))) return true;
  }
  return false;
}

// Answers are part of the persisted conversation. Never present a field
// explicitly marked secret as a normal question with a saved answer.
export function asksForSecret(schema: unknown) {
  if (!schema || typeof schema !== "object" || !("properties" in schema)) return false;
  const fields = schema.properties;
  if (!fields || typeof fields !== "object") return false;
  return Object.values(fields).some((field: unknown) => {
    if (!field || typeof field !== "object") return false;
    if ("format" in field && field.format === "password") return true;
    if (!("_meta" in field) || !field._meta || typeof field._meta !== "object") return false;
    return Object.values(field._meta).some(
      (extension: unknown) =>
        extension &&
        typeof extension === "object" &&
        "isSecret" in extension &&
        extension.isSecret === true,
    );
  });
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

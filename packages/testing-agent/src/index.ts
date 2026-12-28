import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { acpFactory, claude, codex } from "@olivercode/agents";

export type Step =
  | { op: "mcp"; name: string; args?: Record<string, unknown>; count?: number }
  | { op: "answerHelper" }
  | { op: "checkStatus"; offset?: number; result: string; total: number; hasMore: boolean }
  | { op: "tokens"; input: number; output: number; cached: number }
  | { op: "native"; childId: string; delayMs?: number; state: "running" | "completed" | "failed" }
  | { op: "text" | "thought"; text: string; messageId?: string }
  | { op: "markdown" | "exitPlan"; text: string }
  | { op: "suggestion"; text: string; delayMs?: number }
  | { op: "modeDrift" }
  | { op: "marker"; value: "MET" | "QUIET" | "BOTH"; quote?: boolean; thought?: boolean }
  | { op: "write"; name: string; text: string }
  | {
      op: "tool";
      toolId?: string;
      status?: "in_progress" | "completed";
      input?: unknown;
      details?: boolean;
    }
  | {
      op: "permission";
      title?: string;
      input?: unknown;
      kind?: "edit" | "execute" | "delete" | "move" | "read" | "search" | "other";
      keepGoing?: boolean;
      noReject?: boolean;
      paths?: string[];
      diffs?: string[];
      toolId?: string;
    }
  | { op: "burst"; end: "bad" | "bad-exit" | "crash" | "exit" | "complete" | "stop" }
  | { op: "commands"; names: string[] }
  | { op: "plan"; done?: boolean }
  | { op: "usage"; used?: number; size?: number }
  | { op: "config" }
  | {
      op:
        | "question"
        | "quota"
        | "cursor"
        | "crash"
        | "bad"
        | "login"
        | "late"
        | "hang"
        | "child"
        | "echo";
    }
  | { op: "limit"; resetsAt?: string }
  | { op: "wait"; ms: number };
export interface Script {
  turns: Step[][];
  // Played instead of the next turn while the session is planning or only reading.
  planTurn?: Step[];
  readTurn?: Step[];
  modelIds?: string[];
  nativeSuggestions?: boolean;
  agentId?: string;
  basic?: boolean;
  ignoreMode?: boolean;
  noModes?: boolean;
  mcp?: boolean;
  noFork?: boolean;
  refuseFork?: boolean;
  noSteer?: boolean;
  uncertainSteer?: boolean;
  answerFiles?: boolean;
  resumeOnly?: boolean;
  review?: "allow" | "reject" | "defer";
  reviewAfter?: "permission" | "steer";
  compact?: boolean;
  hideCompactOnResume?: boolean;
  noQuotaData?: boolean;
  usedPercent?: number;
  hangOnInit?: boolean;
  hangOn?: Array<
    | "initialize"
    | "session/new"
    | "session/load"
    | "session/resume"
    | "session/fork"
    | "authenticate"
    | "auth/status"
    | "session/options"
    | "quota/status"
  >;
}
export const testingModes = {
  do: { mode: "manual" },
  plan: { mode: "plan" },
  readOnly: { mode: "read" },
  textOnlyMeta: { testing: { tools: [] } },
  exit: { allow: ["start-work"], reject: "keep-plan" },
};
export function testingLaunch(
  dir: string,
  script: Script,
  requestMs: number | "default" = "default",
) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "script.json"), JSON.stringify(script));
  return {
    id: script.agentId ?? "test",
    nativeSuggestions: script.nativeSuggestions,
    modes: script.basic || script.noModes ? undefined : testingModes,
    command: process.execPath,
    args: [fileURLToPath(new URL("./child.ts", import.meta.url)), dir],
    env: { HOME: dir, USERPROFILE: dir, ELECTRON_RUN_AS_NODE: "1" },
    requestMs: requestMs === "default" ? undefined : requestMs,
  };
}
export function testingAgent(...args: Parameters<typeof testingLaunch>) {
  return acpFactory(testingLaunch(...args));
}
export function trace(dir: string): string[] {
  try {
    return readFileSync(join(dir, "trace"), "utf8").split("\n").filter(Boolean);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

// Reuse the production configuration under a neutral ID to exercise its
// policy, but replace both executable paths before constructing a factory.
export function replayAgent(dir: string, name: "codex" | "claude", ignoreMode = false) {
  mkdirSync(dir, { recursive: true });
  const launch = { codex, claude }[name](join(dir, "absent"), process.execPath);
  return acpFactory({
    ...launch,
    id: "test",
    args: [
      fileURLToPath(new URL("./replay.ts", import.meta.url)),
      dir,
      name,
      ignoreMode ? "ignore" : "apply",
    ],
    env: { ...launch.env, HOME: dir, USERPROFILE: dir, ELECTRON_RUN_AS_NODE: "1" },
  });
}

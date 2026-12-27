import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { acpFactory } from "@olivercode/agents";

export type Step =
  | { op: "text" | "thought"; text: string }
  | { op: "write"; name: string; text: string }
  | { op: "tool"; status?: "in_progress" | "completed"; input?: unknown; details?: boolean }
  | {
      op: "permission";
      title?: string;
      input?: unknown;
      kind?: "edit" | "execute" | "delete";
      paths?: string[];
      diffs?: string[];
      toolId?: string;
    }
  | { op: "burst"; end: "bad" | "bad-exit" | "crash" | "exit" | "complete" | "stop" }
  | { op: "commands"; names: string[] }
  | { op: "plan"; done?: boolean }
  | { op: "usage" | "config" }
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
  agentId?: string;
  basic?: boolean;
  noSteer?: boolean;
  resumeOnly?: boolean;
  review?: "allow" | "reject" | "defer";
  reviewAfter?: "permission" | "steer";
  compact?: boolean;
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
export function testingAgent(dir: string, script: Script, requestMs: number | "default" = 3000) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "script.json"), JSON.stringify(script));
  return acpFactory({
    id: script.agentId ?? "test",
    command: process.execPath,
    args: [fileURLToPath(new URL("./child.ts", import.meta.url)), dir],
    env: { HOME: dir, USERPROFILE: dir, ELECTRON_RUN_AS_NODE: "1" },
    stopMs: 350,
    requestMs: requestMs === "default" ? undefined : requestMs,
  });
}
export function trace(dir: string): string[] {
  try {
    return readFileSync(join(dir, "trace"), "utf8").split("\n").filter(Boolean);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

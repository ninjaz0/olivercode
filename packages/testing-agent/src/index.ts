import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { acpFactory } from "@olivercode/agents";

export type Step =
  | { op: "text" | "thought"; text: string }
  | { op: "write"; name: string; text: string }
  | { op: "tool"; status?: "in_progress" | "completed"; input?: unknown; details?: boolean }
  | { op: "permission"; title?: string; input?: unknown }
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
  basic?: boolean;
  noQuotaData?: boolean;
  hangOnInit?: boolean;
}
export function testingAgent(dir: string, script: Script) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "script.json"), JSON.stringify(script));
  return acpFactory({
    id: "test",
    command: process.execPath,
    args: [fileURLToPath(new URL("./child.ts", import.meta.url)), dir],
    env: { HOME: dir, USERPROFILE: dir, ELECTRON_RUN_AS_NODE: "1" },
    stopMs: 350,
    requestMs: 3000,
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

import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ServiceError } from "@olivercode/contracts";
import type { MessageBoxOptions } from "electron";
import { z } from "zod";
import { atomic } from "./storage.ts";
import { text } from "./text.ts";

const choice = z.strictObject({ version: z.literal(1), realAI: z.boolean() });
const file = (dir: string) => join(dir, "ai-mode.json");

// This file belongs to the main process, outside the settings service and all
// selectable projects. Never infer consent from a setting, command line or task.
export async function readRealAI(dir: string) {
  try {
    const path = file(dir);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256) return false;
    return choice.parse(JSON.parse(await readFile(path, "utf8"))).realAI;
  } catch {
    return false;
  }
}

export function rememberMode(dir: string, realAI: boolean) {
  return atomic(file(dir), JSON.stringify(choice.parse({ version: 1, realAI })));
}

function confirmation(enabled: boolean, count: number): MessageBoxOptions {
  return {
    type: "warning",
    message: enabled ? text.useRealAI : text.useSimulation,
    detail: [enabled ? text.realAINote : "", count ? text.stopForSwitch(count) : ""]
      .filter(Boolean)
      .join("\n\n"),
    buttons: [text.cancel, enabled ? text.enableRealAI : text.switchBack],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}

interface Hooks {
  current(): boolean;
  available(): boolean;
  count(): number;
  prompt(options: MessageBoxOptions): Promise<{ response: number }>;
  stop(): Promise<void>;
  start(enabled: boolean): Promise<void>;
  remember(enabled: boolean): Promise<void>;
  reload(): Promise<void>;
  failed(recovered: boolean): void;
}

// All work following system consent is exclusive with shutdown. Shutdown need
// not wait for an unanswered dialog, and can never start another engine.
export function createModeSwitch(packaged: boolean, hooks: Hooks) {
  let asking = false;
  let closing = false;
  let transition: Promise<void> | undefined;

  async function replace(enabled: boolean) {
    try {
      await hooks.stop();
      if (!enabled) await hooks.remember(false);
      if (closing) return;
      await hooks.start(enabled);
      if (closing) return;
      if (enabled) await hooks.remember(true);
    } catch {
      if (closing) return;
      // An unsuccessful switch must not leave the app trying an external
      // provider on each launch. Do not reconnect the old session.
      try {
        await hooks.stop();
        await hooks.remember(false);
        if (closing) return;
        await hooks.start(false);
      } catch {
        if (!closing) hooks.failed(false);
        return;
      }
      if (!closing) hooks.failed(true);
    }
    if (!closing) await hooks.reload();
  }

  return {
    async change(enabled: boolean) {
      if (!packaged) throw new ServiceError("unsupported");
      if (closing || asking || transition || !hooks.available()) throw new ServiceError("busy");
      if (enabled === hooks.current()) return;
      const count = hooks.count();
      if (enabled || count > 0) {
        asking = true;
        try {
          const { response } = await hooks.prompt(confirmation(enabled, count));
          if (response !== 1) throw new ServiceError("cancelled");
        } finally {
          asking = false;
        }
      }
      if (closing || !hooks.available() || hooks.count() > count) throw new ServiceError("busy");
      transition = replace(enabled);
      try {
        await transition;
      } finally {
        transition = undefined;
      }
    },
    async close() {
      closing = true;
      await transition;
    },
  };
}

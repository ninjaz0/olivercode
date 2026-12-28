import { randomUUID } from "node:crypto";
import {
  type Prompt,
  parsePrompt,
  parseTaskUrl,
  promptScheme,
  ServiceError,
} from "@olivercode/contracts";

type Host = {
  on(event: "open-url", handler: (event: { preventDefault(): void }, url: string) => void): unknown;
  on(event: "second-instance", handler: (event: unknown, args: string[]) => void): unknown;
};
type Registrar = {
  isDefaultProtocolClient(scheme: string, path: string, args: string[]): boolean;
  setAsDefaultProtocolClient(scheme: string, path: string, args: string[]): boolean;
  removeAsDefaultProtocolClient(scheme: string, path: string, args: string[]): boolean;
};

// Keep incoming drafts through renderer startup or reload until the window
// acknowledges the exact head. No URL is passed to the renderer or logged.
export function promptInbox() {
  const items: ({ id: string; prompt: Prompt } | { id: string; folder: string })[] = [];
  function add(args: readonly string[]) {
    for (const arg of args) {
      if (items.length >= 16) break;
      const prompt = parsePrompt(arg);
      if (!prompt) continue;
      items.push({ id: randomUUID(), prompt });
      return true;
    }
    return false;
  }
  return {
    // Folder launches come only from native argv, never from a prompt URL.
    folder(path: string) {
      if (items.length >= 16) throw new ServiceError("busy");
      items.push({ id: randomUUID(), folder: path });
    },
    read(ack?: string) {
      if (ack && items[0]?.id === ack) items.shift();
      return { item: items[0] ?? null };
    },
    listen(host: Host, args: string[], notify: () => void, openTask?: (id: string) => void) {
      function receive(args: string[]) {
        const taskId = args.map(parseTaskUrl).find(Boolean);
        if (taskId && openTask) {
          openTask(taskId);
          return false;
        }
        return add(args);
      }
      receive(args);
      host.on("open-url", (event, url) => {
        event.preventDefault();
        if (receive([url])) notify();
      });
      host.on("second-instance", (_event, argv) => {
        if (receive(argv)) notify();
      });
    },
  };
}

export function windowsPrompts(
  app: Registrar,
  platform: NodeJS.Platform,
  packaged: boolean,
  executable: string,
) {
  if (!packaged || platform !== "win32") return;
  // Electron compares the executable and arguments in the per-user
  // registration. Never remove another copy's entry after a move.
  const args = ["--"];
  const active = () => app.isDefaultProtocolClient(promptScheme, executable, args);
  return {
    active,
    change(enabled: boolean) {
      if (active() === enabled) return;
      const ok = enabled
        ? app.setAsDefaultProtocolClient(promptScheme, executable, args)
        : app.removeAsDefaultProtocolClient(promptScheme, executable, args);
      if (!ok || active() !== enabled) throw new ServiceError("protocol_failed");
    },
  };
}

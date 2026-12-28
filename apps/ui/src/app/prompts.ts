import type { AppClient, Prompt, Task } from "@olivercode/contracts";
import { promptUrl } from "@olivercode/contracts";
import { useEffect } from "react";
import { draftFor } from "../composer/draft.ts";
import { words } from "../composer/text.ts";
import { hasLayer, useToast } from "../kit/overlay.tsx";
import { useClient } from "./client.tsx";
import { isAway, subscribeOwners } from "./ownership.ts";
import { currentRoute, go, hasLeaveGuard } from "./route.ts";
import { useStore } from "./store.ts";

export function targetForPrompt(tasks: ReadonlyMap<string, Task>, id?: string) {
  const task = id ? tasks.get(id) : undefined;
  if (
    !task ||
    task.box === "archived" ||
    task.sideOf ||
    task.delegate ||
    task.folderMissing ||
    (task.workspace.kind === "copy" && task.workspace.state !== "ready")
  )
    return;
  return task.taskId;
}

// Keep both texts visible. In particular, never turn an external link into a
// queue edit or carry a model choice, path, or permission across workspaces.
export function fillPrompt(client: AppClient, prompt: Prompt, taskId?: string) {
  const draft = draftFor(client, taskId);
  const previous = draft.get();
  if (previous.editing) draft.replace(prompt.text);
  else
    draft.insert(
      (previous.text ? "\n\n" : "") + prompt.text,
      previous.text.length,
      previous.text.length,
    );
  draft.patch({
    link: { model: prompt.model, appended: !!previous.text || previous.parts.length > 0 },
  });
  draft.requestFocus(true);
}
export function usePrompts(ready: boolean) {
  const client = useClient();
  const store = useStore();
  useEffect(() => {
    if (!ready) return;
    let disposed = false,
      reading = false,
      retry = false,
      composing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const blocked = () =>
      composing || hasLayer() || hasLeaveGuard() || currentRoute().page === "welcome";
    async function read() {
      if (disposed) return;
      if (reading) {
        retry = true;
        return;
      }
      reading = true;
      try {
        let { item } = await client.shell.prompt({});
        while (item && !disposed) {
          if ("folder" in item) {
            if (blocked()) {
              clearTimeout(timer);
              timer = setTimeout(() => void read(), 300);
              return;
            }
            go({ page: "new", projectDir: item.folder });
            ({ item } = await client.shell.prompt({ ack: item.id }));
            continue;
          }
          const { prompt, id } = item;
          const taskId = targetForPrompt(store.get().tasks, prompt.taskId);
          if (isAway(taskId)) return;
          await draftFor(client, taskId).ready;
          if (disposed) return;
          if (
            isAway(taskId) ||
            blocked() ||
            targetForPrompt(store.get().tasks, prompt.taskId) !== taskId
          ) {
            clearTimeout(timer);
            timer = setTimeout(() => void read(), 300);
            return;
          }
          go(taskId ? { page: "task", taskId } : { page: "new" });
          fillPrompt(client, prompt, taskId);
          ({ item } = await client.shell.prompt({ ack: id }));
        }
      } catch {
        // An older desktop has no inbox. A pending link can be read again on focus.
      } finally {
        reading = false;
        if (retry) {
          retry = false;
          void read();
        }
      }
    }
    const start = () => {
      composing = true;
    };
    const end = () => {
      composing = false;
    };
    document.addEventListener("compositionstart", start);
    document.addEventListener("compositionend", end);
    const resume = subscribeOwners(() => void read());
    const off = client.shell.subscribe((e) => {
      if (e.type === "prompt_available") void read();
    });
    void read();
    return () => {
      disposed = true;
      off();
      resume();
      clearTimeout(timer);
      document.removeEventListener("compositionstart", start);
      document.removeEventListener("compositionend", end);
    };
  }, [ready, client, store]);
}

export function useCopyPrompt() {
  const toast = useToast();
  return async (prompt: Prompt) => {
    try {
      await navigator.clipboard.writeText(promptUrl(prompt));
      toast(words.linkCopied);
    } catch (e) {
      toast(
        e instanceof Error && e.message === "invalid_prompt" ? words.badPrompt : words.linkFailed,
      );
    }
  };
}

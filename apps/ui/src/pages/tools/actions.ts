import {
  type AppClient,
  type BlankValues,
  fillPrompts,
  type PermissionMode,
  type Tool,
} from "@olivercode/contracts";
import { currentRoute, go } from "../../app/route.ts";
import { blanksOf, reading } from "./model.ts";

type Pickers = Pick<AppClient["shell"], "pickFiles" | "pickFolder" | "pickSave">;
// The shared browser mock has no native file dialogs.
export const demoPickers = new WeakMap<AppClient["tools"], Pickers>();
export const pickers = (client: AppClient) => demoPickers.get(client.tools) ?? client.shell;

type TaskInput = {
  tool: Tool;
  values: BlankValues;
  projectDir: string;
  agentId: string;
  permission: PermissionMode;
  modelId?: string;
  copy?: boolean;
};
const accepted = (reply: Awaited<ReturnType<AppClient["engine"]["request"]>>) =>
  reply.type === "receipt" && (reply.status === "accepted" || reply.status === "done");
export async function startTool(
  client: {
    engine: AppClient["engine"];
    tools: Pick<AppClient["tools"], "prepare">;
    shell: Pick<AppClient["shell"], "openFile">;
  },
  input: TaskInput,
  trust: boolean,
  onOpenError: () => void,
) {
  const { tool, values, projectDir, agentId, permission } = input;
  const { manifest, toolId } = tool;
  if (
    trust &&
    !accepted(
      await client.engine.request({ type: "trust", projectDir, commandId: crypto.randomUUID() }),
    )
  )
    return false;
  const expected = fillPrompts(manifest, values);
  const prepared = await client.tools.prepare({ toolId, values });
  if (!prepared.text || prepared.missing.length || prepared.text !== expected.text) return false;
  const attachments = blanksOf(manifest)
    .filter((b) => b.type === "file" && Object.hasOwn(values, b.name))
    .map((b) => ({ type: "file" as const, path: String(reading(b, values)) }))
    .filter((f) => !!f.path);
  const taskId = crypto.randomUUID();
  const after = manifest.defaults.after;
  let unsubscribe: (() => void) | undefined;
  if (after !== "result") {
    unsubscribe = client.engine.subscribe((event) => {
      if (event.type === "task_deleted" && event.taskId === taskId) unsubscribe?.();
      if (event.type !== "task" || event.task.taskId !== taskId) return;
      const state = event.task.state;
      if (!["completed", "stopped", "failed", "interrupted"].includes(state)) return;
      unsubscribe?.();
      const route = currentRoute();
      if (state !== "completed" || route.page !== "task" || route.taskId !== taskId) return;
      if (after === "preview") go({ page: "task", taskId, panel: "web" });
      else void client.shell.openFile({ projectDir, path: "", with: "folder" }).catch(onOpenError);
    });
  }
  try {
    const receipt = await client.engine.request({
      type: "create",
      commandId: crypto.randomUUID(),
      taskId,
      projectDir,
      agentId,
      permission,
      ...(input.copy && { copy: {} }),
      ...(input.modelId && { modelId: input.modelId }),
      title: manifest.name,
      text: prepared.text,
      seedId: prepared.seedId,
      attachments,
    });
    if (!accepted(receipt)) {
      unsubscribe?.();
      return false;
    }
    go({ page: "task", taskId });
    return true;
  } catch (error) {
    unsubscribe?.();
    throw error;
  }
}

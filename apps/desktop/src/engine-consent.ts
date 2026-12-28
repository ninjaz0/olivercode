import { realpath } from "node:fs/promises";
import { type EngineRequest, ServiceError } from "@olivercode/contracts";
import { relativeFile } from "./policy.ts";

export async function authorizeEnginePaths(
  input: EngineRequest,
  known: ReadonlySet<string>,
  picked: string | undefined,
  trusted: (dir: string) => Promise<boolean>,
  workDir: (taskId: string) => Promise<string | undefined>,
) {
  // These are names in a snapshot or labels for filtering sensitive text.
  // Never resolve them against the process directory, or require deleted files to exist.
  if ("path" in input) relativeFile(input.path);
  if ("overwrite" in input) for (const path of input.overwrite ?? []) relativeFile(path);
  if ("paths" in input) for (const path of input.paths ?? []) relativeFile(path);
  if (input.type === "generate_text" && input.paths?.length && !input.projectDir)
    throw new ServiceError("folder_not_selected");

  if ("projectDir" in input && input.projectDir) {
    const dir = input.projectDir;
    if (input.type === "attach_repo" && !known.has(dir)) {
      const parent = await workDir(input.taskId);
      if (!parent || !(await trusted(parent))) throw new ServiceError("untrusted_project");
      // The engine resolves an unselected root only inside the original project.
      return;
    }
    const chosen = picked === dir && (input.type === "project" || input.type === "trust");
    if (
      !chosen &&
      !known.has(dir) &&
      !((input.type === "project" || input.type === "recover") && (await trusted(dir)))
    )
      throw new ServiceError("folder_not_selected");
    if ((await realpath(dir)) !== dir) throw new ServiceError("folder_changed");
    if (input.type === "trust" && !chosen && !(await trusted(dir)))
      throw new ServiceError("folder_not_selected");
    if (input.type !== "trust" && input.type !== "project" && !(await trusted(dir)))
      throw new ServiceError("untrusted_project");
  }
  // A task's snapshot names refer to that task's trusted workspace. The
  // engine also verifies membership in the exact snapshot and conflict set.
  if (
    input.type === "move_task" ||
    "path" in input ||
    "overwrite" in input ||
    ("paths" in input && input.type !== "generate_text")
  ) {
    const dir = await workDir(input.taskId);
    if (!dir || !(await trusted(dir))) throw new ServiceError("untrusted_project");
  }
}

import type { AppClient, Project } from "@olivercode/contracts";
import { command } from "../../app/commands.ts";
import { text } from "../../app/text.ts";

export async function scratch(
  client: Pick<AppClient, "engine"> & { files: Pick<AppClient["files"], "makeScratch"> },
) {
  const { projectDir } = await client.files.makeScratch({ name: text.newTask });
  await command(client.engine, { type: "trust", projectDir });
  return projectDir;
}

// Only an exact stored path is a cache hit. In particular, a matching parent
// folder or a differently cased path does not grant trust.
export async function checkProject(
  client: Pick<AppClient, "engine">,
  projects: ReadonlyMap<string, Project>,
  path: string,
) {
  const project =
    projects.get(path) ?? (await client.engine.request({ type: "project", projectDir: path }));
  if (!("trusted" in project))
    throw new Error(project.type === "receipt" ? project.error : "invalid_project");
  if (project.missing) throw new Error("missing_project");
  return { path: project.projectDir, trusted: project.trusted };
}

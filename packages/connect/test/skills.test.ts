import assert from "node:assert/strict";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { memoryVault } from "../../setup/src/secrets.ts";
import { switches } from "../src/scope.ts";
import { skillSource } from "../src/skills.ts";
import { storage } from "../src/store.ts";
import { fixture } from "./util.ts";

test("技能按来源区分大小写同名项，副本切换重新找，禁用与隐藏分开", async (t) => {
  const { dir, machine } = await fixture(t);
  const db = await storage(machine, memoryVault());
  t.after(() => db.close());
  const projectDir = join(dir, "project");
  let workDir = projectDir;
  async function create(folder: string, name: string, body: string, disabled = false) {
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, "SKILL.md"),
      `---\nname: ${name}\nuser-invocable: ${!disabled}\n---\n${body}`,
    );
  }
  const project = join(projectDir, ".agents", "skills", "local");
  await create(project, "Check", "检查项目");
  await create(
    join(dir, ".claude", "plugins", "cache", "market", "demo", "1", "skills", "review"),
    "check",
    "检查插件",
  );
  await create(join(dir, ".codex", "skills", "hidden"), "hidden", "不出现", true);
  await symlink(join(dir, ".codex", "skills", "hidden"), join(project, "..", "link"), "junction");
  const context = { taskId: "t", projectDir };
  const resolve = async (input: typeof context | object) => ({
    ...input,
    workDir,
    commands: [{ name: "$review", description: "" }],
  });
  const api = {
    ...skillSource(db, resolve),
    ...switches(
      db,
      resolve,
      () => "none",
      () => {},
    ),
  };
  assert.equal((await api.skills(context)).length, 2);
  await api.preferences({ menu: true, scanHome: true, priority: "plugin" });
  await api.preferences({ menu: false, scanHome: true, priority: "plugin" });
  assert.deepEqual(await api.skills({ ...context, menuOnly: true }), []);
  const skills = await api.skills(context);
  assert.equal(skills.length, 4);
  assert.equal(skills.find((x) => x.kind === "plugin")?.preferred, true);
  assert.equal(skills.find((x) => x.name === "hidden")?.control, "disabled");
  const skillId = skills.find((x) => x.kind === "project")?.skillId;
  assert.ok(skillId);
  assert.equal((await api.expand({ context, skillId })).text, "检查项目");
  const target = { kind: "skill" as const, name: "check" };
  await api.change({ context: {}, choice: "off", target });
  await assert.rejects(api.expand({ context, skillId }));
  await api.change({ context: { projectDir }, choice: "on", target });
  assert.equal((await api.expand({ context, skillId })).text, "检查项目");
  workDir = join(dir, "copy");
  await create(join(workDir, ".agents", "skills", "local"), "Check", "检查副本");
  await assert.rejects(api.expand({ context, skillId }));
  const next = (await api.skills(context)).find((x) => x.kind === "project");
  assert.ok(next);
  assert.equal((await api.expand({ context, skillId: next.skillId })).text, "检查副本");
});

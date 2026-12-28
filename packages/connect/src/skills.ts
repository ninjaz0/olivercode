import { opendir, realpath } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import type { ConnectContext, SkillDescriptor } from "@olivercode/contracts";
import { digest, fail } from "./config.ts";
import { beneath, plain } from "./discover.ts";
import { type Resolve, setting } from "./scope.ts";
import { done, type Methods, type Store } from "./store.ts";

const roots = [
  ["Claude Code", ".claude", "skills"],
  ["Codex", ".codex", "skills"],
  ["AI", ".agents", "skills"],
  ["GitHub Copilot", ".github", "skills"],
  ["Gemini CLI", ".gemini", "skills"],
  ["Antigravity", ".gemini", "antigravity", "skills"],
  ["OpenCode", ".opencode", "skills"],
  ["OpenCode", ".config", "opencode", "skills"],
] as const;
const normalize = (name: string) => name.normalize("NFKC").toLowerCase();
const valid = (name: string) => /^[\p{L}\p{N}._ -]{1,100}$/u.test(name) && !!name.trim();

async function children(root: string, parts: string[], max: number) {
  const dirs: string[] = [];
  try {
    for await (const d of await opendir(await beneath(root, ...parts))) {
      if (d.isDirectory() && !d.name.startsWith(".")) dirs.push(d.name);
      if (dirs.length >= max) break;
    }
  } catch {
    /* An unavailable source does not mask the others. */
  }
  return dirs.sort();
}
async function document(root: string, parts: string[]) {
  const text = await plain(root, 65536, ...parts, "SKILL.md");
  const head = text.match(/^---\r?\n([\s\S]{0,8192}?)\r?\n---(?:\r?\n|$)/)?.[0] ?? "";
  const name =
    head
      .match(/^name:\s*([^\r\n]+)/m)?.[1]
      ?.trim()
      .replace(/^["']|["']$/g, "") ??
    parts.at(-1) ??
    basename(root);
  const body = text.slice(head.length).trim();
  if (!valid(name) || !body || body.includes("\0")) fail("invalid_skill");
  return { name, body, disabled: /^user-invocable:[ \t]*false[ \t]*\r?$/im.test(head) };
}
export function skillSource(db: Store, resolve: Resolve) {
  async function find(input: ConnectContext, expand?: string) {
    const ctx = await resolve(input);
    const state = db.present();
    const found: SkillDescriptor[] = [];
    const home = db.machine.system.homeDir;
    let text: string | undefined;
    let budget = 4 * 1024 * 1024,
      scanned = 0;
    function add(
      item: Pick<SkillDescriptor, "kind" | "source" | "name" | "skillId" | "command">,
      disabled = false,
    ) {
      const choice = setting(state, ctx, { kind: "skill", name: item.name });
      found.push({
        ...item,
        ...choice,
        enabled: !disabled && choice.enabled,
        control: disabled ? "disabled" : "menu",
        preferred: false,
      });
      return !disabled && choice.enabled;
    }
    async function read(
      root: string,
      parts: string[],
      kind: SkillDescriptor["kind"],
      source: string,
    ) {
      if (++scanned > 256 || budget <= 0) return;
      try {
        const doc = await document(root, parts);
        budget -= Buffer.byteLength(doc.body);
        const skillId = digest([root, parts, doc, ctx.taskId]);
        const enabled = add({ kind, source, name: doc.name, skillId }, doc.disabled);
        if (enabled && skillId === expand) text = doc.body;
      } catch {
        /* Ignore malformed skills and paths outside this root. */
      }
    }
    async function scan(
      root: string,
      parts: string[],
      kind: SkillDescriptor["kind"],
      source: string,
    ) {
      if (scanned >= 256 || budget <= 0) return;
      for (const folder of await children(root, parts, 128)) {
        await read(root, [...parts, folder], kind, `${source} · ${folder}`);
      }
    }
    for (const folder of state.folders) {
      if ((await realpath(folder).catch(() => undefined)) === folder)
        await read(folder, [], "added", folder);
    }
    for (const [label, ...parts] of roots) {
      if (ctx.workDir) await scan(ctx.workDir, parts, "project", `这个文件夹 · ${label}`);
      if (state.preferences.scanHome) await scan(home, parts, "personal", label);
    }
    if (state.preferences.scanHome) {
      for (const app of [".codex", ".claude"]) {
        const cache = [app, "plugins", "cache"];
        for (const market of await children(home, cache, 8)) {
          for (const plugin of await children(home, [...cache, market], 32)) {
            if (scanned >= 256 || budget <= 0) break;
            const base = [...cache, market, plugin];
            const versions = await children(home, base, 16);
            const version = versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
            if (version)
              await scan(
                home,
                [...base, version, "skills"],
                "plugin",
                `${app.slice(1)} · ${market}/${plugin}`,
              );
          }
        }
      }
    }
    for (const { name: command } of ctx.commands ?? []) {
      const name = command.match(/^(?:\$|\/?skill:)(.+)$/i)?.[1];
      if (name && valid(name))
        add({
          name,
          command: command.startsWith("skill:") ? `/${command}` : command,
          kind: "command",
          source: "当前 AI",
          skillId: digest([ctx.taskId, command]),
        });
    }
    const priority = state.preferences.priority;
    const score = (s: SkillDescriptor) =>
      s.kind === priority
        ? 0
        : ["project", "plugin", "command", "added", "personal"].indexOf(s.kind) + 1;
    found.sort(
      (a, b) =>
        normalize(a.name).localeCompare(normalize(b.name), "zh-CN") ||
        score(a) - score(b) ||
        a.source.localeCompare(b.source),
    );
    const seen = new Set<string>();
    for (const skill of found) {
      const key = normalize(skill.name);
      if (skill.enabled && !seen.has(key)) {
        skill.preferred = true;
        seen.add(key);
      }
    }
    return { found, text };
  }
  const skills: Methods["skills"] = async ({ menuOnly, ...input }) =>
    menuOnly && !db.present().preferences.menu ? [] : (await find(input)).found;
  const expand: Methods["expand"] = async ({ context, skillId }) => {
    const { text } = await find(context, skillId);
    if (!text) fail("skill_changed");
    return { text };
  };
  const addFolder: Methods["addFolder"] = async ({ folder }) => {
    if (!isAbsolute(folder) || (await realpath(folder)) !== folder) fail("invalid_skill");
    await document(folder, []);
    await db.write((s) => {
      if (!s.folders.includes(folder)) s.folders.push(folder);
    });
    return done;
  };
  return { skills, expand, addFolder };
}

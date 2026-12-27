// Names can occur in subprojects too. Keep these independent of the
// selected adapter: a later session may run a different tool.
const controls = new Set([
  ".agent",
  ".agents.md",
  ".agent.md",
  ".devin",
  ".grok",
  ".agents",
  ".antigravity",
  ".claude",
  ".claude.json",
  ".claude-plugin",
  ".codex",
  ".codex-plugin",
  ".gemini",
  ".geminiignore",
  ".codebuddy",
  ".codebuddy.json",
  ".codebuddyignore",
  ".trae",
  ".traerules",
  ".traeignore",
  ".cursor",
  ".cursor-plugin",
  ".cursorrules",
  ".cursorignore",
  ".cursorindexingignore",
  ".copilot",
  ".github",
  ".kiro",
  ".cline",
  ".clinerules",
  ".clineignore",
  ".windsurf",
  ".windsurfrules",
  ".roo",
  ".roorules",
  ".roomodes",
  ".rooignore",
  ".continue",
  ".continuerules",
  ".qwen",
  ".opencode",
  "opencode.json",
  "opencode.jsonc",
  ".aider.conf.yml",
  ".aiderignore",
  ".mcp",
  ".mcp.json",
  "mcp.json",
  "mcp_config.json",
  ".mcp.jsonc",
  ".junie",
  ".zed",
  ".husky",
  ".githooks",
  ".vscode",
  ".idea",
  ".devcontainer",
  ".devcontainer.json",
  "devcontainer.json",
  ".envrc",
  ".env",
  ".pre-commit-config.yaml",
  ".gitlab-ci.yml",
  "lefthook.yml",
  ".lefthook.yml",
  ".mise.toml",
  "mise.toml",
  ".direnv",
  ".git",
  ".gitconfig",
  ".gitmodules",
  ".gitattributes",
  ".gitignore",
  ".lfsconfig",
  "copilot-instructions.md",
  "skill.md",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".pnpmfile.cjs",
  "pnpmfile.cjs",
]);

function protectedPart(part: string, checkShortNames: boolean) {
  // Fold compatibility forms (full-width characters included), accents,
  // format controls, and dot variants before matching a whole component.
  const name = part
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/[。｡]/g, ".")
    .replace(/[. ]+$/, "");
  const stem = name.endsWith(".md") ? name.slice(0, -3) : name;
  return (
    controls.has(name) ||
    name.startsWith(".env.") ||
    // Ask about mixed-script lookalikes in dotfiles or instruction names.
    ((name.startsWith(".") || name.endsWith(".md")) &&
      /[a-z]/.test(stem) &&
      /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(name)) ||
    /^(?:agents?|claude|gemini|codebuddy|qwen|cursor|trae|copilot|opencode)(?:\.[^.]+)*\.md$/.test(
      name,
    ) ||
    /\.(?:agent\.md|instructions\.md|prompt\.md|code-workspace)$/.test(name) ||
    /^\.roorules-/.test(name) ||
    // Existing components also undergo a native lookup. Never guess the
    // destination of an unresolved short name, e.g. in a new subtree.
    (checkShortNames && /^[^. ]{1,6}~\d+(?:\.[^. ]{1,3})?$/.test(name)) ||
    /[/\\]/.test(name)
  );
}

export function protectedPath(path: string, checkShortNames = true) {
  return path.split(/[\\/]/).some((part) => protectedPart(part, checkShortNames));
}

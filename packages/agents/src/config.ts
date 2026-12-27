export interface Launch {
  id: string;
  // Only for AIs the user added.
  name?: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  adapterVersion?: string;
  minimumCliVersion?: string;
  stopMs?: number;
  requestMs?: number;
}
export const codex = (cli: string, command = "codex-acp"): Launch => ({
  id: "codex",
  command,
  adapterVersion: "2.18.0",
  minimumCliVersion: "0.166.0",
  env: { CODEX_PATH: cli },
});
export const claude = (cli: string, command = "claude-agent-acp"): Launch => ({
  id: "claude",
  command,
  adapterVersion: "0.120.1",
  minimumCliVersion: "2.1.327",
  env: { CLAUDE_CODE_EXECUTABLE: cli },
});

import { type AgentCommand, ServiceError, VendorPreferences } from "@olivercode/contracts";

// An option is only compiled by its own driver. Keep raw --agent, --mcp and
// arbitrary CLI arguments behind the existing program policy.
export function vendorOptions(
  driver: string,
  input?: VendorPreferences,
  version?: string,
): { args: string[]; kiroMode?: string } {
  if (!input) return { args: [] };
  const result = VendorPreferences.safeParse(input);
  if (!result.success) throw new ServiceError("invalid_argument");
  const { agent, disabledServers, disabledTools, disabledSkills, chrome } = result.data;
  if (
    (driver !== "claude" && (disabledSkills || chrome !== undefined)) ||
    (driver !== "copilot" && disabledServers) ||
    (driver !== "claude" && driver !== "copilot" && disabledTools) ||
    (driver !== "kiro" && driver !== "copilot" && agent)
  )
    throw new ServiceError("invalid_argument");
  const args: string[] = [];
  if (driver === "copilot") {
    if (disabledTools?.length) args.push(`--excluded-tools=${disabledTools.join(",")}`);
    for (const name of disabledServers ?? []) args.push(`--disable-mcp-server=${name}`);
    if (agent) args.push(`--agent=${agent}`);
  }
  if (driver === "kiro" && agent) {
    const [major = 0, minor = 0] = version?.split(".").map(Number) ?? [];
    if (major >= 3) return { args: ["--agent-engine=v3"], kiroMode: agent };
    if (major === 2 && minor >= 36) args.push("--agent-engine=v2");
    args.push("--agent", agent);
  }
  return { args };
}

export function vendorCommands(driver: string, commands: AgentCommand[]) {
  if (
    driver === "copilot" &&
    commands.some((c) => c.name === "init") &&
    !commands.some((c) => c.name === "init suppress")
  )
    return [
      ...commands,
      { name: "init suppress", description: "关闭这个项目的 Copilot 说明文件提示" },
    ];
  return commands;
}

// These are transport invariants. They are never supplied by the renderer.
export const piFlags = [
  "--mode",
  "rpc",
  "--no-tools",
  "--no-extensions",
  "--no-mcp",
  "--no-skills",
  "--no-prompt-templates",
  "--no-context-files",
  "--no-themes",
  "--offline",
  "--no-approve",
];
export const pi = {
  id: "pi",
  name: "Pi",
  command: "pi",
  args: [] as string[],
  login: { terminal: true, args: piFlags.slice(2) },
  homepage: "https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md",
  capabilities: { protocol: "rpc", options: "probe", resume: "probe", quota: false },
  modes: { do: "native" },
  errors: {},
  script: undefined,
  registryId: undefined,
  minimum: undefined,
  minimumWindows: undefined,
} as const;

export function piArguments(args: string[]) {
  return (
    !args.length ||
    (args.length === 2 &&
      args[0] === "--thinking" &&
      /^(off|minimal|low|medium|high|xhigh|max)$/.test(args[1] ?? ""))
  );
}

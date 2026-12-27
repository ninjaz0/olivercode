import { isDeepStrictEqual } from "node:util";
import { ServiceError, type SetupAgent, SetupApi } from "@olivercode/contracts";
import type { Call } from "./wire.ts";

export interface TestedCommand {
  command: string;
  args: string[];
}

interface Context {
  tested?: TestedCommand;
  status(): Promise<SetupAgent[]>;
  plan(agentId: string): Promise<{ source: string; command: string }>;
  picked(path: string): Promise<boolean>;
  confirm(message: string, detail: string): Promise<boolean>;
}
function visible(value: string) {
  if (!value.trim() || /[\p{Cc}\p{Bidi_Control}]/u.test(value))
    throw new ServiceError("invalid_argument");
  return value;
}
const quote = (s: string) =>
  JSON.stringify(s).replace(
    /[\p{Bidi_Control}]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

export async function authorizeProgram(call: Call, context: Context) {
  const { method, input } = call;
  const api = SetupApi.methods;
  if (!["configure", "install", "test", "addCustom"].includes(method)) return;
  const ask = async (message: string, detail: string) => {
    if (!(await context.confirm(message, detail))) throw new ServiceError("cancelled");
  };
  if (method === "test" && !api.test.input.parse(input).command) return;
  let name: string;
  let command: string;
  let args: string[];
  let variables: string[] = [];
  let changed = false;
  if (method === "addCustom" || method === "test") {
    const draft =
      method === "test" ? api.test.input.parse(input) : api.addCustom.input.parse(input);
    name = "name" in draft ? visible(draft.name) : "测试启动命令";
    command = visible(draft.command ?? "");
    args = draft.args ?? [];
    variables = "env" in draft ? Object.keys(draft.env) : [];
    // The custom-program form first probes, then saves the same command.
    // A successful probe can authorize exactly that next save, with no edits.
    if (
      method === "addCustom" &&
      !variables.length &&
      isDeepStrictEqual(context.tested, { command, args })
    )
      return;
    changed = args.length > 0;
  } else {
    const { agentId } =
      method === "install" ? api.install.input.parse(input) : api.configure.input.parse(input);
    const agent = (await context.status()).find((item) => item.agentId === agentId);
    if (!agent) throw new ServiceError("unknown_agent");
    name = visible(agent.name);
    if (method === "install") {
      const plan = await context.plan(agentId);
      await ask("允许安装或更新这个 AI 程序？", [name, plan.source, plan.command].join("\n\n"));
      return;
    }
    const patch = api.configure.input.parse(input);
    args = patch.args ?? agent.args;
    changed = !isDeepStrictEqual(args, agent.args);
    variables = Object.keys(patch.env ?? {});
    const newPath = patch.path != null && (!agent.pathChosen || patch.path !== agent.path);
    if (!newPath && !changed && !variables.length) return;
    command = visible(
      patch.path === null ? `自动查找 ${agent.name}` : (patch.path ?? agent.path ?? agent.name),
    );
  }
  // An already selected executable only grants its path. Added arguments and
  // environment still require explicit authorization.
  if (!changed && !variables.length && (await context.picked(command))) return;
  const details = [name, [command, ...args].map(quote).join(" ")];
  if (variables.length) details.push(`更改环境变量 ${variables.map(quote).join("、")}`);
  await ask(
    method === "test" ? "允许测试并使用这个启动命令？" : "允许使用这个启动命令？",
    details.join("\n\n"),
  );
  if (method === "test") return { command, args };
}

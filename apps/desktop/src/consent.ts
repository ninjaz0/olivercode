import { isDeepStrictEqual } from "node:util";
import { ServiceError, type SetupAgent, SetupApi } from "@olivercode/contracts";
import { validateArgs } from "@olivercode/setup";
import { vendors } from "../../../packages/agents/src/vendors/index.ts";
import { piFlags } from "../../../packages/agents/src/vendors/pi.ts";
import type { Call } from "./wire.ts";

export interface TestedCommand {
  command: string;
  args: string[];
}

interface Context {
  tested?: TestedCommand;
  approvedArguments?(): void;
  automaticUpdates?(): Promise<boolean>;
  status(): Promise<SetupAgent[]>;
  impact?(id: string): Promise<string[]>;
  plan(
    agentId: string,
    planId?: string,
  ): Promise<{
    source: string;
    command: string;
    launch?: string;
    version?: string;
    integrity?: string;
    name?: string;
  }>;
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
  if (
    ![
      "configure",
      "install",
      "test",
      "testModel",
      "addAccount",
      "addCustom",
      "removeCustom",
      "updatePreferences",
    ].includes(method)
  )
    return;
  const ask = async (message: string, detail: string) => {
    if (!(await context.confirm(message, detail))) throw new ServiceError("cancelled");
  };
  if (method === "removeCustom") {
    const { agentId, removeVersion } = api.removeCustom.input.parse(input);
    if (!removeVersion) return;
    const current = (await context.status()).find((a) => a.agentId === agentId);
    if (
      !current?.registryVersions?.includes(removeVersion) ||
      current.version !== removeVersion ||
      !current.path
    )
      throw new ServiceError("plan_expired");
    await ask(
      "同时删除这个版本的程序？",
      [
        visible(current.name),
        visible(removeVersion),
        visible(current.path),
        "只删除 OliverCode 目录里的这份程序，保留其他版本、登录目录和对话。",
      ].join("\n"),
    );
    return;
  }
  if (method === "updatePreferences") {
    if (api.updatePreferences.input.parse(input).automatic && !(await context.automaticUpdates?.()))
      await ask(
        "空闲时自动更新助手程序？",
        "允许 OliverCode 从厂商官网下载并运行安装脚本，更新由它安装且未被替换的助手。共用这个程序的账号也会更新。可以随时在 AI 设置里关闭。",
      );
    return;
  }
  if (method === "install") {
    const { agentId, planId } = api.install.input.parse(input);
    const plan = await context.plan(agentId, planId);
    const name = plan.name ?? (await context.status()).find((a) => a.agentId === agentId)?.name;
    if (!name) throw new ServiceError("unknown_agent");
    await ask(
      "允许安装或更新这个 AI 程序？",
      [visible(name), plan.version, plan.source, plan.command, plan.integrity, plan.launch]
        .filter(Boolean)
        .join("\n\n"),
    );
    return;
  }
  if (method === "addAccount") {
    const { driverId, name, shareWith } = api.addAccount.input.parse(input);
    const vendor = vendors.find((v) => v.id === driverId);
    await ask(
      "允许检查并使用这个 AI 程序？",
      [
        visible(name),
        vendor
          ? [vendor.command, ...(driverId === "pi" ? piFlags : vendor.args)].join(" ")
          : visible(driverId),
        shareWith ? "共用已有登录" : "使用这个程序的设置文件夹",
      ].join("\n"),
    );
    return;
  }
  if (method === "testModel") {
    const { agentId, modelId } = api.testModel.input.parse(input);
    const agent = (await context.status()).find((a) => a.agentId === agentId);
    if (!agent) throw new ServiceError("unknown_agent");
    await ask(
      "在临时文件夹试选模型？",
      [visible(agent.name), visible(modelId), "会新建一次会话，不发送消息。"].join("\n"),
    );
    return;
  }
  if (method === "test" && !api.test.input.parse(input).command) return;
  let name: string;
  let command: string;
  let args: string[];
  let variables: string[] = [];
  let changed = false;
  let tasks: string[] = [];

  if (method === "addCustom" || method === "test") {
    const draft =
      method === "test" ? api.test.input.parse(input) : api.addCustom.input.parse(input);
    name = "name" in draft ? visible(draft.name) : "测试启动命令";
    command = visible(draft.command ?? "");
    args = draft.args ?? [];
    variables = "env" in draft ? Object.keys(draft.env) : [];
    // The custom-program form first probes, then saves the same command.
    // A successful probe can authorize exactly that next save, with no edits.
    validateArgs(args);
    if (
      method === "addCustom" &&
      !variables.length &&
      isDeepStrictEqual(context.tested, { command, args })
    ) {
      context.approvedArguments?.();
      return;
    }
    changed = args.length > 0;
  } else {
    const { agentId } = api.configure.input.parse(input);
    const agent = (await context.status()).find((item) => item.agentId === agentId);
    if (!agent) throw new ServiceError("unknown_agent");
    name = visible(agent.name);
    const patch = api.configure.input.parse(input);

    if (patch.reset) {
      if (agent.source !== "builtin") throw new ServiceError("unknown_agent");
      const affected = (await context.impact?.(agentId)) ?? [];
      await ask(
        "恢复这个 AI 的默认设置？",
        [
          name,
          "会自动查找程序，恢复启动参数并清除模型偏好、账号颜色、登录方式和超时设置。保留登录目录和任务记录。",
          ...(agent.envNames.length ? ["删除变量 " + agent.envNames.map(quote).join("、")] : []),
          ...(affected.length ? ["会影响这些任务", ...affected.map(quote)] : []),
        ].join("\n"),
      );
      return;
    }
    const vendor = patch.vendor;
    if (vendor) {
      const changes = [];
      if (vendor.chrome && !agent.vendor?.chrome)
        changes.push(
          "允许 Claude 在执行任务时连接 Chrome 扩展，可能读取网页和操作已登录的站点。网页权限由扩展单独管理。",
        );
      if (vendor.agent && vendor.agent !== agent.vendor?.agent)
        changes.push(
          `使用助手「${visible(vendor.agent)}」。它可以加载项目里的指令和工具，请只在信任的项目中使用这个账号。`,
        );
      if (changes.length) await ask("启用这个 AI 的专用选项？", [name, ...changes].join("\n"));
    }
    args = patch.args ?? agent.args;
    changed = !isDeepStrictEqual(args, agent.args);
    variables = Object.keys(patch.env ?? {});
    const newPath =
      patch.path === null
        ? agent.pathChosen
        : patch.path !== undefined && (!agent.pathChosen || patch.path !== agent.path);
    if (!newPath && !changed && !variables.length) return;
    tasks = (await context.impact?.(agentId)) ?? [];
    command = visible(
      patch.path === null ? `自动查找 ${agent.name}` : (patch.path ?? agent.path ?? agent.name),
    );
  }
  const unknown = validateArgs(args);

  // An already selected executable only grants its path. Added arguments and
  // environment still require explicit authorization.
  if (
    !unknown.length &&
    !tasks.length &&
    !changed &&
    !variables.length &&
    (await context.picked(command))
  )
    return;
  if (/https?:\/\/|[?&](?:code|token|key)=/i.test(command)) throw new ServiceError("invalid_path");
  const details = [name, [command, ...args].map(quote).join(" ")];
  if (unknown.length)
    details.push(
      "软件不认识这个参数，它可能让 AI 不再询问你。",
      ...unknown.map((arg, i) => `${i + 1}. ${quote(arg)}`),
    );
  if (variables.length) details.push(`更改环境变量 ${variables.map(quote).join("、")}`);
  if (tasks.length) details.push("这些任务下次继续时需要确认登录", ...tasks.map(quote));
  await ask(
    method === "test" ? "允许测试并使用这个启动命令？" : "允许使用这个启动命令？",
    details.join("\n\n"),
  );
  if (unknown.length) context.approvedArguments?.();
  if (method === "test") return { command, args };
}

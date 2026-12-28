import { availableParallelism, release } from "node:os";
import type { ConnectServer } from "@olivercode/contracts";
import { type AppCall, refuse, stale } from "./app.ts";
import { type ActionScope, fingerprint, listPage, untrusted } from "./app-policy.ts";
import { type AppServices, available } from "./app-services.ts";

const names = { textSize: "文字大小", motion: "动效", clock: "时钟", sendKey: "发送消息" };
const words: Record<string, string> = {
  small: "小",
  normal: "正常",
  large: "大",
  off: "关闭",
  fast: "快速",
  "24": "24 小时",
  "12": "12 小时",
  local: "跟随系统",
  enter: "回车",
  mod_enter: "Ctrl / ⌘ + 回车",
};
function summary(s: ConnectServer) {
  return {
    serverId: s.serverId,
    version: s.version,
    name: s.draft.name,
    enabled: s.enabled,
    choice: s.choice,
    reviewRequired: s.changed,
    tools: s.tools.map(({ name, enabled, choice, app }) => ({ name, enabled, choice, app })),
  };
}
export async function environmentAction(
  services: AppServices,
  call: Extract<
    AppCall,
    { name: "environment" | "set_preferences" | "mcp_servers" | "mcp_server_update" }
  >,
  { task, ask, guard }: ActionScope,
) {
  if (call.name === "environment") {
    const prefs = services.settings?.current();
    return {
      os: process.platform,
      arch: process.arch,
      release: release(),
      runtime: process.versions.node,
      parallelism: availableParallelism(),
      preferences: prefs && {
        textSize: prefs.textSize,
        clock: prefs.clock,
        sendKey: prefs.sendKey,
        motion: prefs.motion,
      },
    };
  }
  if (call.name === "set_preferences") {
    const settings = available(services.settings);
    const current = { ...settings.current() };
    const keys = (Object.keys(call.args) as (keyof typeof names)[]).filter(
      (k) => call.args[k] !== current[k],
    );
    if (!keys.length) return { updated: false };
    await ask({
      title: "修改这台电脑上的使用偏好",
      detail: keys
        .map((k) => `${names[k]} · ${words[current[k]]} → ${words[call.args[k] ?? ""]}`)
        .join("\n"),
      external: true,
    });
    guard();
    if (
      Object.keys(call.args).some(
        (k) => settings.current()[k as keyof typeof names] !== current[k as keyof typeof names],
      )
    )
      refuse(stale);
    await settings.save(call.args);
    return { updated: true };
  }
  const api = available(services.connect);
  const context = { projectDir: task.projectDir, taskId: task.taskId };
  const read = async (target: { projectDir: string; taskId?: string } = context) => {
    const { servers } = await api.status(target);
    guard();
    return servers.map(summary);
  };
  if (call.name === "mcp_servers") return listPage(await read(), call.args.offset, call.args.part);
  const { serverId, version, choice, tool } = call.args;
  async function inspect() {
    const server = (await read()).find((s) => s.serverId === serverId && s.version === version);
    const current = tool ? server?.tools.find((t) => t.name === tool) : server;
    if (!server || !current) refuse("外接工具已变，请用 mcp_servers 重新查看。");
    const project = (await read({ projectDir: task.projectDir, taskId: undefined })).find(
      (s) => s.serverId === serverId && s.version === version,
    );
    if (!project) refuse(stale);
    const allowed =
      project.enabled && (!tool || project.tools.some((t) => t.name === tool && t.enabled));
    if (choice === "on" && !allowed) refuse("项目未启用这个工具。请用户在外接工具里核对并启用。");
    const next = choice === "on" || (choice === "inherit" && allowed);
    if (next && server.reviewRequired) refuse("工具清单有变化，请用户先核对。");
    return { server, current, project, next };
  }
  const before = await inspect();
  if (before.current.choice === choice) return { updated: false };
  const effect = before.next ? "开启" : "关闭";
  await ask({
    title: `仅为当前任务${effect}外接工具`,
    external: true,
    detail: [
      task.title,
      `${before.server.name}${tool ? ` · ${tool}` : ""}`,
      choice === "inherit" ? "恢复跟随项目" : undefined,
      before.next ? "下轮可用，调用时仍按原规则确认" : "停用后不能再调用",
    ]
      .filter(Boolean)
      .join("\n"),
  });
  if (fingerprint(await inspect()) !== fingerprint(before)) refuse(stale);
  guard();
  await api.change({ context, choice, target: { kind: "server", serverId, version, tool } });
  return untrusted({ updated: true, enabled: before.next });
}

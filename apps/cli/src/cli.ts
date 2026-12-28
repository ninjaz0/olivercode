import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs, stripVTControlCharacters } from "node:util";
import {
  type AppClient,
  AppSettings,
  BackgroundAction,
  FlowValues,
  ScheduleDraft,
  ServiceError,
} from "@olivercode/contracts";
import { makeClient } from "../../desktop/src/wire.ts";
import { dial, version } from "../../host/src/channel.ts";
import { policyText, readPolicy, template } from "../../host/src/policy.ts";
import { serviceManager, target } from "../../host/src/service.ts";
import { doctor } from "./doctor.ts";
import { json, ok, pathOf, type Result, receipt, required, taskAction } from "./tasks.ts";

export interface ConsoleIO {
  root: string;
  packaged: boolean;
  input(): Promise<string>;
  out(value: string): void;
  err(value: string): void;
  confirm?(message: string): Promise<boolean>;
  start?(background: boolean): Promise<void>;
}
const help = `OliverCode  ${version}
olivercode 文件夹
olivercode mcp  （使用设置里复制的专用配置，通过标准输入输出连接）
olivercode run "要做的事" [--project 文件夹] [--agent 编号] [--model 型号] [--permission ask|edit|auto|all] [--copy] [--wait] [--json]
olivercode send 任务号 "下一句话" [--wait]
olivercode answer 任务号 问题号 '{"字段":"回答"}' [--wait]
olivercode list | show 任务号 | wait 任务号 | stop 任务号 | settle 任务号 | reopen 任务号
olivercode permission 任务号 [ask]
olivercode project list | show 文件夹 | pin 文件夹 | unpin 文件夹 | untrust 文件夹
olivercode schedule list | runs 编号 | run 编号 | enable 编号 | disable 编号 | remove 编号 | save 文件
olivercode flow list | pending | runs 流程号 | run 流程号 [输入文件] [--wait] | show 运行号 | wait 运行号 | stop 运行号
olivercode pair [computer] | remote status | remote check | remote revoke 设备号
olivercode usage [--date 年-月-日] | cost [--from 日期 --to 日期] | quota [--refresh --agent 编号]
olivercode theme [system|light|dark] | backup list | backup create | db check | db repair
olivercode policy show | validate 文件 | template mdm|reg|admx|adml 文件
olivercode start | serve | service status|install|repair|restart|stop|remove|uninstall
olivercode status | doctor | logs | trace | processes | feedback | version
消息可用 - 从标准输入读取。遇到审批，请到桌面查看原文并决定。退出码 0 成功，1 失败，2 等人处理。`;
const messages: Record<string, string> = {
  engine_unavailable:
    "未连接到引擎。请打开 OliverCode 或启动后台服务。若执行中断开，请先用 list 核对进度。",
  host_version: "版本不同，请用同一版本的 OliverCode 重启后台服务。",
  untrusted_project: "请先在桌面选择并信任这个文件夹。",
  folder_not_selected: "请先在桌面选择并信任这个文件夹。",
  consent_required: "需要你确认。请在桌面查看操作后决定。",
  missing_folder: "找不到文件夹，请检查路径。",
  permission_wider: "这比你在桌面给这个项目选的权限更宽。请先在桌面的项目设置里改。",
  task_missing: "找不到任务，请用 list 核对任务号。",
  task_busy: "任务正在进行中，请用 wait 等这一轮结束。",
  turn_changed: "任务已开始下一轮。请用 show 核对前一轮的结果。",
  agent_missing: "没有可用的 AI，请先在设置中启用。",
  managed_policy: "这项操作受组织规则限制，请用 policy show 查看求助方式。",
  invalid_json: "格式不正确，请检查 JSON 内容和字段。",
  invalid_arguments: "参数不完整或无法识别，请运行 olivercode help。",
  policy_invalid: "组织规则格式有误，请检查版本和字段。",
  policy_expired: "组织规则过期，请联系管理员。",
  service_unavailable: "请在安装的 OliverCode 中管理登录服务。",
  service_missing: "还没有安装后台服务，请先运行 service install。",
  desktop_running: "桌面正在运行引擎。请在设置中重启服务，或退出桌面后重试。",
  service_not_ready: "未连上重启后的服务，请用 doctor 和 logs 检查启动记录。",
  remote_off: "请先在桌面设置中打开设备互联，然后重新配对。",
  flow_missing: "找不到流程，请用 flow list 核对编号。",
  service_change_failed: "未能更改后台服务，请检查登录项权限和服务状态。",
};
function localDate(text: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(text)) throw new ServiceError("invalid_arguments");
  const date = new Date(`${text}T00:00:00`);
  if (!Number.isFinite(+date) || date.getDate() !== Number(text.slice(-2)))
    throw new ServiceError("invalid_arguments");
  return date;
}
const clean = (text: string) =>
  stripVTControlCharacters(text).replace(/[\p{Cc}\p{Bidi_Control}]/gu, (ch) =>
    ch === "\n" || ch === "\t" ? ch : "",
  );
const flags = { string: { type: "string" }, bool: { type: "boolean" } } as const;
function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        project: flags.string,
        agent: flags.string,
        model: flags.string,
        permission: flags.string,
        wait: flags.bool,
        stdin: flags.bool,
        copy: flags.bool,
        json: flags.bool,
        date: flags.string,
        from: flags.string,
        to: flags.string,
        refresh: flags.bool,
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch {
    throw new ServiceError("invalid_arguments");
  }
}
async function contents(path: string | undefined, io: ConsoleIO) {
  return path === "-" ? io.input() : readFile(required(path), "utf8");
}
async function execute(argv: string[], io: ConsoleIO): Promise<Result> {
  const { values: f, positionals } = parse(argv);
  const args = positionals[0] === "task" ? positionals.slice(1) : positionals;
  const [verb, sub, arg] = args;
  const progress = (message: string) => io.err(clean(message));
  if (f.version || verb === "version") return ok({ version }, version);
  if (f.help || verb === "help" || !verb) return ok({ help }, help);
  if (verb === "doctor" || verb === "feedback" || verb === "logs") {
    const report = await doctor(io.root);
    if (verb === "logs") return ok(report.logs, report.logs.join("\n"));
    if (verb === "feedback")
      return ok({
        version,
        connection: report.connection,
        policy: report.policy,
        logs: report.logs,
        hint: "请核对以上信息后自行发送。未上传任何内容。",
      });
    return ok(report);
  }
  if (verb === "policy") {
    if (sub === "validate") return ok(policyText(await contents(arg, io)));
    if (sub === "template") {
      if (arg !== "mdm" && arg !== "reg" && arg !== "admx" && arg !== "adml")
        throw new ServiceError("invalid_arguments");
      const document = template(arg, policyText(await contents(args[3], io)));
      return ok({ document }, document);
    }
    if (sub && sub !== "show") throw new ServiceError("invalid_arguments");
    const link = await dial(io.root).catch(() => undefined);
    if (!link) return ok(await readPolicy());
    try {
      return ok(await link.call({ service: "local", method: "policy", input: {} }));
    } finally {
      link.close();
    }
  }
  if (verb === "start" || verb === "serve") {
    if (!io.start) throw new ServiceError("service_unavailable");
    await io.start(verb === "serve");
    return ok({ started: true }, "已启动");
  }
  if (verb === "service" || verb === "uninstall") {
    let desktop = false;
    async function running() {
      const link = await dial(io.root).catch(() => undefined);
      desktop = !!link && !link.background;
      if (!link) return false;
      link.close();
      return link.background;
    }
    const manager = serviceManager(
      {
        ...target(io.root, io.packaged),
        async transition(restart, change) {
          if (restart && desktop) throw new ServiceError("desktop_running");
          await change();
          if (!restart) return;
          for (let retry = 0; retry < 50; retry++) {
            await delay(250);
            if (await running()) return;
          }
          throw new ServiceError("service_not_ready");
        },
      },
      running,
    );
    if (verb === "service" && (!sub || sub === "status")) return ok(await manager.status());
    const action = BackgroundAction.safeParse(verb === "uninstall" ? "uninstall" : sub);
    if (!action.success) throw new ServiceError("invalid_arguments");
    const plan = await manager.plan({ action: action.data });
    if (action.data === "restart" && desktop) throw new ServiceError("desktop_running");
    for (const line of plan.steps) progress(line);
    if (!io.confirm || !(await io.confirm("确认执行以上更改？")))
      return { code: 2, value: plan, text: "尚未执行，请在交互式终端中确认。" };
    return ok(await manager.apply(plan));
  }
  const link = await dial(io.root);
  try {
    if (verb === "status") return ok({ version, background: link.background, realAI: link.realAI });
    const client: AppClient = makeClient(
      async (call) => ({ ok: true, value: await link.call(call) }),
      () => {},
    );
    const request = client.engine.request;
    switch (verb) {
      case "project": {
        if (!sub || sub === "list") return ok(await request({ type: "projects" }));
        const projectDir = await pathOf(required(arg));
        if (sub === "show") return ok(await request({ type: "project", projectDir }));
        if (sub === "trust" || sub === "add") throw new ServiceError("consent_required");
        const commandId = randomUUID();
        if (sub === "untrust")
          return ok(receipt(await request({ type: "untrust", projectDir, commandId })));
        if (sub === "pin" || sub === "unpin")
          return ok(
            receipt(
              await request({ type: "save_project", projectDir, pinned: sub === "pin", commandId }),
            ),
          );
        break;
      }
      case "schedule": {
        if (!sub || sub === "list") return ok(await client.schedules.list({}));
        if (sub === "save") {
          const schedule = ScheduleDraft.safeParse(json(await contents(arg, io)));
          if (!schedule.success) throw new ServiceError("invalid_json");
          return ok(await client.schedules.save({ schedule: schedule.data }));
        }
        const scheduleId = required(arg);
        if (sub === "enable" || sub === "disable")
          return ok(await client.schedules.setEnabled({ scheduleId, enabled: sub === "enable" }));
        if (sub === "remove") return ok(await client.schedules.remove({ scheduleId }));
        if (sub === "run") return ok(await client.schedules.runNow({ scheduleId }));
        if (sub === "runs") return ok(await client.schedules.runs({ scheduleId }));
        break;
      }
      case "flow": {
        const flows = client.flows;
        if (!sub || sub === "list") return ok(await flows.list({}));
        if (sub === "pending") return ok(await flows.pending({}));
        const id = required(arg);
        if (sub === "runs") return ok(await flows.history({ flowId: id }));
        if (sub === "show") return ok(await flows.read({ runId: id }));
        if (sub === "stop") return ok(await flows.stop({ runId: id }));
        let runId = id;
        if (sub === "run") {
          const selected = (await flows.list({})).flows.find((v) => v.flowId === id);
          if (!selected) throw new ServiceError("flow_missing");
          const input = FlowValues.safeParse(args[3] ? json(await contents(args[3], io)) : {});
          if (!input.success) throw new ServiceError("invalid_json");
          const run = await flows.start({
            flowId: id,
            revision: selected.revision,
            requestId: randomUUID(),
            input: input.data,
          });
          if (!f.wait) return ok(run, run.runId);
          runId = run.runId;
        } else if (sub !== "wait") break;
        let last = "";
        for (;;) {
          const run = await flows.read({ runId });
          const text = [runId, run.current, run.state].filter(Boolean).join("  ");
          if (text !== last) progress(text);
          last = text;
          if (run.state === "waiting")
            return { code: 2, value: run, text: "请到桌面核对流程待办。" };
          if (run.state === "done" || run.state === "skipped") return ok(run);
          if (run.state === "failed" || run.state === "stopped")
            return { code: 1, value: run, text: "流程已停止或失败，请用 flow show 查看。" };
          await delay(500);
        }
      }
      case "pair":
      case "remote": {
        if (verb === "pair" || sub === "pair") {
          if (!io.confirm) throw new ServiceError("consent_required");
          const status = await client.remote.status({});
          if (!status.route) throw new ServiceError("remote_off");
          if (!(await io.confirm("生成一次性配对链接？现有邀请会失效。最终授权仍需在桌面确认。")))
            throw new ServiceError("consent_required");
          const desktop = (verb === "pair" ? sub : arg) === "computer";
          const { url, computerUrl, expiresAt } = await client.remote.invite({});
          if (desktop && !computerUrl) throw new ServiceError("invalid_response");
          // Only the interactive terminal sees the invitation. Keep it out of JSON and pipes.
          progress(desktop ? (computerUrl ?? url) : url);
          if (desktop)
            return ok({ expiresAt }, "请在另一台电脑粘贴链接，在主机桌面核对数字并选择权限。");
          return ok({ expiresAt }, "请在自己的设备打开链接，到桌面核对数字并选择权限。");
        }
        if (!sub || sub === "status") return ok(await client.remote.status({}));
        if (sub === "check") {
          const value = await client.remote.check({});
          return { code: value.ok ? 0 : 1, value };
        }
        if (sub === "revoke") return ok(await client.remote.revoke({ deviceId: required(arg) }));
        if (sub === "enable") throw new ServiceError("consent_required");
        break;
      }
      case "usage":
      case "cost": {
        const from = f.date || f.from ? localDate(required(f.date ?? f.from)) : new Date();
        from.setHours(0, 0, 0, 0);
        const to = f.date ? new Date(from) : f.to ? localDate(f.to) : new Date();
        to.setHours(0, 0, 0, 0);
        to.setDate(to.getDate() + 1);
        if (+to <= +from) throw new ServiceError("invalid_arguments");
        const data = await request({ type: "usage", from: +from, to: +to, bucket: "day" });
        if (data.type !== "usage") throw new ServiceError("invalid_response");
        return ok(
          verb === "usage"
            ? data
            : {
                from: +from,
                to: +to,
                costUsd: data.total.cost ?? null,
                unpriced: data.unpriced,
                unknownTurns: data.unknownTurns,
                buckets: data.buckets,
              },
        );
      }
      case "quota": {
        if (f.refresh)
          receipt(
            await request({
              type: "refresh_quota",
              commandId: randomUUID(),
              agentId: required(f.agent),
            }),
          );
        const data = await request({ type: "agents" });
        if (data.type === "agents")
          return ok(
            data.agents
              .filter((a) => !f.agent || f.agent === a.status.agentId)
              .map((a) => ({ agentId: a.status.agentId, quota: a.quota })),
          );
        break;
      }
      case "theme": {
        if (sub && !AppSettings.shape.theme.safeParse(sub).success)
          throw new ServiceError("invalid_arguments");
        const result = sub
          ? await client.settings.set({ theme: sub })
          : await client.settings.get({});
        return ok({ theme: result.theme }, result.theme);
      }
      case "backup":
        if (!sub || sub === "list") return ok(await client.health.backups({}));
        if (sub === "create") return ok(await client.local.backup({}));
        break;
      case "db": {
        if (sub === "check" || sub === "repair") {
          const plan = await client.health.preview({ kind: "repair" });
          if (sub === "check") return ok(plan);
          return {
            code: 2,
            value: { plan, hint: "请在设置的「修复记录」中核对并确认。" },
            text: "请在设置的「修复记录」中核对并确认。",
          };
        }
        break;
      }
      case "processes":
        return ok(await client.health.tasks({}));
      case "trace":
        return ok(await client.local.diagnostics({}));
      case "run":
      case "create":
      case "send":
      case "answer":
      case "stop":
      case "show":
      case "list":
      case "wait":
      case "settle":
      case "reopen":
      case "approve":
      case "permission":
        return await taskAction(client, args, f, io.input, progress);
    }
    throw new ServiceError("invalid_arguments");
  } finally {
    link.close();
  }
}
export async function runCli(argv: string[], io: ConsoleIO) {
  const asJson = argv.includes("--json");
  try {
    const result = await execute(argv, io);
    if (asJson) io.out(JSON.stringify(result.value));
    else if (result.text !== undefined) {
      if (result.code) io.err(clean(result.text));
      else io.out(clean(result.text));
    } else io.out(JSON.stringify(result.value, null, 2));
    return result.code;
  } catch (error) {
    const code = error instanceof ServiceError ? error.code : "operation_failed";
    const hint = messages[code] ?? "未能完成，请运行 olivercode doctor 或在桌面核对状态。";
    io.err(hint);
    if (asJson) io.out(JSON.stringify({ error: code, hint }));
    return [
      "consent_required",
      "untrusted_project",
      "folder_not_selected",
      "login_required",
      "approval_required",
    ].includes(code)
      ? 2
      : 1;
  }
}

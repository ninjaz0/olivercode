import { basename } from "node:path";
import {
  type AppSettings,
  type Cadence,
  type ComputersApi,
  type ConnectApi,
  type FlowsApi,
  type ForgeApi,
  type Handlers,
  type IssuePlan,
  type IssueTool,
  limitPermission,
  Organizer,
  Schedule,
  ScheduleDraft,
  type SchedulesApi,
  type Service,
  type TerminalApi,
} from "@olivercode/contracts";
import { type AppCall, AppProblem, refuse, stale } from "./app.ts";
import {
  type ActionScope,
  appPermission,
  fingerprint,
  listPage,
  permissionLabel,
  untrusted,
} from "./app-policy.ts";

export interface AppServices {
  connect?: Pick<Handlers<typeof ConnectApi>, "status" | "change">;
  computers?: Pick<Handlers<typeof ComputersApi>, "overview" | "refresh" | "visit">;
  flows?: Handlers<typeof FlowsApi>;
  schedules?: Handlers<typeof SchedulesApi> & {
    save(
      input: Parameters<Handlers<typeof SchedulesApi>["save"]>[0],
      original: Schedule | undefined,
    ): ReturnType<Handlers<typeof SchedulesApi>["save"]>;
  };
  settings?: {
    current: () => AppSettings;
    save: (
      patch: Partial<
        Pick<
          AppSettings,
          | "sidebar"
          | "organizer"
          | "theme"
          | "appearance"
          | "textSize"
          | "motion"
          | "clock"
          | "sendKey"
        >
      >,
    ) => Promise<unknown>;
    presets: readonly string[];
  };
  project?: (
    input: { parent: string; name: string; git: boolean; url?: string },
    signal: AbortSignal,
  ) => Promise<{ projectDir: string }>;
  terminal?: Pick<Service<typeof TerminalApi>, "subscribe"> & {
    handlers: Pick<Handlers<typeof TerminalApi>, "list">;
  };
  forge?: Pick<
    Handlers<typeof ForgeApi>,
    | "target"
    | "connection"
    | "list"
    | "detail"
    | "log"
    | "links"
    | "link"
    | "watch"
    | "plan"
    | "execute"
  >;
  issues?: (
    name: IssueTool,
    input: unknown,
    context: {
      taskId: string;
      signal: AbortSignal;
      allowed: (permission: "read" | "write" | "link") => Promise<boolean>;
      review: (plan: IssuePlan) => Promise<boolean>;
    },
  ) => Promise<unknown>;
}
export function available<T>(value: T | undefined): T {
  if (value === undefined) refuse("此功能尚未连接，请在软件中检查对应服务。");
  return value;
}

export function cadenceLabel(value: Cadence) {
  switch (value.kind) {
    case "daily":
      return `每天 ${value.time}`;
    case "weekly":
      return `每周${value.days.map((d) => " 一二三四五六日"[d]).join("、")} ${value.time}`;
    case "monthly":
      return `每月 ${value.day} 日 ${value.time}`;
    case "every":
      return `每隔 ${value.minutes} 分钟`;
    case "once":
      return new Date(value.at).toLocaleString("zh-CN");
  }
}
type Timer = Extract<
  AppCall,
  {
    name: "list_schedules" | "read_schedule" | "schedule_task" | "run_schedule" | "delete_schedule";
  }
>;
export async function timerAction(
  api: NonNullable<AppServices["schedules"]>,
  call: Timer,
  { task, ask, guard }: ActionScope,
) {
  async function list() {
    const rows = await api.list({});
    guard();
    return rows.schedules
      .filter((s) => s.projectDir === task.projectDir)
      .map((s) => Schedule.parse(s));
  }
  const items = await list();
  if (call.name === "list_schedules")
    return listPage(
      items.map(({ scheduleId, title, enabled, cadence, nextAt, problem, permission }) => ({
        scheduleId,
        title,
        enabled,
        cadence,
        nextAt,
        problem,
        permission,
      })),
      call.args.offset,
      call.args.part,
    );
  const { scheduleId } = call.args;
  const old = items.find((s) => s.scheduleId === scheduleId);
  if (scheduleId && !old) refuse("当前项目找不到这项安排，请重新查看定时列表。");
  async function recheck() {
    if (
      old &&
      fingerprint((await list()).find((s) => s.scheduleId === scheduleId) ?? null) !==
        fingerprint(old)
    )
      refuse(stale);
    guard();
  }
  if (call.name === "read_schedule" && old) {
    const { title, cadence, enabled, nextAt, work, quiet, catchUp, agentId, mode } = old;
    const { runs } = await api.runs({ scheduleId: old.scheduleId });
    return untrusted(
      {
        title,
        cadence,
        enabled,
        nextAt,
        quiet,
        catchUp,
        agentId,
        permission: old.permission,
        targetTaskId: old.targetTaskId,
        conditional: !!old.condition,
        mode,
        work: work.kind === "text" ? work : { kind: "tool" },
        runs,
      },
      call.args.offset,
    );
  }
  if (call.name === "delete_schedule" && old) {
    await ask({
      title: "删除定时安排",
      detail: `${old.title} · ${cadenceLabel(old.cadence)}\n保留之前做过的任务。`,
    });
    await recheck();
    await api.remove({ scheduleId: old.scheduleId });
    return { removed: true };
  }
  if (old && limitPermission(old.permission, task.permission) !== old.permission)
    refuse(
      `原安排是「${permissionLabel[old.permission]}」，超出当前任务的「${permissionLabel[task.permission]}」范围。请用户在「定时」里核对。`,
    );
  function describe(draft: ScheduleDraft) {
    return [
      draft.agentId === task.agentId ? "当前 AI" : draft.agentId,
      draft.mode === "new"
        ? "每次新开任务"
        : draft.mode === "same"
          ? "沿用同一任务"
          : "沿用任务，每次重开对话",
      permissionLabel[draft.permission],
      "会使用额度",
    ].join(" · ");
  }
  const workText = (draft: ScheduleDraft) =>
    draft.work.kind === "text" ? draft.work.text : `使用原模板 · ${draft.work.toolId}`;
  if (call.name === "run_schedule" && old) {
    await ask({
      title: "现在做一次，会使用额度",
      detail: [
        old.title,
        task.projectDir,
        describe(old),
        workText(old),
        old.condition && "保留原启动条件",
      ]
        .filter(Boolean)
        .join("\n"),
      remember: `run/${old.scheduleId}/${old.agentId}/${old.permission}`,
    });
    await recheck();
    const run = await api.runNow({ scheduleId: old.scheduleId });
    if (run.state === "failed" || run.state === "skipped")
      refuse("本次没有启动，请在「定时」查看原因，检查任务和文件夹是否可用。");
    return { taskId: run.taskId, runId: run.runId, state: run.state };
  }
  if (call.name !== "schedule_task") refuse(stale);
  const { text, permission, scheduleId: _, ...patch } = call.args;
  if (old && permission && old.permission !== permission)
    refuse("修改定时安排时会保留原权限，请去掉 permission 后重试。");
  if (old?.work.kind === "tool" && text !== undefined)
    refuse("原安排使用模板。要保留模板请去掉 text，模板内容可在「定时」里修改。");
  const draft = ScheduleDraft.parse({
    ...(old
      ? ScheduleDraft.strip().parse(old)
      : {
          projectDir: task.projectDir,
          agentId: task.agentId,
          modelId: task.modelId,
          permission: appPermission(task.permission, permission),
        }),
    ...patch,
    work: text !== undefined ? { kind: "text", text } : old?.work,
  });
  const { times } = await api.preview({ cadence: draft.cadence });
  if (!times.length) refuse("这个时间已经过去，请换一个未来的时间。");
  const label = cadenceLabel(draft.cadence);
  await ask({
    title: `${old ? "修改" : "新建"}定时任务 · ${label}`,
    detail: [
      draft.title,
      `文件夹 · ${task.workDir === task.projectDir ? basename(task.projectDir) : task.projectDir}`,
      describe(draft),
      draft.permission === "ask" ? "到点后遇到要同意的操作会停下等你" : undefined,
      workText(draft),
      draft.condition ? "保留原启动条件" : undefined,
      `按本机时间，${draft.catchUp ? "错过时补做最近一次" : "错过不补做"}${draft.quiet ? "，没事不提醒" : ""}`,
      old && !old.enabled ? "当前已暂停" : undefined,
    ]
      .filter(Boolean)
      .join("\n"),
    remember: scheduleId
      ? `edit/${scheduleId}/${draft.agentId}/${draft.permission}`
      : `create/${draft.permission}`,
  });
  await recheck();
  const saved = await api.save({ scheduleId, schedule: draft }, old);
  return {
    scheduleId: saved.scheduleId,
    permission: draft.permission,
    enabled: saved.enabled,
    nextAt: saved.nextAt,
    time: label,
  };
}

const words: Record<string, string> = {
  system: "跟随系统",
  light: "浅色",
  dark: "深色",
  default: "默认",
  pine: "松绿",
  warm: "暖色",
  iris: "鸢尾",
  contrast: "高对比度",
  normal: "标准",
  high: "高",
  less: "减少",
  off: "关闭",
  group: "按分组",
  progress: "按进度",
  folder: "按文件夹",
  repository: "按仓库",
  created: "创建时间",
  recent: "最近活动",
  narrow: "窄",
  wide: "宽",
  title: "标题",
  status: "状态",
  project: "项目",
  agent: "AI",
  time: "时间",
  pull: "合并请求",
  true: "开",
  false: "关",
};
export function display(value: string | number | boolean) {
  return Object.hasOwn(words, String(value)) ? words[String(value)] : String(value);
}
export async function appearanceAction(
  settings: NonNullable<AppServices["settings"]>,
  call: Extract<AppCall, { name: "theme" | "set_theme" }>,
  { ask, guard }: ActionScope,
) {
  const current = settings.current();
  const { theme, sidebar, appearance = {} } = current;
  const organizer = Organizer.parse(current.organizer ?? {});
  if (call.name === "theme") {
    const { light, dark, contrast, vision, chatWidth, transparency } = appearance;
    const { grouping, sort, row, width, multiline } = organizer;
    return untrusted({
      theme,
      light,
      dark,
      contrast,
      vision,
      chatWidth,
      transparency,
      presets: settings.presets,
      group: sidebar.group,
      grouping,
      sort,
      row,
      width,
      multiline,
    });
  }
  const { preset, theme: mode, group, grouping, sort, row, width, multiline, ...style } = call.args;
  const patch: Partial<AppSettings> = {};
  if (preset && !settings.presets.includes(preset)) refuse("没有这个主题，请先查看可选配色。");
  if (mode) patch.theme = mode;
  if (preset || Object.keys(style).length)
    patch.appearance = {
      ...appearance,
      ...style,
      ...(preset
        ? {
            light: preset,
            dark: preset,
            previous: { light: appearance.light, dark: appearance.dark, mode: theme },
          }
        : {}),
    };
  if (group) patch.sidebar = { ...sidebar, group };
  if (grouping || sort || row || width || multiline !== undefined) {
    const next = { ...organizer };
    if (grouping) next.grouping = grouping;
    if (sort) next.sort = sort;
    if (row) next.row = row;
    if (width) next.width = width;
    if (multiline !== undefined) next.multiline = multiline;
    patch.organizer = next;
  }
  const labels: Record<string, string> = {
    theme: "主题",
    preset: "配色",
    group: "侧栏",
    grouping: "项目",
    sort: "排序",
    row: "每行显示",
    width: "侧栏宽度",
    multiline: "标题换行",
    vision: "色觉",
    chatWidth: "对话宽度",
    transparency: "透明效果",
    contrast: "对比度",
  };
  await ask({
    title: "调整外观和侧栏",
    detail: Object.entries(call.args)
      .map(
        ([k, v]) => `${labels[k]} · ${Array.isArray(v) ? v.map(display).join("、") : display(v)}`,
      )
      .join("\n"),
    remember: "appearance",
  });
  guard();
  if (
    Object.keys(patch).some(
      (key) => settings.current()[key as keyof AppSettings] !== current[key as keyof AppSettings],
    )
  )
    refuse(stale);
  await settings.save(patch);
  return { updated: true };
}

export async function waitBackground(
  terminal: NonNullable<AppServices["terminal"]>,
  id: string | undefined,
  { task, signal, guard }: ActionScope,
  offset = 0,
  part = 0,
) {
  const list = async () => {
    const { terminals } = await terminal.handlers.list({ projectDir: task.workDir });
    guard();
    return terminals.filter(
      (t) => t.taskId === task.taskId && !t.loginAgentId && t.projectDir === task.workDir,
    );
  };
  if (!id)
    return listPage(
      (await list()).map(({ terminalId, title, running }) => ({ terminalId, title, running })),
      offset,
      part,
    );
  const target = (await list()).find((t) => t.terminalId === id);
  if (!target) refuse("本任务没有这条后台命令，请先查看可等的命令。");
  if (!target.running) return { ended: true, exitCode: target.exitCode };
  return new Promise<{ ended: true; exitCode?: number }>((resolve, reject) => {
    const cancel = () => finish(false);
    const finish = (ended: boolean, exitCode?: number) => {
      off();
      signal.removeEventListener("abort", cancel);
      if (ended) resolve({ ended, exitCode });
      else reject(new AppProblem("等待已取消或后台命令已换，请重新查看。"));
    };
    const off = terminal.subscribe((event) => {
      if (event.type === "terminal" && event.terminal.terminalId === id) {
        if (event.terminal.instance !== target.instance) finish(false);
        else if (!event.terminal.running) finish(true, event.terminal.exitCode);
      } else if (
        event.type === "closed" &&
        event.terminalId === id &&
        event.instance === target.instance
      )
        finish(true);
    });
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) return cancel();
    // Close the read/subscribe race without polling.
    void list().then((rows) => {
      const row = rows.find((t) => t.terminalId === id);
      if (!row || row.instance !== target.instance) finish(false);
      else if (!row.running) finish(true, row.exitCode);
    }, cancel);
  });
}

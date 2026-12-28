import type { Cadence, ScheduleRun } from "@olivercode/contracts";
import { problems } from "./shared/text.ts";

export { problems };

export const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
export const kindNames = {
  daily: "每天",
  weekly: "每周",
  monthly: "每月",
  every: "每隔",
  once: "一次",
} satisfies Record<Cadence["kind"], string>;
export const modes = { new: "每次新开一个", same: "接着同一个任务", fresh: "固定任务，每次新会话" };
export const states = {
  running: "在做",
  waiting: "等你",
  done: "做完了",
  failed: "没做成",
  skipped: "已跳过",
  missed: "错过了",
} satisfies Record<ScheduleRun["state"], string>;
const reasons: Record<string, string> = {
  ...problems,
  condition_unmet: "条件没通过，这次没做",
  condition_changed: "文件夹或命令变了，请重新确认",
  condition_timeout: "检查条件超过 60 秒，已停止",
  condition_overflow: "检查条件时输出太多，已停止",
  condition_interrupted: "检查条件时中断了，请核对后再试",
  condition_failed: "条件命令没能运行，请检查命令和文件夹",
  checking: "正在检查条件",
  enqueued: "已排队，等任务有空再发",
  queue_paused: "排队已暂停，请到任务里确认发送",
  queue_uncertain: "不确定消息是否送达，请到任务里核对",
  queue_removed: "已从队列移除，这次没做",
  task_busy: "上一次还没做完，这次跳过了",
  login_required: "请先在设置里登录这个 AI",
  quota_exhausted: "额度用完了，恢复后可以再试",
  recovery_pending: "文件夹正在恢复，完成后再试",
  missing_values: "工具的填空变了，请重新填好再试",
  tool_unavailable: "没能准备好工具，请先检查工具和自带的文件",
  interrupted: "上一次停在一半，请打开任务查看",
  stopped: "任务已停止",
  confirming: "正在确认任务有没有开始",
  awaiting_approval: "等你同意",
  awaiting_answer: "等你回答",
  task_deleted: "任务已删除，下次会新开一个",
  task_changed: "任务已更改，请检查文件夹和 AI 后再试",
  turn_changed: "任务已开始下一轮，请打开任务核对结果",
  restore_failed: "没能取回任务，请先打开任务查看",
  permission_changed: "权限变了，请检查任务权限后再试",
  unavailable: "暂时联系不上引擎，请稍后再试",
  rejected: "没能开始，请检查任务设置后再试",
  failed: "这次没做成，请打开任务查看",
};
export const text = {
  title: "定时任务",
  add: "加一个",
  create: "加一个定时任务",
  edit: "改定时任务",
  what: "做什么",
  when: "什么时候",
  next: "下一次",
  last: "上一次",
  history: "看以前几次",
  moreRuns: "再看以前的",
  historyFailure: "没能读出以前的记录，请重试。",
  deletedTask: "任务已删除",
  openHint: "OliverCode 开着才会按时做",
  launch: "开机自动打开",
  launched: "以后开机自动打开",
  nothing: "没什么事",
  orderExample: "汇总了 23 单，一共 4,812 元",
  earlierExample: "汇总了 19 单，一共 3,960 元",
  editExample: "改 汇总.xlsx",
  never: "还没做过",
  off: "停着",
  finished: "已结束",
  now: "现在做一次",
  change: "改",
  enable: "开关",
  start: "开始做了",
  view: "去看看",
  schedule: "定时",
  action: "操作",
  name: "任务名字",
  prompt: "到时间要做什么",
  time: "时间",
  where: "在哪做",
  mode: "做的时候",
  binding: "固定到",
  firstTask: "第一次做时新建",
  targetGone: "目标不可用，请重新选择",
  bound: "这个任务已有定时安排，请换一个",
  busy: "任务正忙时",
  policies: { skip: "跳过", next_turn: "排队", next_step: "下一步插话" },
  condition: "先检查条件",
  conditionHint: "填一行命令，返回 0 才做",
  conditionEmpty: "请输入一行不含隐藏字符的命令",
  conditionDenied: "没有同意运行命令，定时任务还没保存。",
  freshHint: "保留历史，每次从新会话开始。删除任务会一并删除定时安排。",
  fixedHint: "删除固定的任务会一并删除定时安排。",
  askBefore: "保存时要确认命令和文件夹。每次最多 60 秒，输出最多 64 KB。",

  quiet: "没什么事就不提醒",
  catchUp: "错过了就补做最近一次",
  soon: "接下来",
  days: "星期几",
  monthDay: "每月几号",
  minutes: "间隔分钟数",
  minute: "分钟",
  day: "日",
  date: "日期",
  folder: "选择文件夹",
  other: "选其他文件夹",
  agent: "选择 AI",
  permission: "权限",
  save: "存好",
  saved: "存好了",
  cancel: "取消",
  remove: "删除",
  removed: "删掉了",
  undo: "撤销",
  restored: "已恢复",
  discard: "放弃修改",
  stay: "继续改",
  leave: "定时任务还没存好，确定离开吗？",
  loading: "正在读",
  empty: "还没有定时任务",
  retry: "重试",
  loadFailure: "没能读出定时任务，请检查磁盘空间和文件权限后重试。",
  damaged: (n: number) =>
    `有 ${n} 个定时任务的文件损坏，已备份原文件。请检查列表，重新添加缺少的任务。`,
  saveFailure: "没能保存，请检查文件夹和磁盘空间后重试。",
  toolFailure: "没能读出工具，请检查工具箱后重试。",
  failed: "没能开始，请检查文件夹和 AI 设置后重试。",
  noJob: "找不到这个定时任务，请重新选择。",
  noAgent: "没有可用的 AI，请先在设置里安装或登录。",
  pending: "上一次还在确认中，请稍后再试。",
  future: "请选择以后的时间",
  chooseDay: "请至少选一天",
  chooseTime: "请选择时间",
  range: "请输入 5 到 10080 之间的整数",
  monthRange: "请输入 1 到 31 之间的整数",
  week: (day: number) => `周${weekdays[day - 1]}`,
  today: "今天",
  tomorrow: "明天",
  yesterday: "昨天",
  monthDate: (month: number, day: number) => `${month} 月 ${day} 日`,
  shortDate: (month: number, day: number) => `${month}/${day}`,
  every: (n: number) => (n % 60 === 0 ? `每隔 ${n / 60} 小时` : `每隔 ${n} 分钟`),
  monthly: (n: number) => `每月 ${n} 日`,
  tool: (name: string) => `工具 · ${name}`,
  sample: [
    { title: "每天早上汇总昨天的订单", folder: "发票" },
    { title: "每周一检查网站有没有坏链接", folder: "咖啡店网站" },
    { title: "月底整理发票", folder: "发票" },
  ] as const,
};
export function reasonLabel(run: ScheduleRun) {
  return run.reason && Object.hasOwn(reasons, run.reason) ? reasons[run.reason] : undefined;
}
export function errorLabel(error: unknown, fallback: string) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (code === "cancelled" || code === "access_denied") return text.conditionDenied;
  if (code === "target_bound") return text.bound;
  if (code === "task_changed") return text.targetGone;
  if (code === "target_archived") return problems.target_archived;
  if (code === "past_time") return text.future;
  if (code === "schedule_pending") return text.pending;
  if (code === "not_found") return text.noJob;
  return fallback;
}

export function duration(run: ScheduleRun) {
  if (
    run.startedAt === undefined ||
    run.endedAt === undefined ||
    run.endedAt < run.startedAt ||
    run.state === "skipped" ||
    run.state === "missed"
  )
    return "";
  const seconds = Math.max(1, Math.round((run.endedAt - run.startedAt) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const pad = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return `${hours ? `${hours} 小时 ${pad(minutes)}` : minutes} 分 ${pad(seconds % 60)} 秒`;
}

export function historyLine(run: ScheduleRun) {
  if (run.state === "missed") return "没做，软件没开着或电脑在睡眠";
  if (run.state === "skipped" && run.reason === "task_busy") return "没做，上一次还没做完";
  if (run.state === "waiting" && run.note)
    return `${reasonLabel(run) ?? states.waiting} · ${run.note}`;
  return run.note ?? reasonLabel(run) ?? states[run.state];
}

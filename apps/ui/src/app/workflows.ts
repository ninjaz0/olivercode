import type { EngineCommand, EngineQuery, NativeEnginePort, Response } from "@olivercode/contracts";

type WithoutId<T> = T extends EngineCommand ? Omit<T, "commandId"> : never;
export type Operation = WithoutId<EngineCommand>;
export type Result<K extends Response["type"]> = Extract<Response, { type: K }>;
export async function query<K extends EngineQuery["type"]>(
  engine: NativeEnginePort,
  request: EngineQuery & { type: K },
) {
  const r = await engine.request(request);
  if (r.type !== request.type) throw new Error("invalid_response");
  return r as Result<K>;
}
export async function apply(engine: NativeEnginePort, action: Operation) {
  const commandId = crypto.randomUUID();
  const reply = await engine.request({ ...action, commandId });
  if (reply.type !== "receipt" || reply.commandId !== commandId) throw new Error("invalid_receipt");
  if (
    reply.status !== "done" &&
    !(action.type === "move_tasks" && reply.status === "failed" && reply.results?.length)
  )
    throw new Error(reply.error ?? reply.status);
  return reply;
}

export const flow = {
  settle: "自动收好",
  settleHint: "只收好已读、已完成的闲置任务。置顶、稍后提醒和还要你处理的任务都会留下。",
  dayLabel: "闲置天数",
  after: (n: number) => `闲置 ${n} 天后`,
  preview: "先看会收哪些",
  previewHint: (n: number, days: number) =>
    `这次有 ${n} 个任务已完成并闲置至少 ${days} 天。确认后会定期收好，文件都会保留。`,
  settled: (n: number) => `已开启自动收好，这次收好了 ${n} 个任务`,
  settleConfirm: "确认并开启",
  stalePreview: "列表已过期或天数已改，请重新查看。",
  pending: "还没确认，暂不自动收好",
  off: "关闭",
  disable: "关闭自动收好",
  batches: "最近自动收好的任务",
  count: (n: number) => `${n} 个任务`,
  restored: (n: number) => `已放回活动列表 ${n} 个任务`,
  undo: "整批撤回",
  skip: "不要自动收",
  allow: "允许自动收好",
  orderUp: "将任务或分组上移",
  orderDown: "将任务或分组下移",
  hint: (up: string, down: string) =>
    ["拖动排序", up && `${up} 上移`, down && `${down} 下移`].filter(Boolean).join(" · "),
  bottom: "已经在末尾了",
  top: "已经在最前面了",
  moved: "已调整位置",
  refused: "这些任务没能移动",
  partial: (n: number) => `已移动 ${n} 个，以下任务没能移动`,
  stale: "位置已变，请重新选择放置的位置。",
  missingGroup: "分组已经移除，请换一个分组。",
  many: "一次最多移动 1,000 个任务。",
  missingPreset: "这个提醒时间已经移除，请重新选择。",
  loadTimes: "没能读取常用提醒时间，还可以选择具体日期。",
  presets: "常用提醒时间",
  presetHint: "用本地时间提醒你，已经设好的提醒不会变。",
  presetNew: "添加时间",
  presetName: "提醒名称",
  presetExample: "例如，下班前",
  days: "天后",
  nextTime: "下一次到这个时间",
  wakeTime: "提醒时间",
  when: (n: number) => (n ? `${n} 天后` : "下次"),
  dropPreset: (name: string) => `移除提醒时间 ${name}`,
  emptyPreset: "还没有常用时间",
  save: "保存",
  back: "返回修改",
  retry: "重试",
  failed: "没能读出数据，请重试。",
  move: "换个文件夹接着做",
  to: "选一个已信任的文件夹",
  picker: "选其他文件夹…",
  moving: "只带对话和方案过去。旧文件、附件、可撤回的改动和旁边问会留在原任务里。",
  moveNote: "原任务和旁边问会存档。新任务沿用标题、分组和模型，重新询问权限，等你发话才开始。",
  moveConfirm: "在这里接着做",
  movedTask: "已换到新文件夹，可以继续对话了",
  copy: "请先把副本的改动放回原文件夹，再换位置。",
  scheduled: "这个任务有定时安排，请先解除关联。",
  unavailable: "这个任务现在无法移动，请先处理待办和排队消息。",
  same: "请选择和原来不同的文件夹。",
  untrusted: "目标文件夹还没有获得信任，请重新选择。",
  match: "这段对话有了新的进展，请重新确认。",
  jobs: "小活用哪个模型",
  jobsHint: "开启后，会把选定的少量文字发给 AI，可能消耗额度。默认全部关闭。",
  cheap: "自动选便宜的模型",
  cheapHint: "在支持纯文字、知道价格且有额度的模型里选",
  daily: "每日上限",
  suggestHint:
    "原生建议可能按轮消耗额度。没有建议时，可能额外调用一次模型。建议只填入草稿，不会自动发送。",
  history: "找回发过的话",
  historyHint: (key: string) =>
    `${key ? `输入框空着时按 ${key} 查看。` : ""}选中一句只会填进草稿。`,
  more: "更早的消息",
  only: "这个任务",
  all: "全部任务",
  empty: "还没发过消息",
  missing: (n: number) => `${n} 个附件已经不在或需要重新选择`,
  files: (n: number) => `${n} 个附件`,
  acceptLabel: "填入猜到的下一句",
  accept: (key: string) => `${key} 填入 · Esc 忽略`,
};

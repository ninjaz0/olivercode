import type { Schedule } from "@olivercode/contracts";

export function label(value: string) {
  return value.replace(/[\p{Bidi_Control}\p{Cc}]/gu, " ");
}

export const viewSchedule = "看定时任务";
export const blocked = (n: number) => `有 ${n} 个定时任务没能开始，请查看定时任务列表`;

export const problems = {
  target_archived: "固定的任务已存档，取回任务后再打开定时开关",
  untrusted: "文件夹不再受信任，请重新选择并确认",
  folder_missing: "找不到文件夹，请检查位置或重新选择",
  agent_missing: "AI 不可用，请在设置里启用或换一个 AI",
  tool_missing: "找不到工具，请在工具箱里恢复它",
} satisfies Record<NonNullable<Schedule["problem"]>, string>;

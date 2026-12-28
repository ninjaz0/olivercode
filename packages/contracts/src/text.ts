// Shared allowlist. A page, project name or tool cannot supply window text.
export const taskTitles = {
  queued: "排队中",
  running: "正在做",
  awaiting_approval: "等你同意",
  awaiting_answer: "等你回答",
  completed: "做完了",
  plan: "方案等你看",
  stopped: "已停止",
  failed: "意外停了",
  quota_exhausted: "额度用完",
  interrupted: "停在一半",
  login_required: "要重新登录",
};
export function windowTitle(state?: keyof typeof taskTitles) {
  return state ? `OliverCode · ${taskTitles[state]}` : "OliverCode";
}
const titles = new Set(Object.values(taskTitles).map((label) => `OliverCode · ${label}`));
export function safeTitle(title: string, enabled: boolean) {
  return enabled && titles.has(title) ? title : windowTitle();
}

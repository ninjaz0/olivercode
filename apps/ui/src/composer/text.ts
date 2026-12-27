import type { PermissionMode, TaskState } from "@olivercode/contracts";
export const words = {
  newTask: "想做什么，或者按 / 选一个工具",
  more: "接着说",
  vague: "让它说清楚要做什么",
  followUp: "补充一句",
  approval: "不允许的话，告诉它该怎么做",
  answer: "或者写你自己的想法",
  edit: "改排队的话",
  save: "保存",
  cancel: "取消",
  add: "添加",
  remove: "移除",
  files: "图片或文件",
  folder: "整个文件夹",
  mention: "提到文件、任务",
  slash: "工具和技能",
  stash: "先放着",
  stashed: "先放着了",
  restore: "放着的",
  paste: "粘贴的图片",
  image: "图片",
  task: "任务",
  send: "发送",
  denyAndSend: "拒绝这次并发送",
  queuedAnswer: "补充的话已排队，请先回答上面的问题。",
  stop: "停止",
  pick: "选择文件夹",
  choose: "其他文件夹",
  scratch: "不用文件夹",
  recent: "最近的文件夹",
  trust: "信任这个文件夹？",
  trustYes: "信任并继续",
  trustBody: "AI 可以在这里读写文件、运行命令。只信任你了解的文件夹。",
  addAgent: "添加 AI",
  agent: "选 AI 和模型",
  model: "模型",
  thinking: "思考",
  unknown: "查不到额度",
  left: "剩",
  used: "已用",
  permission: "权限",
  context: "上下文",
  compact: "压缩前面的对话",
  clear: "清空，重新开始",
  compactHint: "腾出上下文",
  clearHint: "清空前面的对话",
  tools: "工具箱",
  noMatch: "没找到",
  loading: "正在找",
  retry: "重试",
  empty: "还没有可用的 AI",
  background: "在后台开始了",
  chooseAgain: "这里读不到文件路径，请重新选择文件。",
  drop: "松开放进对话",
  sent: "已发送",
  switchAgent: "换个 AI",
  queued: "做完这一步就告诉它",
  paused: "等你发送",
  now: "现在就说",
  change: "改一改",
  delete: "删掉",
  noDraft: "还没写要说的话",
  noAccess: "这个文件夹还没有被信任。",
  issue: "没能完成这一步，请再试一次。",
  failed: "没能发送，输入的内容还在，请再试一次。",
  attachmentError: "没能添加附件，请检查文件后再试。",
  unsupportedImage: "这个 AI 不支持图片，请换个 AI 或移除图片。",
  unsupportedFile: "这个 AI 不支持文件，请换个 AI 或移除文件。",
  savedElsewhere: "这句话已经发出或移除了，改过的内容还在输入框里。",
  stale: "这条请求已经处理过了。",
  unsupported: "这个 AI 不支持这项操作。",
  missing: "文件夹找不到了，请先选新位置。",
  archived: "任务已存档，请先移回任务列表。",
  recovery: "请先处理上次没做完的撤回。",
  readError: "没能读取列表，请重试。",
  busy: "任务状态变了，请确认后再试。",
  redirect: "去看看",
  command: "命令",
  waiting: "请先处理上面的请求。",
  imageAlt: "图片附件",
  failedSettings: "设置没有保存，请再试一次。",
  invalidChoice: "这个选项已经失效，请重新选择。",
  unauthenticated: "要重新登录",
  title: (title: string) => `@任务「${title}」`,
};
export const permissions: Record<PermissionMode, readonly [string, string]> = {
  ask: ["每次都问", "改文件、运行命令都先问你"],
  edit: ["改文件不问", "运行命令才问你"],
  auto: ["自动判断", "放心的直接做，拿不准的问你"],
  all: ["全部不问", "直接做，不停下来"],
};
export function agentName(id: string) {
  switch (id) {
    case "codex":
      return "Codex";
    case "claude":
      return "Claude Code";
    case "anti":
    case "antigravity":
      return "Antigravity";
    default:
      return id;
  }
}
export function placeholder(state?: TaskState, vague?: boolean) {
  if (!state) return words.newTask;
  if (state === "running" || state === "queued") return words.followUp;
  if (state === "awaiting_approval") return vague ? words.vague : words.approval;
  if (state === "awaiting_answer") return words.answer;
  return words.more;
}
const errors = new Map([
  ["unsupported_image", words.unsupportedImage],
  ["unsupported_file", words.unsupportedFile],
  ["untrusted_project", words.noAccess],
  ["unsupported", words.unsupported],
  ["unsupported_permission", words.unsupported],
  ["unsupported_config", words.unsupported],
  ["invalid_transition", words.busy],
  ["task_busy", words.busy],
  ["recovery_pending", words.recovery],
  ["task_archived", words.archived],
  ["archived", words.archived],
  ["folder_missing", words.missing],
  ["unknown_option", words.invalidChoice],
  ["stale_request", words.stale],
  ["login_required", words.unauthenticated],
]);
export function errorText(error: unknown, fallback = words.issue) {
  const code =
    typeof error === "object" && error && "code" in error
      ? String(error.code)
      : error instanceof Error
        ? error.message
        : String(error);
  return errors.get(code) ?? fallback;
}

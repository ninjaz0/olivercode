export const copy = {
  title: "AI",
  welcome: "先连上一个 AI",
  start: "开始",
  other: "其他 AI",
  addAi: "添加 AI",
  add: "添加",
  more: "从目录里找更多",
  byCommand: "用启动命令添加",
  custom: "启动命令",
  example: "例如 traecli acp serve",
  test: "测试一下",
  testing: "正在测试",
  works: "程序可以运行",
  failedTest: "程序没有正常回应。请检查位置和启动命令，再试一次。",
  cancel: "取消",
  back: "返回",
  done: "完成",
  ok: "装好了",
  retry: "重试",
  save: "保存",
  saving: "正在保存",
  select: "选择",
  auto: "自动查找",
  check: "重新检查",
  checking: "正在检查",
  none: "没有",
  unknown: "查不到",
  disabled: "已停用",
  enable: "启用",
  missing: "没有安装",
  broken: "程序无法运行",
  outdated: "版本太旧",
  empty: "还没有 AI",
  login: "登录",
  logout: "退出登录",
  loggingIn: "登录中",
  retryLogin: "重新登录",
  tryAgain: "再试一次",
  openSettings: "去设置",
  chooseLocation: "选择程序",
  loggedIn: "已登录",
  loggedOut: "未登录",
  noLogin: "无需登录",
  loginUnknown: "查不到",
  loginHint: "在浏览器里登录，登好后这里会自动关上。",
  loginTitle: (name: string) => `登录 ${name}`,
  failedOpenWindow: "没能打开登录程序。",
  failedCloseWindow: "没能关闭登录程序。",
  failedLoginCheck: "暂时查不到登录状态。",
  loginIncomplete: "登录没有完成。",
  loggingOut: "正在退出登录",
  loginElsewhere: "请在 AI 程序里登录，再点重新检查。",
  install: "安装",
  installing: "正在安装",
  downloading: "正在下载",
  update: "更新",
  updateAll: "全部更新",
  plan: "看看会运行什么",
  source: "来源",
  command: "运行命令",
  settings: "设置",
  name: "名字",
  account: "账号",
  quota: "剩余额度",
  usedQuota: "已用额度",
  version: "版本",
  program: "程序",
  location: "位置",
  args: "启动参数",
  argumentsHint: "每行一个参数",
  environment: "环境变量",
  key: "变量名",
  value: "变量值",
  replace: "留空不改",
  addEnv: "加一个变量",
  edit: "编辑",
  remove: "移除",
  deleting: "正在移除",
  newTask: "新任务默认",
  model: "模型",
  importTitle: "导入以前的对话",
  import: "导入",
  importing: "正在导入",
  scanning: "正在查找以前的对话",
  noHistory: "没找到可以导入的对话",
  refresh: "刷新",
  loading: "正在查找 AI",
  chooseProgram: "选择启动程序",
  needName: "请填上名字和启动命令。",
  invalidCommand: "请检查启动命令的引号，或点「选择」找到程序。",
  invalidEnv: "每个变量要有不同的名字，只能用英文字母、数字和下划线，不能以数字开头。",
  invalidArgs: "请检查启动参数，批处理程序的参数不能包含百分号或换行。",
  failedLoad: "没有读到 AI 设置，请重新检查。",
  failedSave: "没能保存，请检查磁盘空间和写入权限，再试一次。",
  failedRegistry: "没有打开 AI 目录，请检查网络后重试。",
  failedPick: "没有打开文件选择窗口，请重试。",
  failedInspect: "没能连上 AI。请检查程序位置和版本，再重新检查。",
  failedLogin: "登录没有完成，请检查网络。",
  failedCancelLogin: "没能取消登录，请再试一次。",
  failedLogout: "没能退出登录，请重试。",
  failedQuota: "暂时查不到额度，请稍后再试。",
  failedPlan: "没能获取安装方法，请重试。",
  failedInstall: "没有装好。请检查网络和安装权限，再试一次。",
  failedDownload: "没有下载成功。请检查网络，再试一次。",
  failedVerify: "安装后仍未找到可用的程序。请重新检查或选择程序位置。",
  failedStop: "没能停止安装，请再试一次。",
  timedOut: "等得太久了。请检查网络，再试一次。",
  busy: "这个 AI 正在安装，请稍后再试。",
  chosen: "请先把程序位置改回自动查找。",
  failedScan: "没能读取以前的对话，请检查文件权限后重试。",
  failedImport: "导入没完成，请重试。已导入的对话会跳过。",
  unavailable: "当前引擎还不能导入对话。原来的记录仍在。",
  expired: "记录有变化，请重新查找。",
  failedRemove: "没能移除，请重试。",
  required: (version: string) => `至少需要 ${version}`,
  conversations: (n: number) => `${n} 段对话`,
  imported: (n: number, skipped: number) =>
    `导入好了，${n} 段对话${skipped ? `，跳过 ${skipped} 段` : ""}`,
  reset: (at: string) => `${at} 恢复`,
  use: (name: string) => `使用 ${name}`,
  removePrompt: (name: string) => `移除「${name}」？`,
  manage: (name: string) => `设置 ${name}`,
  removeEnv: (name: string) => `移除变量 ${name}`,
  visibleQuota: (index: number) => `额度 ${index}`,
};
export function problem(error: unknown, fallback: string) {
  const code = error && typeof error === "object" && "code" in error ? error.code : error;
  switch (code) {
    case "invalid_environment":
      return copy.invalidEnv;
    case "invalid_path":
      return copy.invalidCommand;
    case "invalid_argument":
      return copy.invalidArgs;
    case "load_failed":
      return copy.failedLoad;
    case "save_failed":
      return copy.failedSave;
    case "download_failed":
      return copy.failedDownload;
    case "verify_failed":
      return copy.failedVerify;
    case "install_busy":
      return copy.busy;
    case "path_chosen":
      return copy.chosen;
    case "timeout":
      return copy.timedOut;
    case "scan_expired":
      return copy.expired;
    case "import_unavailable":
      return copy.unavailable;
    default:
      return fallback;
  }
}

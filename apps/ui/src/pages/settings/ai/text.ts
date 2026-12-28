export const copy = {
  models: "显示哪些模型",
  addModel: "加一个模型",
  modelId: "模型型号",
  modelName: "显示名字",
  rename: "改名字",
  modelDefault: "新任务默认模型",
  useOriginal: "跟随程序",
  currentOnly: "已经在进行的任务会保留原来的模型。",
  trial: "试选",
  trialHint: "会在临时文件夹新建一次会话，试选成功后才能使用。不会发消息。",
  origin: {
    reported: "本机程序",
    stale: "上次查到，待复查",
    pending: "手填，待试选",
    selected: "手填，试选成功",
  },
  show: (name: string) => `显示 ${name}`,
  moveUp: (name: string) => `上移 ${name}`,
  moveDown: (name: string) => `下移 ${name}`,
  noModels: "还没查到可选模型。有些 AI 在开始任务后才会提供列表。",
  accountAdd: "再加一个账号",
  keyLogin: "用 API 密钥",
  keyHelp: "填写厂商指定的变量名和密钥。只在这个账号里使用。",
  refreshModel: "重新查找模型",
  loginAgain: "换登录",
  shared: "共用登录",
  separate: "单独登录",
  loginUnknownScope: "这个程序自行管理登录，可能和其他程序共用账号。",
  sharedWith: (names: string) => `与 ${names} 共用登录`,
  groupDefault: "使用程序原来的登录",
  accountHint: "使用新的设置文件夹，单独登录。不会复制原账号的变量。",
  sharedHint: "共用这个登录。换登录或退出时会一起变化，变量和模型仍然分开。",
  sharedOnly: "暂时无法确认这个程序支持单独登录。只能共用登录，变量和模型分开设置。",
  profile: "设置文件夹",
  noProfile: "由程序管理",
  impact: "查看受影响的任务",
  affected: "换登录或退出会影响这些任务",
  noTasks: "没有任务在使用这个登录。",
  busyTask: "进行中",
  accountWarning: "请先停止进行中的任务。换了账号或无法确认时，会在继续前询问你。",
  storage: {
    encrypted: "已用系统加密保存",
    memory: "系统加密不可用，变量只在本次运行有效。下次打开要重新填写。",
    migration_pending:
      "旧变量还没有安全转存。原文件仍保留，暂时不能修改。请检查系统加密和磁盘权限后重启。",
    missing: "这些变量需要重新填写",
  },
  private: "只显示名字。系统加密不可用时，变量仅在本次运行有效。",
  adapter: "连接程序的参数",
  cli: "AI 程序的参数",
  fixed: "检查版本",
  fixedHint: "仅运行 --version，不带下面的参数和变量。登录使用程序自己的固定命令。",
  argumentHelp: "每行一个参数。不认识的参数会先请你确认。密钥请填在环境变量里。",
  unsafe: "参数不受支持。请保留连接和手动确认选项，移除自动同意、跳过权限、切换账号或会话的参数。",
  checkVersions: "检查更新",
  notify: "有新版时提醒",
  interval: "多久检查一次",
  frequency: [
    { value: 5, label: "5 分钟" },
    { value: 30, label: "30 分钟" },
    { value: 60, label: "1 小时" },
  ] as const,
  notifyHint: "定期检查已启用的助手。",
  updateState: {
    current: "已是最新版",
    unknown: "查不到新版",
    failed: "检查失败",
    available: "有新版",
  },
  manualUpdate: "安装来源不确定，请用原来的方式更新。",
  inUse: "请等任务结束后再检查更新。",
  catalog: "ACP 官方目录",
  docs: (name: string) => `查看 ${name} 的说明`,
  search: "搜索 AI",
  official: "厂商说明",
  manual: "手动安装",
  manualHint: "按当前系统列出安装方式。只有能核对来源、版本和校验值的程序可以直接安装。",
  unsupported: "不支持当前系统",
  noAcp: "还没有核实官方 ACP 接入。",
  local: "添加本机程序",
  open: "查看",
  noneFound: "没有找到匹配的 AI",
  digest: "SHA-256 校验值",
  launch: "使用时运行",
  platform: "适用系统",
  pinned: "只安装这里列出的版本。下载后会先核对校验值。",
  editLocked: "目录里的程序按核对过的命令运行，不能更改位置或参数。",
  chooseAccount: "选择账号",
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
  invalidEnv:
    "每个变量要有不同的名字，只能用英文字母、数字和下划线，不能以数字开头。不能覆盖系统路径、账号目录和权限设置。",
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
    case "secret_argument":
      return "参数里可能有密钥。请删除它，改填到环境变量里。";
    case "unknown_argument":
      return "这个参数还没有确认，请重新填写并确认。";
    case "unsafe_argument":
      return copy.unsafe;
    case "tasks_busy":
      return "请先等正在使用 AI 的任务结束，再试一次。";
    case "login_mismatch":
    case "shared_login":
      return copy.sharedOnly;
    case "program_shared":
      return "还有其他账号使用这个程序。请关闭“同时删除程序”，或先更换其他账号的程序位置。";
    case "program_remove_failed":
    case "not_managed":
      return "程序已变更或仍在使用，无法安全删除。可以只移除账号。";
    case "plan_expired":
      return "确认内容已变化或过期，请重新检查。";
    case "vault_failed":
      return "系统没有安全保存变量。请检查系统加密和磁盘权限。";
    case "migration_pending":
      return copy.storage.migration_pending;
    case "invalid_model":
      return "请检查型号和名字，型号不能重复。";
    case "unverified_model":
      return "程序还没有确认这个型号。请检查登录和型号后再试。";
    case "manual_update":
      return copy.manualUpdate;
    case "cancelled":
      return "已取消";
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

export const networkText = {
  show: "显示",
  hide: "隐藏",
  section: "网络",
  title: "网络代理",
  modes: [
    { value: "system", label: "跟随系统" },
    { value: "direct", label: "不用" },
    { value: "manual", label: "自己填" },
  ] as const,
  address: "代理地址",
  example: "127.0.0.1:7890 或 socks5://主机:端口",
  test: "试一下",
  testing: "正在连接…",
  save: "保存",
  saving: "保存中…",
  failed: "没能保存代理。请检查地址或重试。",
  unavailable: "没能读取网络代理，请重试。",
  retry: "重试",
  invalid: "请填主机和端口，可使用 HTTP、HTTPS 或 SOCKS，地址末尾不要带路径。",
  testFailed: "无法测试，请检查代理地址后再试。",
  memory: "系统加密不可用，关闭软件后需要重新填写。",
  missing: "没能读取已保存的代理，请重新填写或切换到跟随系统。",
  inherited: "已有的代理环境变量优先。",
  ms: "毫秒",
  result: {
    ok: "能连上",
    auth: "代理拒绝了登录，请核对账号和密码。",
    timeout: "连接超时，请检查网络后重试。",
    certificate: "证书校验失败，请检查系统时间和代理证书。",
    blocked: "网站拒绝了测试请求，请在浏览器里确认。",
    offline: "连接失败，请检查代理是否开启、地址是否正确。",
  },
};

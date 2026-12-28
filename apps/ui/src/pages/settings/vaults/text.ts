import { errorCode } from "../../../composer/text.ts";

export const v = {
  sources: "密码来源",
  connect: "1Password Connect",
  address: "服务地址（HTTPS 或本机回环）",
  token: "Connect 访问令牌",
  dedicated: "定时任务和流程专用账号，每项用途首次都要我同意",
  enabled: " · 专用账号",
  memory: " · 令牌仅本次可用",
  invalidConnect: "请检查名字、访问令牌和服务地址，使用 HTTPS 或本机回环地址。",
  revoke: "撤销自动读取",
  remember: (title: string) =>
    `以后「${title}」同一项目、AI、用途和字段可自动读取，可在密码来源撤销`,
  provider: "1Password",
  type: "类型",
  name: "名字",
  account: "账号简称或登录域名",
  defaultAccount: "默认账号",
  optional: "留空使用默认账号",
  add: "添加密码管家",
  rename: "改名",
  remove: "移除",
  save: "保存",
  check: "检查",
  ok: "可用",
  unchecked: "尚未检查",
  choose: "选择密钥",
  pick: "从密码管家选",
  pin: "添加常用密钥",
  saved: "常用密钥",
  field: "字段",
  number: (id: string) => `编号 …${id.slice(-6)}`,
  fieldName: (field: string) =>
    new Map([
      ["credential", "凭据"],
      ["password", "密码"],
      ["private key", "私钥"],
      ["notesPlain", "安全笔记"],
    ]).get(field) ?? field,
  alias: "常用名",
  use: "选用",
  search: "搜索条目或保险库",
  change: "重新选择",
  noItems: "找不到条目，请换个名字或保险库。",
  noResults: "没有匹配的条目",
  empty: "还没有密码来源",
  nothing: "还没有常用密钥",
  more: "显示更多",
  manager: "来源",
  another: "选择其他密钥",
  loadError: "没能读取密码来源，请重试。",
  invalid: "请填名字，账号可用简称、登录域名或编号。",
  badField: "请填写字段名或编号。中文字段请使用编号。",
  badName: "请填写常用名。",
  removeTitle: (name: string) => `移除「${name}」？`,
  removeBody: (n: number) =>
    n
      ? `一并清除下面 ${n} 条常用密钥设置。1Password 里的条目会保留。`
      : "只移除本机设置，1Password 里的条目会保留。",
  searchSource:
    "Connect 自建 服务账号 无人值守 专用账号 定时任务 流程 撤销自动读取 地址 令牌 密码管家 密码管理器 密码保管工具 1Password op 命令行 保险箱 保险库 添加密码管家 连接 账号 类型 名字 改名 移除 状态 检查 解锁",
  searchSaved:
    "添加常用密钥 已保存的密钥 密钥引用 代号 检查可用性 删掉 移除 自动填写 私密填写 /secret 选用 从密码管家选",
  auto: "自动填写",
  clear: "清除选择",
  duplicate: "有同名密钥，请选一项",
  stale: "密码来源已移除，请重新选择。",
  replace: "已有手填内容，请先清空再选择。",
};
export function vaultError(error: unknown) {
  switch (errorCode(error)) {
    case "vault_missing":
      return "找不到 1Password 命令行，请安装后重试。";
    case "vault_timeout":
      return "等待解锁超时，请解锁 1Password 后重试。";
    case "vault_removed":
      return v.stale;
    case "vault_changed":
      return "常用密钥有变化，请重新核对再移除。";
    case "simulation_only":
      return "模拟模式不会连接密码管家。请在设置中切换到本机 AI 后重试。";
    case "vault_unavailable":
      return "没能读取密钥，请解锁 1Password，或检查 Connect 地址和令牌，核对字段后重试。";
    case "cancelled":
      return "已取消读取，可以重新选择。";
    case "secret_expired":
      return "这次请求已结束，请重新索要密钥。";
    case "secret_busy":
      return "正在读取密钥，请稍等。";
    default:
      return "操作没能完成，请重新检查密码来源后重试。";
  }
}

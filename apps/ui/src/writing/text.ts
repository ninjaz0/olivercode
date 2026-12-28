export const w = {
  group: "文案服务",
  add: "添加文案服务",
  edit: "编辑文案服务",
  refresh: "刷新模型",
  check: "检查模型",
  checked: "模型在服务列表中",
  noMatch: "列表里没有这个模型，请选一个或核对名称。",
  keywords:
    "写文案 短文案 文案服务 写作服务 文字生成 文本生成 模型 检查 刷新 启用 停用 添加 名字 名称 服务地址 接口 访问凭据 密钥 连接方式 协议 API Key OpenAI Claude Anthropic OpenRouter 兼容服务 本机程序 本地模型 Ollama",
  protocols: {
    openai: "OpenAI",
    claude: "Claude",
    openrouter: "OpenRouter",
    compatible: "兼容服务或本机程序",
  },
  name: "服务名称",
  protocol: "连接方式",
  address: "服务地址",
  key: "访问凭据",
  keep: "已保存，留空保持不变",
  optional: "无需凭据时留空",
  forget: "清除凭据",
  model: "模型名称",
  select: "从服务列表选择",
  enable: "启用服务",
  enabled: "已启用",
  disabled: "已停用",
  missing: "请重新填写凭据",
  memory: "凭据仅本次有效",
  editAddress: "如需更换地址，请另加一个服务。",
  privacy: "刷新会向上方地址发送凭据。选定用途后才会发送相应文字，可能收费。",
  demo: "这是演示页面，请勿填写真实密钥。",
  cancel: "取消",
  save: "保存",
  remove: "删除服务",
  removeConfirm: "确认删除",
  ready: "已保存。请在下方为需要的用途选择模型。",
  inactive: "服务不可用，请重新选择",
  instruction: "怎样起任务标题",
  ruleKeywords: "标题要求 起名 起标题 项目规则 文件夹 取标题 指令 提示词",
  global: "所有项目",
  rule: "起标题的要求",
  example: "例如，用动词开头，保留产品名",
  inherit: "留空沿用所有项目的要求",
  scope: "适用项目",
  configure: "设置",
  retitle: "让 AI 重新起标题",
  start: (count: number) => (count > 1 ? `正在为 ${count} 个任务起标题` : "正在起标题"),
  done: (count: number) => (count > 1 ? `已更新 ${count} 个标题` : "已更新标题"),
  partial: (count: number, total: number) =>
    `更新了 ${count} 个标题，${total - count} 个保留原名。`,
  chooseTitle: "请在设置的「任务」里为任务标题选择模型。",
  unchanged: "未得到新标题。请检查模型和今日上限，原名已保留。",
  same: "生成的标题与原名相同。",
  pending: "正在为这个任务起标题，请稍候。",
  stale: "任务已变动，已保留当前标题。",
  errors: {
    text_network: "连接失败。请检查地址和网络，未自动重试。",
    text_address:
      "请填写不含账号、查询参数和密钥的 HTTPS 地址。本机和自己局域网里的电脑可用 HTTP。",
    text_address_changed: "地址已更改，请另加一个服务并重新填写凭据。",
    text_private: "可能包含访问凭据，请移除后再试。",
    text_disabled: "服务已停用或模型已变动，请在设置里检查文案服务和用途。",
    text_model: "请核对服务地址、连接方式和模型名称。",
    text_models: "没有读到模型列表，可手动填入模型名称。",
    text_auth: "请检查访问凭据和模型的使用权限。",
    text_storage: "凭据不可用或未能保存，请检查系统加密存储并重新填写。",
    text_limit: "已达到今天的上限，可明天再试或在设置里调整。",
    text_quota: "服务限流或额度不足，请检查用量后再试。",
    text_timeout: "服务未及时响应，可能已计费。请先检查用量再决定是否重试。",
    text_changed: "服务已变更，请重新打开设置核对。",
    text_full: "服务已满，请先移除不用的服务。",
    text_project: "此项目尚未允许这个服务，请在 AI 设置里调整项目权限。",
    text_busy: "等待处理的文案较多，请稍后再试。",
    text_response: "没有收到可用文案，原内容已保留。请核对模型和要求。",
    simulation_only: "演示模式不连接文案服务。请先在 AI 设置里启用本机 AI。",
  } as Record<string, string>,
};
export function problem(error: unknown) {
  const code =
    error && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? error.code
      : error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "";
  return Object.entries(w.errors).find(([k]) => code.includes(k))?.[1] ?? w.unchanged;
}

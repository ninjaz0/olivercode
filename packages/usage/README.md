# 额度来源

在「用量 → 额度 → 添加额度来源」里选类型。外部服务填 HTTPS 查询地址，本机调试可用回环 HTTP。可选的访问凭据作为 Bearer 发送，不要写进地址。每次启动、每五分钟或手动刷新时读取。失败保留上次读数并提示，关闭或移除就清空。外部余额只作参考，不自动切换账号或继续任务。

通用接口接受 GET 返回的 JSON，支持单条或如下多账号格式。时间为毫秒时间戳或 ISO 8601。窗口可填剩余量和单位，或用 remainingPercent、usedPercent 表示百分比。

```json
{
  "version": 1,
  "accounts": [
    {
      "provider": "studio",
      "accountId": "user-1",
      "updatedAt": "2026-07-15T12:00:00Z",
      "windows": [
        { "label": "一周", "usedPercent": 30 },
        { "label": "点数", "remaining": 800, "unit": "点" }
      ]
    }
  ]
}
```

同一供应商和账号请在各机器上给出一致的标识和窗口名。只保留同一窗口、同一单位的最新值，缺少标识就单列。账号标识仅作哈希匹配。不同电脑的读数须由配置的接口提供。

也可填服务根地址，由软件补上对应路径。New API 查询 /api/user/self，另填数字用户编号，余额单位为点。OpenRouter 查询 /api/v1/key，读取 data.limit_remaining。CLIProxyAPI 查询 /v0/management/auth-files，读取 files 内含的 rate_limit、five_hour、seven_day、limits 或 quota.pools。仅返回登录状态的版本请改用能提供额度的接口。官方登录沿用已有的 AI 额度信息，点刷新才主动向 AI 请求。

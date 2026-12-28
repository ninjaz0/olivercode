# OliverCode 命令行和后台服务

在安装版的设置中搜索「终端命令」，点「安装」。打开一个新终端，输入 `olivercode help`。如果先前装的是只支持文件夹的旧入口，先在同一处移除，再安装一次。软件会保留自行修改过的同名文件。

## 交给 AI 做一件事

先在桌面打开并信任项目，在它所在的目录里运行以下命令。

```sh
olivercode run "跑一遍测试，把失败的修了" --wait
olivercode list
olivercode show 任务号 --json
olivercode wait 任务号
```

只传一个现有文件夹会在桌面打开它。运行任务时可用 `--project` 指定项目，用 `--agent`、`--model` 选 AI 和型号，用 `--copy` 另开一份。把消息换成 `-` 可以从标准输入读。进度和编号写入标准错误，等待成功后标准输出只含结果。加 `--json` 时标准输出是一个 JSON 值。

| 退出码 | 如何处理                                                                  |
| ------ | ------------------------------------------------------------------------- |
| 0      | 操作成功。未加 `--wait` 时，创建成功只表示已接收任务。                    |
| 1      | 操作失败、任务中断或已停止。先查 `list` 或 `doctor`，避免重发同一条请求。 |
| 2      | 要你决定、登录或回答。桌面允许后用 `wait` 接着等。                        |

`send 任务号 "下一句话"` 会开启下一轮。`answer 任务号 问题号 '{"name":"小林"}'` 才是对提问卡的回答，字段以当前问题为准。两个命令都能加 `--wait`。审批和信任文件夹要回到桌面。可用 `stop`、`settle`、`reopen` 停止、收好或重新打开任务。新任务用你在桌面给这个项目选的权限，`--permission ask` 可以改严，不能放宽。`permission 任务号 ask` 可以收紧现有任务权限。

## 常用命令

下面各项都以 `olivercode` 开头。

| 目的             | 命令                                                                                                                                                                                          |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 检查连接         | `status`、`version`。引擎未开时，显式运行 `start` 打开桌面，或运行 `serve` 在当前终端启动无窗口引擎。                                                                                         |
| 找项目           | `project list`、`project show 文件夹`、`project pin 文件夹`、`project unpin 文件夹`、`project untrust 文件夹`                                                                                 |
| 管理定时任务     | `schedule list`、`schedule save 文件`、`schedule runs 编号`、`schedule run 编号`、`schedule enable 编号`、`schedule disable 编号`、`schedule remove 编号`                                     |
| 运行已保存的流程 | `flow list`、`flow run 流程号 [输入文件] --wait`、`flow runs 流程号`、`flow pending`、`flow show 运行号`、`flow wait 运行号`、`flow stop 运行号`。需要人工处理时回到桌面。                    |
| 查看用量         | `usage --date 2026-12-01`、`cost --from 2026-12-01 --to 2026-12-07`、`quota`。按本地自然日计算，含首尾两天，缺价单列。                                                                        |
| 配对与撤销       | 先在桌面开启设备连接。`pair` 经交互确认才在终端显示一次性链接。请在桌面核对数字、决定权限。`remote status`、`remote check`、`remote revoke 设备号` 可查状态、检查和撤销。                     |
| 更换主题         | `theme`、`theme system`、`theme light`、`theme dark`                                                                                                                                          |
| 检查与备份       | `db check` 预览数据库检查结果，`db repair` 返回预览和桌面确认提示。`backup create` 为当前引擎数据库生成经校验的 SQLite 快照，`backup list` 列出备份。项目文件、附件和设置需另行备份。         |
| 排查问题         | `doctor`、`logs`、`feedback` 在软件打不开时也能用。`trace` 查看运行记录、失败、慢操作和资源采样，`processes` 查看任务占用。停止程序请在「本机诊断」里选择。反馈只在本机生成，发送前请先核对。 |

定时任务文件使用项目的 [ScheduleDraft](../../packages/contracts/src/schedules.ts) 格式。文件和流程输入均为 JSON，也可传 `-`。以下例子每隔一小时在已信任的示例项目里运行一次。按实际情况修改项目路径和 AI 编号。

```json
{
  "work": { "kind": "text", "text": "总结本小时的测试结果" },
  "projectDir": "/Users/lin/Projects/demo",
  "agentId": "codex",
  "permission": "ask",
  "cadence": { "kind": "every", "minutes": 60 }
}
```

## 登录后在后台待命

在设置中搜索「后台服务」，预览并确认「登录时启动」。也可以使用 `service install`。在下次登录后生效。用 `service status` 查看，`service repair` 按当前应用位置重写登记，`service restart` 重启。桌面独占引擎时从设置重启服务，或先退出桌面再从终端重启。切换真实 AI 前先停止后台并在桌面确认。

- 桌面和后台共用一个引擎。已连到后台时，退出桌面不会停掉定时任务。服务与桌面的版本、AI 模式需一致。
- `service stop` 只停止后台。Windows 会暂停计划任务，使用 `service restart` 恢复。macOS 与 Linux 下次登录仍会启动。
- `service remove` 删除登录项并保留配置。`service uninstall` 或 `uninstall` 另外移除服务专用环境文件。两者都保留任务、设置、备份、桌面应用和终端入口。
- 服务更改先显示计划，非交互调用返回 2。请在空闲时操作，重启或停止可能中断任务。
- Windows 使用当前用户的计划任务，macOS 使用当前用户的 LaunchAgent，Linux 使用 systemd 用户单元。仅在登录会话中使用。资料目录下的 `service.env` 每行一项 `名称=值`，只接受 `PATH`、`LANG`、`LC_ALL`、`NO_PROXY`，不执行脚本。修改后重启服务。

## 部署组织规则

```json
{
  "schema": 1,
  "revision": 7,
  "agents": ["codex", "claude"],
  "permissionCeiling": "ask",
  "disabled": ["network"],
  "support": "信息中心 · 分机 305"
}
```

用 `olivercode policy validate policy.json` 校验。管理员选择一个来源部署，重启后台和桌面，再用 `olivercode policy show` 或在设置中搜索「组织规则」查看。文件和上级目录应只允许管理员写入。不要把密钥写进组织规则。

| 平台    | 文件位置                                              | 其他来源                                                    |
| ------- | ----------------------------------------------------- | ----------------------------------------------------------- |
| Windows | `%ProgramFiles%\OliverCode\policy.json`               | `HKLM\SOFTWARE\Policies\OliverCode` 的字符串值 `PolicyJson` |
| macOS   | `/Library/Application Support/OliverCode/policy.json` | 系统级托管偏好 `com.olivercode.desktop` 的 `PolicyJson`     |
| Linux   | `/etc/olivercode/policy.json`                         | 使用管理员文件                                              |

`olivercode policy template mdm policy.json` 输出 macOS 描述文件模板。Windows 可把 `mdm` 换为 `admx`、`adml` 或 `reg`。命令只输出文本，请由管理员检查并按目标系统要求保存、签署和部署。

- `defaults` 和 `locked` 可指定主题、文字大小和动画。前者可改，后者锁定。权限上限与用户原有选择取更严格的结果。
- `agents` 指定可用实例编号。`lockedAgents` 锁住列出的 AI 实例配置。也可只锁部分字段，例如 `"lockedAgentFields": {"claude": ["path", "args"]}` 只锁定 Claude Code 的程序位置和启动参数。受管实例不能整体重置或删除。`clients` 只允许列出的客户端，可选 `desktop`、`cli`、`remote`。
- `disabled` 中的 `network` 关闭设备接入和工作流接收请求。`remote`、`tunnel`、`mcp`、`layoutScripts` 可分别关闭设备互联、Tailscale、MCP 网关或自定义样式。这些规则的范围是 OliverCode 自身的功能。用户自行执行的命令和第三方 AI 的出站连接仍由系统和相应程序管理。
- `expiresAt` 使用 Unix 毫秒时间。规则无效、过期或来源冲突时请联系管理员。签名远程分发尚未启用。

## 让别的 AI 用

在「设置 → 外接工具和技能 → 让别的 AI 用」为每个应用生成一份配置，粘到对应应用的 MCP 设置。配置带有专用凭据，只能交给你信任的本机客户端。它使用应用内固定位置的 cli.mjs 和 Electron 的 Node 模式，不依赖 PATH。也可以让已安装的 `olivercode mcp` 读取同一环境变量 OLIVERCODE_MCP_KEY。保持桌面或后台服务运行。首次连接回桌面核对名称、项目、只读或操作权限，以及 1 到 30 天的期限。名称由客户端自报，谁拿到配置谁就可能使用它。每份配置只绑定一个项目，设置中可看最近 50 条使用记录、撤销或重新配置。

只读提供 list_tasks、read_task、wait_task、get_result。能操作时再加 start_task、send_message、stop_task。时间是 Unix 毫秒，按消息 id 去重。发起操作前保存唯一 requestId，断开后用 get_result 取回原轮次。pending 时带 turnId 再等，needsUser 时请用户回桌面处理。等待时可带 MCP progressToken 接收进度。停止或撤销授权不抹去已完成的副作用。OAuth 和 HTTPS 通知目前只有接口和本机假服务测试，等有公网地址和授权服务再开放。

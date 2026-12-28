# 更多 AI、登录、模型和本机变量

核对日期为 **2026-12-28**，适用于下列十二节。依据是厂商公开文档、发行说明和 [ACP 官方目录](https://github.com/agentclientprotocol/registry)。本轮只查文字和发布元数据，没安装或启动真实程序、转接器，没使用登录文件、真实账号或系统钥匙串。Windows 一栏说的是厂商公布的平台支持，尚未在 Windows 运行。

“最低版本未查到”表示找到了用法，但所查资料未给出首次支持此用法的版本。目录里的当前版本、Node.js 要求和 ACP 协议版本不能用作 CLI 最低版本。目录会收录第三方转接器，收录本身不能证明厂商维护。

## GitHub Copilot

[官方 ACP 说明](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server)将它列为公开预览。用 `copilot --acp --stdio --no-auto-update`，最后一个参数按[命令参考](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference)关闭本次自更新。最低版本未查到。[Windows 可用 PowerShell 安装](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli)。

在终端运行 `copilot login`，可用浏览器或设备码。指定的凭据变量可能盖过已保存的登录，见[认证优先级](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli)。不继承整个桌面终端环境。没有把命令行的自动允许选项开放给设置页。

## Grok Build

[官方无界面运行说明](https://docs.grok.com/build/cli/headless-scripting)列出 stdio ACP，使用 `grok --no-auto-update agent stdio`。最低版本未查到。[终端说明](https://docs.grok.com/build/overview)提供 Windows PowerShell 和 WSL 的使用路径。登录用 `grok login`，也可用设备授权或在本实例提供 `XAI_API_KEY`。不复用 Cursor 的凭据。

## Cursor

[目录快照](https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json)仍有 Cursor 2026.12.23，入口为 `cursor-agent acp`，含 Windows x64 和 ARM64 的批处理启动器。旧的 [ACP 页面](https://cursor.com/docs/cli/acp)和[登录说明](https://cursor.com/docs/cli/reference/authentication)在核对时已转到 Grok。保留旧程序的独立入口和 `cursor-agent login`，未能从现行独立文档确认该登录子命令、最低版本或后续维护状态。

[Grok 的凭据说明](https://docs.grok.com/build/agents-window/security/api-keys)仍区分旧 Cursor CLI 的个人密钥。没有把这两个名字合为一家，不把版本日期解释成最低版本，也不自动迁移登录。

## OpenCode

[官方 ACP 文档](https://opencode.ai/docs/cli/acp/)给出 `opencode acp`，使用 ACP v1。最低 CLI 版本未查到。[安装页](https://opencode.ai/docs/)列出 Windows 方式。先用 `opencode auth login` 选择服务商，支持终端登录的客户端还可走 `opencode acp --login`。本实现走前者。仅启动这个本机进程，不连接用户另开的服务器。

## Kiro

[官方用法](https://kiro.dev/docs/cli/acp/)为 `kiro-cli acp`，终端登录用 `kiro-cli login`。[1.25.0 发行说明](https://kiro.dev/changelog/cli/1-25/)首次列出 ACP，[2.0 发行说明](https://kiro.dev/changelog/cli/2-0/)增加 Windows 11 支持。Windows 需同时满足两项。不同代的 CLI 对默认模型、代理和认证方式有区别。本轮没有把某代专有开关当作通用参数。快照所列的 Windows 分发不完整，本机已装和目录一键安装分别判断。

## Pi

核对[维护者讨论](https://github.com/earendil-works/pi/discussions/4444)、[官方仓库](https://github.com/earendil-works/pi)及 [RPC 文档](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)，能确认 `pi --mode rpc`、交互命令 `/login`、Windows 支持及 Node.js 22.19 起。尚未核实由 Pi 自带或官方维护的 ACP 入口，因而无可报告的 ACP 最低版本。[目录中的 pi-acp](https://github.com/svkozak/pi-acp)由社区维护。页面可查资料，没有冒用官方名义启用。

第二步如接专有 RPC，预计工作量大，单人约 2 至 3 周，另计跨平台实测。需要实现进程和请求生命周期、取消、流式消息、树形会话恢复、扩展提问、模型选择、登录和错误映射。还要逐项证明执行前审批、拒绝后不执行、只读范围、计划阶段和用量口径。缺少可靠拦截能力时不能开放相关模式。当前没有实现 Pi 专用协议。

## Muse Code

[1.5 文档](https://meta-models.github.io/muse-code-sdk/1.5/guides/editors-acp/)与[开发版说明](https://meta-models.github.io/muse-code-sdk/next/guides/editors-acp/)均描述 `muse acp`。终端用 `muse login`。[产品文档](https://dev.meta.ai/docs/muse-code)列出 Windows。最低版本未查到。

不同构建对实验功能的默认值有区别，未开放时命令可能以 5 退出。目录的 1.5.5 条目带实验环境开关。本实现不代用户打开它，也不将进程退出码 5 当成登录失败。不能确认此构建开放该功能时，仅保留本机入口。

## fx

[Vercel Labs 的 ACP 说明](https://fx.sh/docs/using-fx/acp)给出 `fx acp`。这里用 `fx acp --ask`，新开、载入、恢复均要求询问，避免沿用保存的自动模式。登录用 [`fx login`](https://fx.sh/docs/using-fx/cli)。最低版本未查到。[安装说明](https://fx.sh/docs/getting-started/installation)未能确认 Windows 原生 CLI 支持。相关库有 Windows 后备实现不足以证明整套命令可用。

## Qwen Code

按[参数和权限说明](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/settings/)使用 `qwen --acp --approval-mode default`。最低版本未查到。[快速开始](https://qwenlm.github.io/qwen-code-docs/en/users/quickstart/)列出 Windows。启动 `qwen` 后按[登录说明](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/auth.md)使用 `/auth`，可选云端授权或 API 密钥。默认审批仍受厂商本地规则影响，不承诺每个操作都上报客户端。

## Kimi Code

新 CLI 的[命令参考](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp.html)给出 `kimi acp`。[版本记录](https://moonshotai.github.io/kimi-code/en/release-notes/changelog.html)从 2026-06-03 的 0.9.0 起列入 ACP。用 `kimi login` 或交互式 `/login`。[快速开始](https://moonshotai.github.io/kimi-code/en/guides/getting-started.html)含 Windows PowerShell、Git Bash 和 npm 的要求。新 CLI 与目录中标为 Legacy 的 Kimi CLI 分列，不沿用旧程序的最低版本。

## WorkBuddy

使用腾讯 [CodeBuddy Code 官方 ACP](https://www.codebuddy.cn/docs/cli/acp)，命令为 `codebuddy --acp`。命令行工具按项目启动。最低版本未查到。[安装页](https://www.codebuddy.cn/docs/cli/installation)列出 Windows，按[快速开始](https://www.codebuddy.cn/docs/cli/quickstart)在 `codebuddy` 里用 `/login`。预览会明确指出安装的是 CodeBuddy 命令行，未安装 WorkBuddy 桌面应用，也没有实现多工作区服务器和 ACP v2。

## Trae

[官方 ACP 页面](https://docs.trae.cn/cli_agent-client-protocol)给出 `traecli acp serve`，可用 `traecli login` 登录，见[快速开始](https://docs.trae.cn/cli_get-started-with-trae-cli)及[问题排查](https://docs.trae.cn/cli_troubleshooting)。支持 Windows。最低版本未查到。不带自动同意选项，未将厂商内部计划功能映射为可保证不写文件的模式。

## 目录、安装与更新

[ACP v1 目录](https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json)于 2026-12-28 取得，共 46 项。原始 JSON 的 SHA-256 为 `17ce270d22e0e7c1d5ca84b2f89039f20e2b392d77149c6d9db36cc855c99979`。仓库只收录筛过的元数据，见 [registry.ts](../packages/setup/src/registry.ts)。浏览、搜索、预览均使用随应用发布的快照。更新快照需重新核对发行者、平台、版本、启动参数、来源和文件摘要，变更随代码评审。

- 一键安装仅开放有固定 HTTPS 来源、版本、平台、启动参数和 SHA-256 的单文件。此快照支持 GitLab Duo 的 macOS、Linux、Windows，Google Antigravity 的 Windows，siGit Code 的 Windows 和 Linux，均按 x64、ARM64 分开匹配。预览展示来源、下载动作、摘要及运行命令。缺摘要、压缩包、需要特殊环境、npx、uvx 等只给手动说明或官网。目录收录不构成对程序行为的保证。
- 桌面端需在五分钟内确认同一份预览，安装编号只用一次。固定来源只允许 GitHub 的发布地址跳转一次到其发布文件域。下载不携带浏览器凭据，限制 256 MiB。校验后写临时文件、同步、改名。登记和启动前均校验实际文件位置和内容，拒绝链接替换。第三方程序按自定义 AI 处理。
- 检查更新只读已知本机信息和发行元数据。Codex、Claude Code、CodeBuddy、Copilot、Grok、OpenCode、Qwen 和 Kimi 读 [固定的 npm 发布源](../packages/setup/src/updates.ts)，同一地址一次只查一遍。其它程序只参考随应用提供的目录版本，无法比对就显示未知。此动作不运行版本命令、包管理器、项目脚本或会话。用户主动检查本机安装状态、测试连接和试选模型是另外的动作。
- 使用厂商安装脚本的已有程序，只有 OliverCode 留有安装记录、实际路径、版本、文件信息和摘要相符、确认有新版且任务空闲时才能更新。手选路径、来源不明或没有对应安装程序的只给提示。检查选项默认关闭，打开后也只提示。更新沿用厂商自己的安装脚本，脚本可能随厂商发布变化，与目录的固定二进制分开处理。
- 执行前及脚本下载后重查来源、预览版本和任务。运行、排队、等待审批、等待回答均算忙。执行后复查目标版本，取消或失败不会自动重试。合并时还应验证定时任务和后台入口同时启动的情况。

## 账号、参数和模型

每个实例有独立的 `agentId`。程序类型由 `driverId` 指明。新建账号不复制旧变量、模型或额度。Codex 和 Claude Code 可在应用数据目录下分配独立的 `CODEX_HOME` 或 `CLAUDE_CONFIG_DIR`。同组实例可有各自的变量，但明确共用登录。尚未核实可靠独立目录的厂商只能明确共用已有登录。未知自定义程序要保守列出可能受影响的任务。不同目录能否完全隔离厂商另存于系统钥匙串的登录，仍需各平台真机验证。

换登录或注销前展示关联任务，在引擎侧复核受影响范围，忙时拒绝。开始变更即换会话标记，即使中途取消也不冒险继续旧会话。会话标识绑定实例和该次登录。首轮升级保留旧标识的兼容路径。更改路径、变量、参数同样使旧会话和试选结果失效。删除实例不会替用户删除厂商的配置目录。找不到指定实例、缺变量或没有额度时不能自动换号。

[各家配置](../packages/agents/src/vendors/)明确列出命令、登录和保守的模式映射。本轮使用共同的 ACP v1 通道，只开放普通执行。标准错误中 `-32000` 表示需登录，`-32800` 表示取消，`-32002` 用于识别找不到会话等情况。未知错误不透传程序诊断。计划和只读继续仅按原有固定转接器的协议回执开放。不能从厂商命令行自带的功能名推断客户端能拦截操作。

参数逐项传入。桌面内置程序保留固定命令前缀，仅接受有限的通信、显示开关。禁止跳过审批、自动允许、指定既有会话、改配置目录、注入命令或将凭据当成选项。Windows 批处理另作引用校验。旧的危险参数保留在原文件并停用，设置页不给出原值。自定义进程可以自行访问当前系统用户的文件，必须信任程序本身，启动参数限制不提供操作系统沙箱。

模型来源、时间与适用的项目目录来自本机返回的 ACP `configOptions`。上次的列表标作待刷新。改名、隐藏和排序只改显示，实际发送厂商型号。手填先登记，确认后在临时目录开空会话试选，要求厂商选中的型号与请求一致，不发送提示词。试选凭据只保留在本次运行的这个实例和登录中。旧版只提供其它模型字段的程序可能没有列表。额外的标题生成服务、独立的外部额度来源、专用 SDK 与服务端协议留待后续。

## 供其它引擎功能使用的保险箱

[主进程实现](../apps/desktop/src/vault.ts)通过引擎专用消息调用 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)。[引擎接口](../packages/setup/src/secrets.ts)是异步函数，名字由调用方生成，形如 `ai/<实例>/<变量名>/<新 UUID>`。其它功能另用命名空间。不在 preload 暴露取值入口，也不把回复放进事件流。

1. 用 `{action: "put", name, value}` 写入。每次修改用新名字。密文同时绑定名字，按名字的 SHA-256 命名文件。只有原子写入完成才回 `encrypted`。
2. `{action: "get", name}` 仅供引擎读取。调用方写后读回核对存储类型与内容，再原子替换自己的引用文件。缺值或读取异常时停止使用这个实例，不能继承同名环境变量。
3. 提交引用后用 `{action: "delete", name}` 退掉旧名字。清理失败可能留下孤立密文。不能先删旧值再写新引用。
4. 系统加密不可用、Linux 只有 `basic_text` 或未知后端、加密失败时，新增值只放内存，界面提示仅本次有效。重启后要求重新输入。旧版明文只有在全部写入系统加密存储并读回核对后，才用不含明文的新配置原子替换。失败保留原文件并提示迁移未完成，限制写入，重启再试。
5. 界面只回读变量名和存储状态。主进程确认框只列变量名。版本探测丢弃诊断输出，ACP 结果过滤已知值、常见令牌和登录链接的临时参数。厂商自己的交互终端仍需要显示登录提示。过滤不能防止恶意程序主动编码、外传凭据或读写其它账号的本机文件。

假保险箱、假 ACP 子进程、临时配置目录和假下载覆盖迁移失败、重启、替换文件、冒报能力、跨账号恢复、同名变量、试选、确认过期、忙碌和取消。没有做系统断电、真实下载安装、厂商登录、远端额度、签名安装包或 Windows 原生验证。

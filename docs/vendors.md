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

核对[维护者讨论](https://github.com/earendil-works/pi/discussions/4444)、[官方仓库](https://github.com/earendil-works/pi)及 [RPC 文档](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)，能确认 `pi --mode rpc`、交互命令 `/login`、Windows 支持及 Node.js 22.19 起。尚未核实由 Pi 自带或官方维护的 ACP 入口，因而无可报告的 ACP 最低版本。[目录中的 pi-acp](https://github.com/svkozak/pi-acp)由社区维护。
2026-12-28 再核对 [CLI 参数](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md)、[RPC 命令](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-commands.md)和[确认回执](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-extension-ui.md)。现在可从「添加 AI」选择本机 Pi。要求版本支持文档所列开关、会话文件、模型列表及 `agent_settled`，未找到同时具备这些能力的最早版本。应用不会安装 Pi。

[专用实现](../packages/agents/src/vendors/pi-rpc.ts)以私有目录为工作目录，按实例和项目分开，运行 `pi --mode rpc --no-tools --no-extensions --no-mcp --no-skills --no-prompt-templates --no-context-files --no-themes --offline --no-approve --session-dir <本机专属目录>`，另可确认 `--thinking <级别>`。只发文字，处理文本增量、最终稳定事件、停止、逐次确认、拒绝及同目录恢复。模型使用服务商和型号共同标识，并核对设置回执。额外账号用 `PI_CODING_AGENT_DIR`。登录用隔离的交互窗口输入 `/login`。欢迎页只导入默认 Pi 历史里的普通问答，导入记录不能直接恢复成活动会话。

确认消息是协议交互，无法证明它会在每个工具执行前出现。因此关闭工具、扩展、MCP、项目配置及斜杠命令，不宣称可执行、只读、计划、自动审核、分叉或额度能力。只用临时假程序核对，未验证真实版本、登录及 Windows 桌面。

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

另外保留 [GitLab Duo 10.10.0](https://github.com/agentclientprotocol/registry/blob/58f124bba67d49aecda45e065e3bb26906a57aaa/gitlab-duo/agent.json)、[siGit Code 1.7.12](https://github.com/agentclientprotocol/registry/blob/0045f544d71743b1e73014ff450f3bcc88bb5093/sigit/agent.json)、[Google Antigravity 1.5.32](https://github.com/agentclientprotocol/registry/blob/e4ac9cc3820abd999768de9a814d40b8ea8c9aae/antigravity-acp/agent.json) 的单文件记录。三个版本分别覆盖 6、4、2 个平台。安装预览把版本、来源、平台、摘要、启动参数和现有安装绑定到一次确认。文件按摘要分目录，切换版本保留账号和原有文件，新文件校验失败时原程序仍可用。目录更新由用户选择，自动更新开关只适用于厂商安装脚本。

- 一键安装仅开放有固定 HTTPS 来源、版本、平台、启动参数和 SHA-256 的单文件。此快照支持 GitLab Duo 的 macOS、Linux、Windows，Google Antigravity 的 Windows，siGit Code 的 Windows 和 Linux，均按 x64、ARM64 分开匹配。预览展示来源、下载动作、摘要及运行命令。缺摘要、压缩包、需要特殊环境、npx、uvx 等只给手动说明或官网。目录收录不构成对程序行为的保证。
- 桌面端需在五分钟内确认同一份预览，安装编号只用一次。固定来源只允许 GitHub 的发布地址跳转一次到其发布文件域。下载不携带浏览器凭据，限制 256 MiB。校验后写临时文件、同步、改名。登记和启动前均校验实际文件位置和内容，拒绝链接替换。第三方程序按自定义 AI 处理。
- 检查更新只读已知本机信息和发行元数据。Codex、Claude Code、CodeBuddy、Copilot、Grok、OpenCode、Qwen 和 Kimi 读 [固定的 npm 发布源](../packages/setup/src/updates.ts)，同一地址一次只查一遍。其它程序只参考随应用提供的目录版本，无法比对就显示未知。此动作不运行版本命令、包管理器、项目脚本或会话。用户主动检查本机安装状态、测试连接和试选模型是另外的动作。
- 使用厂商安装脚本的已有程序，只有 OliverCode 留有安装记录、实际路径、版本、文件信息和摘要相符、确认有新版且任务空闲时才能更新。手选路径、来源不明或没有对应安装程序的只给提示。检查提醒和自动更新默认都关闭。开启后者须单独同意，登录、任务执行或等待审批期间暂停。更新沿用厂商自己的安装脚本，脚本可能随厂商发布变化，与目录的固定二进制分开处理。
- 执行前及脚本下载后重查来源、预览版本和任务。运行、排队、等待审批、等待回答均算忙。安装开始后，前台、定时和后台任务共用引擎入队检查。执行后复查目标版本，取消或失败不会自动重试。
- 「检查程序状态」与「检查更新」分开。前者默认关闭定时检查，前台与窗口隐藏时可分别设置 5、15、30 或 60 分钟。启用会在专用目录检查本机程序版本，启动已启用程序的 `--version`。第三方程序仍需用户信任。

## 账号、参数和模型

每个实例有独立的 `agentId`。程序类型由 `driverId` 指明。新建账号不复制旧变量、模型或额度。Codex、Claude Code 和 Pi 可在应用数据目录下分配独立的 `CODEX_HOME`、`CLAUDE_CONFIG_DIR` 和 `PI_CODING_AGENT_DIR`。同组实例可有各自的变量，但明确共用登录。尚未核实可靠独立目录的厂商只能明确共用已有登录。未知自定义程序要保守列出可能受影响的任务。不同目录能否完全隔离厂商另存于系统钥匙串的登录，仍需各平台真机验证。

换登录或注销前展示关联任务，在引擎侧复核受影响范围，忙时拒绝。开始变更时先保存同组各实例的新标记，再发出状态变化，清除旧模型试选、额度和连接。取消或退出软件时保留已保存的标记。删除实例不会替用户删除厂商的配置目录。找不到指定实例、缺变量或没有额度时不能自动换号。

[会话检查](../packages/agents/src/vendors/session.ts)先核对实例。按 [ACP 账号说明](https://agentclientprotocol.com/protocol/v1/draft/authentication#accounts)，显示名、邮箱和组织名都不能当作稳定身份。只接受内置程序在已登录状态下提供的厂商命名空间 `_meta[driverId].accountId` 或 `userId`，连同程序种类、可选的 `organizationId` 一起取摘要。这个扩展没有普遍保证，尚未验证哪家真实程序会返回它。自定义程序的自报身份不参与判定。

- 同一实例能核对为同一账号时，重登后点「继续」可用原会话。旧版无标记的记录在首次变更登录前仍可用。
- 换了账号、登录变化后分不清账号、主动退出过或改变路径、变量、参数时，先询问是否继续原对话或重新开始并带上交接。在用户选择前不发送历史。确认只适用于当次登录和原会话，旁边问和定时续发也要检查。
- 厂商拒绝恢复时报告 `session_lost`，展示「原来的对话接不上了」，可重新开始并带上交接。新请求本身的登录过期仍按 `login_required` 处理。

[各家配置](../packages/agents/src/vendors/)明确列出命令、登录和保守的模式映射。除 Pi 外，本轮新增的程序使用共同的 ACP v1 通道，只开放普通执行。标准错误中 `-32000` 表示需登录，`-32800` 表示取消，`-32002` 用于识别找不到会话等情况。未知错误不透传程序诊断。计划和只读继续仅按原有固定转接器的协议回执开放。不能从厂商命令行自带的功能名推断客户端能拦截操作。

参数逐项传入。桌面内置程序保留固定命令前缀。禁止跳过审批、自动允许、指定既有会话、改配置目录、注入命令或将凭据当成选项。疑似密钥引导到变量栏。未知选项与参数值在系统确认框中逐条列出，提示可能让 AI 不再询问。用户同意后，按程序种类、配置的路径和完整参数保存确认摘要，改变后要重新确认。Pi 另有固定的无工具限制。Windows 批处理另作引用校验。旧的危险参数保留在原文件并停用，设置页不给出原值。自定义进程可以自行访问当前系统用户的文件，必须信任程序本身，启动参数限制不提供操作系统沙箱。

模型来源、时间与适用的项目目录来自本机返回的 ACP `configOptions` 或 Pi 的模型查询。上次的列表标作待刷新。改名、收藏、隐藏和排序只改显示，实际发送厂商型号。手填先登记，确认后在临时目录开空会话试选，要求厂商选中的型号与请求一致，不发送提示词。试选凭据只保留在本次运行的这个实例和登录中。新对话的默认型号从当前列表消失时，只用用户明确选择且在同一实例可用的备用型号。发生额度或服务错误时不自动重试。旧版只提供其它模型字段的程序可能没有列表。

## 供其它引擎功能使用的保险箱

[主进程实现](../apps/desktop/src/vault.ts)通过引擎专用消息调用 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)。[引擎接口](../packages/setup/src/secrets.ts)是异步函数，名字由调用方生成，形如 `ai/<实例>/<变量名>/<新 UUID>`。其它功能另用命名空间。不在 preload 暴露取值入口，也不把回复放进事件流。

1. 用 `{action: "put", name, value}` 写入。每次修改用新名字。密文同时绑定名字，按名字的 SHA-256 命名文件。只有原子写入完成才回 `encrypted`。
2. `{action: "get", name}` 仅供引擎读取。调用方写后读回核对存储类型与内容，再原子替换自己的引用文件。缺值或读取异常时停止使用这个实例，不能继承同名环境变量。
3. 提交引用后用 `{action: "delete", name}` 退掉旧名字。清理失败可能留下孤立密文。不能先删旧值再写新引用。
4. 系统加密不可用、Linux 只有 `basic_text` 或未知后端、加密失败时，新增值只放内存，界面提示仅本次有效。重启后要求重新输入。旧版明文只有在全部写入系统加密存储并读回核对后，才用不含明文的新配置原子替换。失败保留原文件并提示迁移未完成，限制写入，重启再试。
5. 界面只回读变量名和存储状态。主进程确认框只列变量名。版本探测丢弃诊断输出，ACP 结果过滤已知值、常见令牌和登录链接的临时参数。厂商自己的交互终端仍需要显示登录提示。过滤不能防止恶意程序主动编码、外传凭据或读写其它账号的本机文件。

假保险箱、假 ACP 子进程、临时配置目录和假下载覆盖迁移失败、重启、替换文件、冒报能力、跨账号恢复、同名变量、试选、确认过期、忙碌和取消。没有做系统断电、真实下载安装、厂商登录、远端额度、签名安装包或 Windows 原生验证。

## 第二轮另外六项

- **1017、1018**　[历史导入](../packages/setup/src/history.ts)排除用户主目录本身、卷根、系统与依赖目录等。单文件最多 16 MiB，单行最多 512 KiB。每段最多保留首问和近期问答共 100 条、总计 64,000 个 UTF-16 代码单元，每条最多 8,192。超限时首问留开头，近期内容留结尾。
- **1491、1113**　项目默认权限沿用 [effectiveSettings](../packages/contracts/src/project-settings.ts) 的总设置、项目、任务三层取值。桌面启动时可由组织设置 `OLIVERCODE_PERMISSION_CEILING`，取值为 `ask`、`edit`、`auto`、`all`。未设置时无额外限制，非法值按 `ask` 处理。引擎创建、重新设权限和重开旧任务时只能收紧。`edit` 和 `auto` 互不包含，交集按 `ask`。界面标明组织上限。它限制自动授权，仍允许用户逐次决定。部署方须管控启动环境，本机环境变量本身不能防止用户更改启动方式。
- **1122、1586**　[交接与断开](../packages/engine/src/context.ts)可选 0 至 32,000 个历史字符，默认 12,000，当前请求单独保留。断开会释放连接并清掉旧会话位置，保留本地对话和分隔线。下次发送按所选长度交接，零表示不带历史。

## 第二轮各家 AI 逐项核对

按 2026-12-28 的 E1 清单筛选「各家 AI、第二批、未做、线 13」，共 116 项。下表反映代码和假程序验证范围。「已接入」表示已有对应实现，「有条件」表示只实现部分路径或依赖厂商能力，「未开放」列出缺口和原因。各家在真实机器上的可用性仍待验证。

已接入 46 项，有条件 56 项，未开放 14 项。

| 编号 | 项目 | 结论 | 实现与限制 |
| --- | --- | --- | --- |
| 0010 | 首选模型不可用时换备用模型 | 有条件 | 只在新会话缺少首选型号时使用同一账号的已验证备用型号。额度耗尽或调用出错时停下。 |
| 0110 | 检查助手程序有没有更新 | 已接入 | 查询固定发行源或随应用发布的目录版本。来源不明时提示手动核对。 |
| 0148 | 自动更新助手程序 | 有条件 | 另行同意后，定时空闲更新有安装凭据且路径与指纹相符的助手。 |
| 0149 | 设置多久检查一次助手状态 | 已接入 | 前台可选关闭、5、15、30 或 60 分钟，检查本机版本。 |
| 0209 | 收藏常用模型 | 已接入 | 按实例收藏，收藏的型号排在前面，仍能隐藏和排序。 |
| 0217 | 单独存放 Codex 的设置 | 已接入 | 新建独立账号时由应用分配 CODEX_HOME。 |
| 0218 | 设置第二个 Codex 账号的资料夹 | 已接入 | 可以新建独立目录或明确共用登录。为避免误用现有登录，不允许指定任意已有目录。 |
| 0220 | 自己填写常用助手的模型名 | 已接入 | 手填后标为待验证，须本机报告或试选成功。 |
| 0221 | 单独存放 Claude 的设置 | 已接入 | 新建独立账号时由应用分配 CLAUDE_CONFIG_DIR。 |
| 0222 | 设置 Claude 对话精简时机 | 有条件 | 提供 [Claude 自动精简变量](https://code.claude.com/docs/en/env-vars) CLAUDE_AUTOCOMPACT_PCT_OVERRIDE，校验 1 至 100，实际行为由 CLI 决定。 |
| 0224 | 选择谷歌编程助手的登录方式 | 有条件 | [Antigravity 登录说明](https://antigravity.google/docs/install/?tab=cli)列出交互登录、Gemini 密钥和云账号。后两者要先满足厂商配置条件。 |
| 0225 | 填写谷歌编程助手的访问密钥 | 有条件 | 可保管 GEMINI_API_KEY，需用户先在 Antigravity 中设置 modelProvider 为 gemini。 |
| 0226 | 选择谷歌云项目 | 有条件 | 可填 GOOGLE_CLOUD_QUOTA_PROJECT，需云账号已有授权。 |
| 0227 | 选择使用哪个谷歌云地区 | 有条件 | 可填 GOOGLE_CLOUD_LOCATION，可用地区由云项目决定。 |
| 0247 | 后台单独设置检查助手状态的间隔 | 已接入 | 窗口隐藏时有独立间隔。退出应用后不保留定时进程。 |
| 0517 | 给内置模型改显示名 | 已接入 | 只改显示名，发送时仍用原型号。 |
| 0553 | 从输入框退出助手账号 | 有条件 | 输入 /logout 选择退出。需程序已报告支持注销，按登录组确认影响并检查忙碌状态。 |
| 0554 | 让 Copilot 审查代码 | 有条件 | 只显示本机会话上报的命令。[Copilot CLI 命令参考](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference)中的交互命令不一定通过 ACP 提供。 |
| 0555 | 让 Copilot 检查代码安全 | 有条件 | 只展示实际上报的普通命令。没有独立安全检查器或独立扫描权限。 |
| 0556 | 让 Copilot 调研问题 | 有条件 | 只提供本机会话上报的调研命令，没有额外调研服务。 |
| 0557 | 请 Copilot 给第二意见 | 有条件 | 只提供本机会话上报的命令，不自动转发给另一个账号或模型。 |
| 0558 | 让 Copilot 创建项目说明 | 有条件 | 仅在会话提供时由用户选用对应命令，不自动扫描项目或写说明。 |
| 0559 | 关闭 Copilot 的项目说明提示 | 有条件 | 当前 Copilot 会话公布 init 后，斜杠菜单可填入 /init suppress。由用户发送。 |
| 0564 | 重启助手会话让新设置生效 | 已接入 | 从 /restart 断开，下一次发送用新设置重新连接。 |
| 0572 | 提及模型但不切换助手 | 已接入 | 用 @ 插入型号文字，保持当前账号和选中的模型。 |
| 0742 | 把内置助手恢复成默认设置 | 已接入 | 系统确认列出受影响任务和将移除的变量名，保留登录目录。 |
| 0745 | 修改自己添加的模型 | 已接入 | 可改名和管理显示，改型号后重新验证。 |
| 0746 | 移除自己添加的模型 | 已接入 | 可删除手填项。厂商实际报告的型号可以隐藏。 |
| 0770 | 用左右方向键选择模型 | 已接入 | 左右键移动焦点，按回车确认。 |
| 0893 | 为单个项目选择可用助手 | 已接入 | 项目可用账号列表同时约束输入框、创建、切换和再次入队，不自动改选。 |
| 1016 | 导入 Pi 的对话历史 | 已接入 | 用户选定后导入默认 Pi 历史中的普通问答，去掉思考和工具消息。 |
| 1026 | 调整等待助手回应的时间 | 有条件 | 实例可设置连接和配置请求等待 5 至 600 秒，不截断流式回答，登录有独立期限。 |
| 1027 | 从助手目录里搜索并安装 | 有条件 | 可搜索全部快照。只有平台、来源、版本、启动命令和摘要齐全的单文件提供安装。 |
| 1031 | 为目录里的助手选版本安装和更新 | 有条件 | 单文件安装支持当前版和上一版，安装前明确版本，核验摘要后切换。其它分发只给官网或手动说明。 |
| 1034 | 让助手使用软件内的终端 | 有条件 | 内置登录终端只运行已确认的登录入口。未向通用 ACP 程序开放任意终端执行。 |
| 1037 | 逐项标出需要保密的运行设置 | 已接入 | 所有变量一律保密，按项显示名称和存储状态。 |
| 1038 | 用不同颜色区分助手账号 | 已接入 | 每个实例可选不同的账号颜色。 |
| 1039 | 用设备上显示的短码登录 | 有条件 | 由支持设备码的厂商在登录终端展示并完成，应用不保存短码。 |
| 1040 | 只用访问密钥连接助手 | 有条件 | 可在本实例保管访问密钥。厂商有自己的登录优先级，无法保证忽略系统中已有的登录。 |
| 1041 | 在同一段对话里切换兼容账号 | 有条件 | 用户手动切换账号时在同一任务中交接文字，跨实例禁止复用原始会话编号。 |
| 1042 | 给 ChatGPT 使用独立的运行环境 | 有条件 | 可用独立的 Codex 目录登录 ChatGPT。没有独立 ChatGPT 客户端运行环境。 |
| 1047 | 同意助手访问指定应用 | 未开放 | ACP 登录不能证明已获得指定外部应用的独立授权，需另接厂商授权流程。 |
| 1048 | 申请使用专门的网络安全功能 | 未开放 | 未核实通用申请接口和资格确认流程，不代用户申请。 |
| 1058 | 为助手指定另一条连接路线 | 有条件 | 每个实例可填 HTTPS_PROXY，是否使用由程序决定。 |
| 1059 | 选择内置环境或本机程序 | 有条件 | Codex、Claude Code 使用随应用提供的转接器，可选择本机程序。没有为所有厂商分发独立运行环境。 |
| 1061 | 设置企业云项目和所在地区 | 有条件 | 提供云项目与地区变量，需先在厂商端开通相应服务。 |
| 1062 | 选择谷歌云的身份验证方式 | 有条件 | 提供 AGY_ADC_AUTH 选项，要求事先完成 Google Cloud 身份验证，不代办云登录。 |
| 1065 | 让助手直接读取音视频和文档 | 有条件 | 按照实际能力发送图片、嵌入内容或文件链接。文件链接不能证明程序能解析音视频。 |
| 1066 | 移除共用的助手程序 | 有条件 | 移除目录助手时可以另行确认删除当前版本的私有文件，复查路径、摘要与其他账号引用。共享的系统 agy 保留。 |
| 1067 | 使用 Grok 编程助手 | 已接入 | 按 Grok 的 stdio ACP 入口接入，关闭本次启动的自更新。 |
| 1068 | 识别更名后的旧版助手入口 | 有条件 | 目录仍列有旧 Cursor 入口。现行文档跳转到 Grok，保留两种入口供用户选择，不推断账号相同。 |
| 1069 | 继续使用旧版助手设置 | 有条件 | 保留旧程序的独立路径和设置。未验证旧版本跨产品使用的兼容性，不自动迁移凭据。 |
| 1070 | 只读打开以前的助手任务 | 有条件 | 能查看本地已有任务记录。没有可靠的外部 Cursor 历史格式和导入流程。 |
| 1071 | 为原助手另开保留历史的对话 | 有条件 | 有分叉能力和有效位置才用原生分叉，其余可通过文字交接开启新对话。 |
| 1073 | 使用 OpenCode | 已接入 | 使用本机 opencode acp。 |
| 1074 | 按版本显示助手实际支持的功能 | 有条件 | 有已知最低版本时先检查，仍以启动后实际协议回执决定能力。 |
| 1075 | 自动管理本机助手服务 | 有条件 | 负责本机 ACP 子进程的启动与关闭，不管理另一个常驻 HTTP 服务。 |
| 1076 | 设置外部助手服务的网址和密码 | 未开放 | 外部服务需要单独的传输协议、来源确认和服务端身份核验，当前只接本地进程。 |
| 1077 | 按版本选择是否后台精简对话 | 有条件 | 仅支持用户明确执行已上报的精简命令，缺少可核实的按版本后台策略。 |
| 1078 | 记住对当前项目的长期授权 | 有条件 | OpenCode 提供 always 时明确显示项目范围，由用户点击，保存和撤销由 OpenCode 管理。 |
| 1079 | 使用 Kiro | 已接入 | 使用 kiro-cli acp，已知最低版本与 Windows 条件见 Kiro 一节。 |
| 1080 | 选择内置助手或项目指定的助手 | 有条件 | Kiro 可为账号指定助手 ID，CLI 2 和 3 分开传入。也可通过项目设置选择实例。 |
| 1081 | 允许助手记住当前项目里的事 | 未开放 | Kiro 公开说明把记忆开关放在用户设置，工作区设置不生效。 |
| 1082 | 用助手自带功能复制对话 | 有条件 | 要求本机会话明确报告分叉能力，并有可用位置。 |
| 1083 | 使用 Muse | 有条件 | 仅使用已开放 muse acp 的构建，不主动开启实验功能。 |
| 1084 | 分别设置每个助手的服务连接 | 有条件 | 可按实例配置连接变量，不代写厂商的配置文件，实际生效取决于当前构建。 |
| 1085 | 在 Muse 中带着历史开新对话 | 有条件 | 可通过交接带文字历史。原生分叉要求程序报告能力并提供有效位置。 |
| 1086 | 使用 fx 助手 | 已接入 | 使用 fx acp --ask，保留询问参数。 |
| 1087 | 选择负责处理请求的服务 | 有条件 | 只列出厂商返回的选项和标识，不自行猜测服务端名称。 |
| 1088 | 使用 fx 时停止本轮并在原对话续问 | 有条件 | 按 ACP 停止，保持原连接或按实际提供的恢复能力续问。 |
| 1090 | 使用 Pi | 有条件 | 仅接入 Pi 的本机文字 RPC，详见 Pi 一节。 |
| 1091 | 选择回答速度和思考程度 | 有条件 | 仅允许 --thinking 指定思考程度，未验证独立速度开关。 |
| 1092 | Pi 恢复原对话失败时另开一份 | 已接入 | 恢复失败后用户可以新建会话并交接，不自动复制或重放。 |
| 1093 | 接收扩展提醒并与扩展互动 | 有条件 | 识别逐次确认和拒绝，其余输入、选择类对话取消。当前禁用扩展加载。 |
| 1094 | 不在未信任文件夹中启用扩展 | 已接入 | 在专用目录启动并始终禁用扩展，不读取项目扩展。 |
| 1095 | 使用 GitHub Copilot | 已接入 | 使用官方预览版 stdio ACP 入口。 |
| 1096 | 用企业云账号登录助手 | 有条件 | 企业账号取决于厂商登录支持，未提供独立企业主机选择器。 |
| 1097 | 切换助手账号 | 有条件 | 可手动换登录。只有能核实独立目录的厂商可并存不同登录，其余明确共用。 |
| 1098 | 自动选择适合的模型 | 有条件 | 仅可使用厂商实际提供的自动选择型号，不代选其他账号。 |
| 1099 | 选择能容纳更长对话的模式 | 有条件 | 只开放本机模型或配置中出现的长上下文选项。 |
| 1100 | 自定义专用助手 | 有条件 | 在 Copilot 实例中选择已有的专用助手 ID，须单独确认。未核实所有 ACP 版本是否执行该选项。 |
| 1101 | 助手超出原定范围前再问我 | 有条件 | 处理厂商实际发来的权限请求。不能保证客户端会获知所有越界操作，未声明只读或沙箱保证。 |
| 1490 | 为项目选择默认模型 | 已接入 | 输入框读取 effectiveSettings 的 modelId，按归属账号和实际列表校验。设置页由公共项目设置提供。 |
| 1516 | 给项目单独选择助手账号 | 已接入 | 输入框读取 effectiveSettings 的 agentId，项目可用账号名单继续生效。 |
| 1531 | 启用或停用 Copilot | 已接入 | 按实例启用或停用，保留各自配置。 |
| 1532 | 指定 Copilot 的程序位置 | 已接入 | 可选择本机程序路径，保留协议启动要求。 |
| 1533 | 给 Copilot 手动添加模型 | 有条件 | 可登记型号，需本地报告或试选回执后才能使用。 |
| 1534 | 启用或停用 Cursor | 已接入 | 按实例启用或停用，保留各自配置。 |
| 1535 | 指定 Cursor 的程序位置 | 已接入 | 可选择本机程序路径，保留协议启动要求。 |
| 1536 | 给 Cursor 手动添加模型 | 有条件 | 可登记型号，需本地报告或试选回执后才能使用。 |
| 1537 | 启用或停用 Kiro | 已接入 | 按实例启用或停用，保留各自配置。 |
| 1538 | 指定 Kiro 的程序位置 | 已接入 | 可选择本机程序路径，保留协议启动要求。 |
| 1539 | 给 Kiro 手动添加模型 | 有条件 | 可登记型号，需本地报告或试选回执后才能使用。 |
| 1540 | 启用或停用 fx | 已接入 | 按实例启用或停用，保留各自配置。 |
| 1541 | 指定 fx 的程序位置 | 已接入 | 可选择本机程序路径，保留协议启动要求。 |
| 1542 | 给 fx 手动添加模型 | 有条件 | 可登记型号，需本地报告或试选回执后才能使用。 |
| 1543 | 启用或停用 OpenCode | 已接入 | 按实例启用或停用，保留各自配置。 |
| 1544 | 指定 OpenCode 的程序位置 | 已接入 | 可选择本机程序路径，保留协议启动要求。 |
| 1545 | 给 OpenCode 手动添加模型 | 有条件 | 可登记型号，需本地报告或试选回执后才能使用。 |
| 1546 | 启用或停用 Muse | 已接入 | 按实例启用或停用，保留各自配置。 |
| 1547 | 指定 Muse 的程序位置 | 已接入 | 可选择本机程序路径，保留协议启动要求。 |
| 1548 | 给 Muse 手动添加模型 | 有条件 | 可登记型号，需本地报告或试选回执后才能使用。 |
| 1549 | 启用或停用 Pi | 已接入 | 按实例启用或停用，保留各自配置。 |
| 1550 | 指定 Pi 的程序位置 | 已接入 | 可选择本机程序路径，保留协议启动要求。 |
| 1551 | 给 Pi 手动添加模型 | 有条件 | 要求 Pi 报告可用型号并核对选中结果。 |
| 1552 | 启用或停用目录里安装的助手 | 已接入 | 已安装项目可单独启用或停用。 |
| 1553 | 为目录里的助手指定程序位置 | 未开放 | 目录安装的路径和摘要绑定。其它路径可作为独立本机命令添加，不能沿用目录安装凭据。 |
| 1554 | 给目录里的助手手动添加模型 | 有条件 | 可登记和试选，必须能核对实际选中型号。 |
| 1555 | 设置 Pi 的启动选项 | 有条件 | 只允许 --thinking，工具、扩展、会话目录等安全参数固定。 |
| 1556 | 连接现有的 OpenCode 服务 | 未开放 | 需要 OpenCode 专用服务端协议与连接授权，见 1076。 |
| 1557 | 填写 OpenCode 服务的连接凭据 | 未开放 | 没有启用外部服务连接，不收集该服务的密码。 |
| 1558 | 指定 Cursor 的服务网址 | 未开放 | 未核实旧 Cursor 服务地址选项和凭据作用范围，保留本机启动入口。 |
| 1559 | 选择从目录安装或用本机程序 | 已接入 | 添加 AI 时可选厂商、ACP 目录或本机命令。 |
| 1560 | 指定目录中要用的助手 | 已接入 | 搜索目录并按唯一条目选择，预览匹配的分发和命令。 |
| 1562 | 固定通用助手的登录方式 | 有条件 | 可固定受支持的登录终端或厂商上报的方法。自定义程序不能自行声明可信登录入口。 |
| 1563 | 选择优先从哪里安装助手 | 已接入 | 可设置添加时先打开哪一个来源，不会自动执行安装。 |


## 专用选项和适用范围

在设置的 AI 详情页按账号保存。清空选项恢复默认，停用名称用逗号或顿号分隔。运行中的任务保留原配置。选择专用助手会加载其项目指令和工具，首次选择或换名由桌面确认。只向对应厂商传已解析的名称，普通启动参数仍按原规则校验。

- [Claude Code 的工具规则](https://code.claude.com/docs/en/cli-reference)和[技能开关](https://code.claude.com/docs/en/skills)分别传入 SDK 的 `disallowedTools` 和 `settings.skillOverrides`。这只影响该实例后续的会话，不改个人目录或项目里的技能文件。技能用厂商登记名，插件技能可带命名空间。工具箱中用户自己添加的模板仍能手动使用。
- [Claude in Chrome](https://code.claude.com/docs/en/chrome) 需用户安装并登录扩展，组织策略可能禁用。仅在用户额外同意后为执行模式传 `--chrome`。此入口不改变 OliverCode 内置浏览器授权。只读会话继续使用原有只读工具清单和禁用钩子的配置。
- [Copilot ACP 服务器](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server)支持启动时用 `--excluded-tools` 移除工具。按 [Copilot 命令参考](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference)给独立进程传 `--disable-mcp-server` 和 `--agent`，无对应 ACP 回读，实际行为需按 CLI 版本验证。选择已有专用助手，不代写项目定义。同一参考提供 `/init suppress`，仅当会话公布 init 才增加该菜单项。它会把命令写入输入框，发送前可取消。
- [Kiro CLI 2](https://kiro.dev/docs/cli/acp/) 用 `--agent`，2.36 起明确选用 v2。[CLI 3](https://kiro.dev/docs/cli/v3/acp-migration/) 用 `_meta.kiro.modeId`，新建和恢复都核对返回的模式。无法确认时停止，由用户换成可用助手或清空选择。[Kiro 记忆](https://kiro.dev/docs/memory/)开关按用户生效，不能把整个账号的选择当成本项目授权。
- [OpenCode 权限](https://opencode.ai/docs/permissions/)中的长期同意会保存工具建议的项目匹配规则，可能覆盖比当次操作更宽的范围。只有厂商主动给出的对应选项才会出现。快捷键只处理单次选择。[OpenCode ACP](https://opencode.ai/docs/cli/acp/) 使用本地进程，单独的[服务端 API](https://opencode.ai/docs/build/api)有自己的认证和会话，当前不接收服务端密码。
- [Codex App Server](https://developers.openai.com/codex/app-server/) 的应用权限和用户问题依赖厂商发出对应请求。固定的 Codex ACP 2.18.0 把工具问题转为表单，接入点在 `acp.ts` 的 `elicitation/create` 和任务问题卡。可以回答一项应用操作的同意请求，不额外授予应用账号权限。当前通道没有可验证的 Sound 或专门网络安全申请接口。
- [Antigravity 指令](https://antigravity.google/docs/cli/reference/)中的卸载项适用于插件。现有 [CLI 安装方式](https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli)可能与终端及其他客户端共享程序，未核实仅移除本应用副本的方法。[Cursor ACP](https://cursor.com/docs/cli/acp) 与[参数页](https://cursor.com/docs/cli/reference/parameters)未能确认旧版服务网址选项和凭据范围，保留本地命令。

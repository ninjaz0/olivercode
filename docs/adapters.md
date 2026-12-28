# 两个内置转接器的 ACP v1 核对

**接真账号前最重要的限制**是两家都没有保证「每个操作先问客户端」的开关。OliverCode 能决定转交到 `session/request_permission` 的请求。CLI 自行允许、自动拒绝或按已有规则处理的操作可能没有请求。启动转接器本身也会启动 CLI，读取设置，可能连网。首次试用应只信任新建的空目录，不放真实文件或项目配置。

## 证据和复现范围

按[桌面锁文件](../apps/desktop/adapters/pnpm-lock.yaml#L602-L624)装到独立临时目录，使用离线缓存、冻结锁文件、禁用安装脚本。检查转接器发布包的 JavaScript，第 6 节还核对了最低版本 CLI 发布文件中的参数定义。没有加载或运行真实转接器、CLI，没有检查电脑上的账号文件。以下是普通 v1 客户端的代码路径，省略 JetBrains AIR 专属协议和 ACP v2。行号从 1 开始，针对 npm 发布文件，更新版本后须重查。

| 简写 | 版本和文件 |
| --- | --- |
| C | `@agentclientprotocol/codex-acp@2.18.0/dist/index.js`，打包代码。包的 `package.json` 第 6、60、73 行给出版本、最低 Codex 0.166.0 和内置 CLI 依赖。锁定内置 CLI 0.180.0、ACP SDK 2.16.1。 |
| V | `@agentclientprotocol/claude-agent-acp@0.120.1/dist/v1/acp-agent.js`。其余无前缀的 JS 文件都相对该包的 `dist/`。包的 `package.json` 第 6、70、73 行给出版本、最低 Claude Code 2.1.327 和 Claude Agent SDK 0.3.355。ACP SDK 2.16.0。 |
| 客户端 | [启动配置](../packages/agents/src/config.ts)、[ACP 客户端](../packages/agents/src/acp.ts)、[工具合并](../packages/agents/src/details.ts)、[文件判定](../packages/engine/src/permission.ts)、[任务调度](../packages/engine/src/scheduler.ts)。外部 CLI 路径由安装服务选择，可能不同于 npm 附带的 CLI。 |

[Codex 样例](../packages/testing-agent/fixtures/codex.json)和 [Claude 样例](../packages/testing-agent/fixtures/claude.json)使用虚构的模型、文件、会话、额度和时间，按源码构造消息。字段按场景裁剪，不含真实记录。配置故意以会自动审核的模式开始，另有忽略配置的反例。[回放子进程](../packages/testing-agent/src/replay.ts)只用官方 ACP SDK 和本地脚本，核对同意选项及表单回包，写入测试准备的单个临时文件。运行 `node --test packages/engine/test/adapters.test.ts` 可验证[这些流程](../packages/engine/test/adapters.test.ts)。它们能查出消息格式和客户端逻辑的问题，真实 CLI 的行为仍需单独验证。

## 1. 握手与能力

| 项目 | 发布包发送的内容与依据 | OliverCode 的处理 |
| --- | --- | --- |
| 版本 | 两家返回 `protocolVersion=1`，`agentInfo.name` 是带作用域的包名，`title` 为 Codex 或 Claude Agent，`version` 是转接器版本。C 37120–37129、55991–56035，V 565–610。 | 校验协议和固定的转接器版本。保留用户自定义的名称，不用包名覆盖。握手无法证明外部 CLI 满足最低版本。 |
| 标准和草案能力 | 两家均有 `agentCapabilities.promptCapabilities.{image,embeddedContext}=true`、`loadSession=true`、`auth.{status,logout}`、`quota`、`providers`、`sessionCapabilities.{resume,list,close,delete,fork,options,title,additionalDirectories,systemPrompt}`。后几组的开关是对象，空对象也算支持。Codex 对特定旧客户端关闭 options，Claude 还提供 session status。C 55980–56034、58954–58955，V 544–609。 | 本客户端用图片、文件链接、状态、退出、额度、选项、恢复和分叉。没有提供切换账号或操作服务商配置的入口。 |
| 扩展位置 | 顶层 `_meta.steering.supported=true`、`_meta.sessionRead.supported=true`。能力内 `agentCapabilities._meta.authStatus={}` 指向旧推送，Claude 另有 `_meta.claudeCode.promptQueueing=true`，Codex 会话能力下另有 `_meta.ephemeral`。两家都没有 `_meta.olivercode.autoReview`。C 52450–52454、55980–56034、56105–56122，V 550–634，`session-read.js` 19–20。 | 使用标准状态查询与推送，忽略重复的旧推送。排队由引擎负责。两家都不开放 OliverCode 的 `auto` 档，厂商原生自动模式无法替代逐条审查。 |
| 插话、游标 | `_session/steering` 收 `sessionId`、`prompt[]` 和 `_meta.steering.idleBehavior="promptRequired"`。运行中可回 `injected`，空闲时回 `promptRequired`。游标由客户端声明 `clientCapabilities.session.cursors={}`。C 34523–34541、52501、58618、58689–58692、58853–58859，`v1/steering.js` 7–33，V 1991–2003、2030–2051、1555–1564。 | 只在已声明且在运行时插话，只接受确实注入成功的回包。分叉还要检查具体游标，见第 8 节。 |

## 2. 工具消息

`session/update` 中先见 `tool_call`，再以同一个 `toolCallId` 接收零到多次 `tool_call_update`。`session/request_permission.toolCall` 也可能只含补充信息。客户端合并标题、状态、位置、输入和 diff，命令只认 `rawInput.command`。终端流、普通工具输出、`rawOutput` 和行号不在现有工具合同中，不作为助手文本保存。最终改动与撤回依赖本地前后快照。C 41650–41764、45637，`tool-calls/renderer.js` 134–218、314–374、576–620。

| 操作 | Codex | Claude Code | 客户端判断 |
| --- | --- | --- | --- |
| 读与列目录 | 单项读取为 `read`，标题 `Read file '…'`，位置为该路径。列目录也是 `read`，标题 `List files…`，通常无位置。两者不带执行输入。图片可一次发完 `View Image …`，附资源链接、位置和 `rawInput.path`。C 41945–41967、43346–43357。 | `Read` 为 `read`，标题含显示路径和可选行范围。位置含原路径和起始行。输入有 `file_path/offset/limit`，结果在 content 和原始返回中。 `tool-calls/reporters/read.js` 3–35，`tool-calls/renderer.js` 343–374。 | 显示读操作、标题和路径。行范围可见于标题或输入，不能从缺少位置推断文件。 |
| 修改、新建、覆盖 | `edit`，标题 `Editing files`。开始即有位置和 `content[]`，每个 diff 有 `path/oldText/newText/_meta.kind`。新建是 `add`、旧文为 null。修改是 `update`，按区块给片段。过大或损坏可省略。结束只补状态和位置，通常没有原始输入、输出。C 42616–42718、46868、46914。 | `Edit`、`Write` 都是 `edit`，标题如 `Edit 文件`、`Write 文件`。位置保留文件路径。输入为 `file_path/old_string/new_string/replace_all` 或 `file_path/content`。Write 也识别 `path/file_text/file_content`。写入预览会尝试读取旧文并把 CRLF 转 LF，未读到时可能只有创建式预览。结果钩子可补实际 diff。 `tool-calls/reporters/file-edit.js` 7–104、128–138，`diff.js` 91–107、244–278。 | 保留部分更新前的预览，按原始输入补目标路径。不能把每个 hunk 当整份文件，不能单凭 `oldText=null` 认定创建。磁盘字节由快照判断。 |
| 删除、改名、移动 | 仍是 `edit`。删除为 `_meta.kind=delete`，新文为空。移动仍为 `update`，位置含两端，diff 指向终点，纯移动为两个空串。C 42656–42662、42681–42718。 | 内置工具分发表没有通用 Delete、Move。通过 Bash 或 PowerShell 执行时是 `execute`。NotebookEdit 删除单元仍是 `edit`，输入含 `notebook_path/edit_mode`。未知工具与 MCP 可能是 `other`。 `tool-calls/reporters/index.js` 10–46、`tool-calls/reporters/file-edit.js` 154–168、`tool-calls/reporters/interaction.js` 169–190。 | 明确全部删除时归类为 `delete`。混合删除、没有完整预览或移动迹象都转人工。移动与丢失区块有时无法区分，保留两端，最后由快照确认。命令不会被猜成纯编辑。 |
| 运行命令 | 普通命令或多动作是 `execute`，标题可去掉 shell 前缀，`rawInput={command,cwd}`。开始含终端内容及 `_meta.terminal_info`，增量默认 `_meta.terminal_output_delta`，完成可有 `terminal_exit`。标准渲染对非终端动作可补 `rawOutput.exit_code`。C 41665–41680、41718–41731、41862–41893、41945–41989、43535–43547、43578–43580。 | Bash 与 PowerShell 共用 `execute`，标题为原命令或 `Terminal`。输入含 `command` 和可选描述，通常无位置，描述可在 content。未声明终端输出扩展时，结果可见于 console 文本块和 `rawOutput`。 `tool-calls/reporters/bash.js` 10–35、`tool-calls/client-capabilities.js` 40–42、`tool-calls/renderer.js` 268–310、343–374。 | 同意卡保留完整命令或截断标记和原始输入。不能把短标题当实际命令。工具失败与整轮失败独立。 |
| 本地搜索 | `search`，标题 `Search for …` 或 `Search in …`。单项命令搜索通常无位置，模糊搜索可带 `rawInput.query` 和匹配位置。C 41957–41967、41993–41998、43064–43079。 | Glob 是 `search`，标题 `Find …`，可带路径。Grep 也是 `search`，标题含参数和模式，路径常只在 `rawInput.path`。 `tool-calls/reporters/search.js` 7–57、79–88。 | 保留 `search`，补读输入路径，不把搜索模式当路径。 |
| 上网与外部工具 | WebSearch 为 `search`，标题可能是 Web search、Open page 或 Find in page。标准输入含 `type=webSearch`、`id/query/action`，结束可补新标题。MCP 调用是 `execute`，输入有 server、tool、arguments，输出可含 result 和 error。C 43362–43384、43409–43451。 | WebFetch、WebSearch 都为 `fetch`，标题含网址或查询，输入含 url、prompt 或 query。搜索结果可在 content 中列出链接。 `tool-calls/reporters/web.js` 3–43。 | 把 `fetch` 和明确带网络搜索类型的 `search` 映射到界面的 `web`，不从英文标题猜测。网络与外部工具不会自动按编辑放行。 |

**路径与时序。** Codex 的变更位置照传上游路径，模糊搜索对相对路径补根目录。Claude 标题会相对化，位置与原始输入保留原样。Windows 可能见盘符、反斜杠、混用斜杠和空格。JSON 里的双反斜杠解码后是一个。以实际工作目录锚定相对路径，使用 Windows 路径规则验证绝对路径，拒绝盘符相对路径、设备名、越界和链接。不能依赖所有路径必为绝对路径。Claude 若先到权限回调会先补发工具开始消息，后续流式参数会更新同一工具。C 42656–42662、43075–43079，`tool-calls/content.js` 20–29、`tool-calls/renderer.js` 160–190，V 7201–7217。

## 3. 谁在决定同意

| 情况 | 源码行为 | 本次处理与边界 |
| --- | --- | --- |
| Codex 模式 | 默认候选 `agent` 使用工作区写权限和 `auto_review`。`workspace-write` 也能直接写工作区。`read-only` 配置 `approvalPolicy=on-request`、`approvalsReviewer=user`、只读沙箱和禁网。`agent-full-access` 为全访问。配置文件、策略和恢复出的模式也参与选择。C 36615–36695、36769–36812、40354–40369、40810–40824。 | 配置 `INITIAL_AGENT_MODE=read-only`，新建、恢复和分叉再显式提交 `mode=read-only`。线程创建本身仍可能先带自动审核，首轮发送使用所选权限。只读命令可能直接执行，其他操作也可能直接失败，不能保证每条命令弹窗。 |
| Claude 模式 | 无显式选择时可继承历史或设置。没有默认值且允许自动模式时优先 `auto`。可有 `default`、`acceptEdits`、`plan`、`auto`、`bypassPermissions`。SDK 加载 user、project、local 设置，CLI 决定哪些操作送入 `canUseTool`。V 7429–7450、7491–7505、8297–8307、8421–8424、8451–8469，`session-mode.js` 30–55、89–118、370–412，`permissions/modes.js` 43–57。 | 平时提交 `mode=default`（Manual），计划时提交 `mode=plan`。设置在 SDK 查询创建后应用。已获允许的规则、已有会话授权、CLI 内部处理及钩子不在我们的逐条决策范围。不要为“改文件不问”打开 acceptEdits。 |
| 协商失败 | 两家对初始配置都可能跳过不支持的 ID、类型或值。C 56550、58377–58411、58898–58935、59116，V 636–653、689–697、797–799、898–905，`initial-config-options.js` 19–50。 | [客户端](../packages/agents/src/acp.ts)要求内置转接器声明 options，建立会话后检查映射中每个选项唯一且 `currentValue` 正确。隐藏这些选项并拒绝通过普通 settings 覆盖。未验证时拒绝发消息或插话，普通轮次返回 `unsupported_config`，受限轮次返回 `unsupported`。这无法回滚当前轮中用户已选的扩大授权。 |
| Codex 文件 | 收到 `item/fileChange/requestApproval` 才问。标准请求 `Edit files`、`kind=edit`、`status=pending`，已知时带 locations，通常没有 diff 或 rawInput。选项见下表。C 42646–42662、47457–47473、47611–47630、47735–47755、48990–48992。 | 按 ID 合并之前的预览。路径全部可核验的普通添加和修改才可自动允许。没有开始帧、预览缺失、整批删除、混合删除或移动迹象时交给用户。 |
| Codex 命令、网络、额外权限 | `item/commandExecution/requestApproval` 依据上游决定集提问，集合不完整直接取消。请求统一为 execute，命令在 `rawInput.command`，还可能有 cwd、url、additionalPermissions、位置和补充文本。独立权限请求是 other，输入含 permissions、cwd 和 environmentId。C 41784–41801、41900–41932、47390–47451、47583–47654。 | 单独展示原始输入、命令和位置。无命令时不能据标题推导命令。额外权限整轮有效的选项可能也叫 allow_once，见下表。 |
| Claude 同意 | 在回调中构造完整工具对象，补上 `blockedPath`，原始参数在 `rawInput`。遇到匹配的 ask 规则或 `suppressAlwaysAllowRule` 时去掉可持久化选项。`defaultToNo` 可把拒绝排到第一位。V 7498–7552，`permissions/presentation.js` 36–85、`permissions/options.js` 5–71、`tool-calls/renderer.js` 198–218。 | 不凭选项次序决定。允许布尔 `replace_all` 仅限带文件名和新旧字符串的编辑。对 Write 识别文本别名。额外路径、受保护文件、未知参数、命令、截断、目录链接、硬链接、越界或无法确认时均询问。 |

| 选项族 | ID、名称、种类与实际作用 | 依据 |
| --- | --- | --- |
| Codex 文件 | `allow_once`「Yes, proceed」为 allow_once。`allow_for_session`「Yes, and don't ask again for these files」为 allow_always，仅限本会话相关文件。`cancel`「No, and tell Codex what to do differently」为 reject_once。 | C 47294–47305、47457–47473。 |
| Codex 命令与网络 | 单次允许同上，网络名为「Yes, just this once」。`allow_for_session` 依请求允许该命令、主机或权限。两个 reject_once 分别为 `decline`「No, continue without running it」和 `cancel`。可出现前缀规则 `accept_execpolicy_amendment`，或主机规则 `apply_network_policy_amendment:N`，后者可为 allow_always 或 reject_always。 | C 47294–47305、47390–47450、47664–47667。 |
| Codex 额外权限和 MCP | `allow_permissions_turn`、`allow_permissions_turn_strict_auto_review` 都标 allow_once，实际给到轮末，后者带严格自动审核。`allow_permissions_session` 为会话级，`reject_permissions` 拒绝。MCP 可给 `allow_once`、`allow_session`「Allow for this session」、`allow_always`「Always allow」和拒绝或取消，计划实施另有 `implement_plan/revise_plan`。 | C 47474–47498、47669–47685、47895–47935、52511–52533。 |
| Claude 常用 | `allow-once`「Yes」为 allow_once，`reject`「No」为 reject_once。`allow-with-updates` 为 allow_always。文件可显示「Yes, allow all edits during this session」，只读或目录有单独措辞。命令也可能保存项目规则。 | `permissions/options/shared.js` 1–26、`permissions/options/filesystem.js` 4–17、67–123、`permissions/options/shell.js` 42–93、`permissions/effects.js` 99–110。 |
| Claude 特殊选择 | 退出计划可给 `exit-plan-default`「Yes, manually approve edits」为 allow_once，另外可有自动、跳过或接受编辑等 allow_always。拒绝可中断本轮。Skill 有只匹配该项和前缀两种选择。 | `permissions/options/tools.js` 19–78、`permissions/effects.js` 86–97，V 7578–7592。 |

**“本次任务都允许”** 是 OliverCode 的 `all` 档。[调度器](../packages/engine/src/scheduler.ts)对每个送来的请求选第一个 `kind=allow_once`，不自动选 `allow_always`。没有单次选择时仍交给用户。没有一个跨两家的原生选项等价于这个档位。手选会话或持久选项后，调回 `ask` 也不能撤销厂商已经保存的规则。客户端只保存和返回请求原有的 ID、名称、种类及所选 ID。停止时给未决请求回 `outcome.outcome=cancelled`，不等同于用户点了某个名为 Cancel 的选项。

### 三种会话模式

第二批按同一锁文件在临时目录用 `pnpm install --frozen-lockfile --offline --ignore-scripts --ignore-workspace --no-optional` 取出两份公开发布包，只读下列 JS 文件。未运行转接器或 CLI。映射集中在 [config.ts](../packages/agents/src/config.ts)，[合成回放](../packages/testing-agent/test/modes.test.ts)用的是替代进程。

| 会话 | Codex 2.18.0 | Claude Agent 0.120.1 |
| --- | --- | --- |
| 平时 | `mode=read-only`、`collaboration_mode=default`，客户端可逐次决定是否授权 | `mode=default` |
| 先给方案 | `mode=read-only`、`collaboration_mode=plan` | `mode=plan` |
| 旁边问 | `mode=read-only`、`collaboration_mode=default`，引擎拒绝写入和提权，不继承主任务会话 | `mode=plan`，另外用原生会话选项限制工具和设置来源，拒绝实施，方案正文转成普通回答 |

- C 36615–36626、36678–36690、40810–40855、37417–37446、58377–58411、58458–58478、58928–58935、59116–59142 分别给出只读沙箱、逐轮权限、协作模式和初始选项的应用顺序。协作模式与权限相互独立，两项都要提交和检查。C 41691–41705、52508–52544、60597–60624、60760–60779 的实施请求携带 `rawInput.plan`，只有选择 `implement_plan` 才自动另起执行轮。本客户端选 `revise_plan`。
- V 636–653、684–697、797–799、895–905，`session-mode.js` 122–137、196–245、370–412 给出会话建好后应用选项、实际模式回填和可选模式。`permissions/presentation.js` 28–32、57–66，`permissions/options/{tools.js,shared.js}` 第 42–78、1–11 行给出计划原文和 `exit-plan-*` 选项。选择 `reject` 会触发带 interrupt 的拒绝，见 `permissions/effects.js` 86–97、V 7578–7600、4760–4777。仅在本轮已拒绝这类申请后，将对应的 `cancelled` 视为交出方案。用户停止、进程异常、登录或额度错误仍优先。
- C 51772–51806、51848–51860 公布 `goal`，解析首段文本的斜线命令并允许 `plan` 切换协作模式。引擎和 ACP 端都拒绝这两条原生命令，避免绕过目标上限和模式验证。
- 客户端只为启动配置明确映射且 `session/options` 提供完整选择的模式声明能力。缺选项、重复 ID、回执不符、原生模式相互矛盾均拒绝发消息。普通设置看不到也改不了这些 ID。运行中收到不符的模式更新时，受限会话会关闭。真实沙箱、CLI 自行运行的钩子和第三方工具仍需实机验证，ACP 回执不能验证操作系统里发生的一切。

### Claude 旁问的范围

只把原生计划模式当作第一道限制。发布包 `tool-calls/reporters/interaction.js` 9–12 提到 Claude 在交出方案前就可能写计划草稿。锁定的 `@anthropic-ai/claude-agent-sdk@0.3.355/sdk.d.ts` 11221–11224 允许用 `plansDirectory` 把草稿目录放在项目里。2705–2718 还说明来自项目的钩子可能不经询问执行。因此旁问在每次新建或恢复时另外传入 `_meta.claudeCode.options`。V 8307、8322–8327、8421–8457、8494–8495 将这些选项传给 SDK，`v1/session-fingerprint.js` 17–62 也将它们用于恢复时判断能否复用进程。

- `tools` 只留 Read、Glob、Grep，关闭技能和绕过权限选项。`settingSources: []` 禁用磁盘设置，`strictMcpConfig` 只接收明确传入的服务器（本客户端列表为空）。再显式关闭设置和插件钩子、计划时的自动模式。见 SDK 声明 1961–1973、2705–2735、2761–2767、9050–9053、11457–11460。
- 模式必须回报为 `plan`。转交的写入和提权一律拒绝。要求直接作答只影响措辞。若收到 ExitPlanMode，用拒绝项中断实施，把正文作为一条回答展示。
- ACP 能核对模式，不能逐项回读 SDK 内部实际生效的工具清单。以上依据限于这两个发布包的正常行为。CLI 自己保存会话、内部草稿及机器管理策略不受客户端文件系统隔离。没有声称整个进程不会落盘，也没有用真实账号试跑。

## 4. 提问和回答

| 来源 | 实际请求与依据 | 客户端 |
| --- | --- | --- |
| Claude | `AskUserQuestion` 先显示为 other 工具。声明 `elicitation.form` 后进入 `elicitation/create`，没有表单能力时会禁用该工具。键为 `question_0`、`question_0_custom` 等，单选用 string 和 oneOf，多选用 array 和 items.anyOf，选项是 const、title、可选 description。单题正文在 message，多题在各字段 description。V 7466–7487、7626–7634、8314–8321，`tool-calls/reporters/interaction.js` 80–93，`elicitation.js` 85–96、122–183、235–268、457–480。 | 支持工具和提问分别显示。原样传 schema、toolCallId，单选回字符串，多选回字符串数组，可附 Other。回放覆盖多选加补充说明。[任务表单解析](../apps/ui/src/pages/task/schema.ts)支持这两种结构。选项的特殊预览元数据没有专门展示。 |
| Codex | `item/tool/requestUserInput` 也是 form。以问题 ID 为键，required 指明必答，可能有 oneOf、None of the above、附加 `_note` 字段、`_meta.codex.isSecret` 和自动处理时限。C 47988–47990、48058–48134、48143–48170、48255–48311。 | 普通表单按原键回答。明确标为秘密的字段不能放进持久化对话，整张表单直接 decline。若请求先被撤销，移除待答状态。未提供 URL 提问或凭据输入功能。 |

普通提交对应 `action=accept` 和 `content`，拒答对应 `decline`，任务停止或不属于当前运行会话的请求对应 `cancel`。Claude 的拒答可得到空答案，取消则终止工具。Codex 非接受的回包可转为空答案。依据为 `elicitation.js` 232–243、471–480 和 C 48134–48141。

## 5. 计划、模型、用量和额度

| 项目 | Codex | Claude Code | 客户端 |
| --- | --- | --- | --- |
| 步骤计划 | 声明 `plan={}` 时发 `plan_update`，结构化 ID 为 `codex-structured-plan`，条目含 content、status 和 medium 优先级。也可发 markdown。C 33575–33581、33691–33696、43546、47004–47012。 | `plan_update` 的清单 ID 为 `plan`，子清单可带后缀，空清单用 `plan_removed`。计划模式也有 markdown。 `plans.js` 6–27、41–68、`exit-plan.js` 82–94、`sdk-to-acp.js` 244–246、452。 | 支持 items、markdown、移除和旧版 `plan`。状态为 pending、in_progress、completed，计时由引擎补充。 |
| 模型与强度 | select `model`、`reasoning_effort`，对应 category 为 model、thought_level。值来自当前模型声明，另有 `fast-mode` 的 off、fast、ultrafast 及 `collaboration_mode` 的 default、plan。C 37417–37437、39172–39242、52548–52590、58906–58935。 | `model` 可有 default，`effort` 有 default 和型号提供的级别。可选 `fast`、`ultracode`、`agent`。布尔开关也可用选择形式。 `session-config-options.js` 107–146、`session-model.js` 215–254、280–292、`session-effort.js` 110–165、`session-config-ids.js` 4–6、`session-fast-mode.js` 9–20。 | 从 session/options 和建立会话的 configOptions 取值，跟随 config_option_update。按真实选项验证，支持分组与布尔值，原生 mode 例外。不能固定列出当前账号能选哪些模型或强度。 |
| 上下文 | `usage_update.used=last.totalTokens`、`size=modelContextWindow`。窗口无效时不发。还会有逐次 `token_usage` 和结束时 `_meta.quota.token_count`。C 47202–47223、60838–60851。 | `usage_update` 提供 used、size，结果可附 `cost.{amount,currency}`、`cumulativeUsage` 和模型信息。还可能发 `token_usage`。V 2377–2381、2763、3708–3718、4602–4620，`token-usage.js` 11–42。 | 保留上下文和可选费用、累计 token。逐次 token_usage 不重复相加。结束回包中的 token 数不当账号额度，估算费用不当订阅账单。 |
| 账号额度 | `quota/status` 和 `quota/status_update` 返回 pools。常用池 codex 或型号池含 primary、secondary，另有 credits 及 balance、spend_cap。窗口用 PT5H、P7D 等，state 可省略。C 41284–41291、41358–41424、41534–41543、55583。 | plan 池有 five_hour、seven_day 等计量项，另有型号周限和 extra_usage。利用率已折算成百分比，状态 ok、warning、exceeded。数据取自活动查询或本轮事件。 `quota-status.js` 32–64、92–96、114–146、178–192、338–358、399–405。 | 声明 quota 才读，显示已有字段。无数据、空池列表、格式错误、超时均为未知。没有百分比就不合成百分比。Claude 无活动查询时尤其可能查不到。 |
| 恢复时间 | `-32003` 的 data 可含 poolId、meterId、ISO resetsAt。支出上限可能没有数据。多窗口由转接器计算约束时间。C 41449–41465、41546–41565、46232–46234。 | 仅 `rate_limit` 配合 `rateLimit.status=rejected` 转为 `-32003`。data 保留原始 rateLimit，并把恢复时间另转成 ISO。 `quota-status.js` 155–156、232–263，V 2383–2386。 | 只认 data.resetsAt 的有效时间，未给则留空。保留会话，默认等用户继续。单独启用自动继续时仍须到时再查额度并满足引擎的可用性检查。 |

## 6. 登录、取消和存储

### 通过内置终端登录

只有安装服务确认程序已启用、版本可用、状态为 `ready` 的内置 AI 才可能返回 `terminalLogin=true`。页面只能给出 AI 编号、终端编号和尺寸。[安装服务](../packages/setup/src/index.ts)在本地调用 `getLogin(setup, agentId)`，从[固定配置](../packages/setup/src/programs.ts)取出程序、登录参数和环境，再检查可执行文件实际路径。不会把用户给 ACP 设置的启动参数拼到登录命令里。程序查不到、已关闭或没有终端入口时不启动。未提供回调时 `terminal.login` 返回 `unsupported`。

| AI | 终端入口 | 核对依据和限制 |
| --- | --- | --- |
| Claude Code | `claude auth login --claudeai` | [官方 CLI 参考](https://code.claude.com/docs/en/cli-reference)列出 auth login。[更新记录](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#2141)在 2.1.41 加入该子命令。另取最低支持版本 2.1.327 的 [Windows x64 发布包](https://registry.npmjs.org/@anthropic-ai%2Fclaude-code-win32-x64/2.1.327)和 [macOS arm64 发布包](https://registry.npmjs.org/@anthropic-ai%2Fclaude-code-darwin-arm64/2.1.327)，核对 npm 完整性后只读程序里的选项定义。两者都注册了 `--claudeai`，订阅登录也是默认行为。与 `auth-methods.js` 47–53 一致。未逐一检查其他架构，未运行 CLI。低于 2.1.327 先升级。如果将来版本移除该开关，应改用官方的 `claude auth login`，不能把任意失败当成缺少参数自动重试。 |
| Codex | `terminalLogin=false` | 使用上面的 ACP 浏览器登录。按 [Codex 命令参考](https://developers.openai.com/codex/cli/reference/#codex-login)在配置里保留 `codex login` 备用，当前不会由页面触发。 |
| Antigravity | `agy login` | [Google 命令参考](https://antigravity.google/docs/cli/reference/)明确列出独立登录。这里不传 ACP 或无浏览器参数。 |
| WorkBuddy | `codebuddy`，无参数 | 项目安装的命令是 CodeBuddy Code。[腾讯官方快速入门](https://www.codebuddy.cn/docs/cli/quickstart)说明首次启动显示登录选择，[交互命令](https://www.codebuddy.cn/docs/cli/slash-commands)提供 `/login`。未确认有独立的非交互登录子命令。启动原生交互界面后由用户操作，不自动输入指令。登录完成后它可能继续等待输入。此时退出命令行程序会触发自动检查。若用户主动取消窗口，需手动重新检查。 |
| Trae | `traecli login` | [官方排查表](https://docs.trae.cn/cli_troubleshooting?lang=zh)列出独立登录命令。[快速开始](https://docs.trae.cn/cli_get-started-with-trae-cli?lang=zh)还说明首次启动的引导和交互式 `/login`。不使用个人令牌参数。 |
| 用户添加的 AI | `terminalLogin=false` | 未配置可信的独立登录命令。不会执行用户给 ACP 指定的程序作为登录窗口。 |

**主程序接线。** 创建安装服务时可把外部 AI 的代理、证书和配置目录环境作为 `SetupOptions.loginEnv` 传入，和转接器使用同一份经过筛选的环境。设置的 HOME、USERPROFILE、XDG_CONFIG_HOME 和各程序单独配置的环境只在本地服务之间传递。PATH 使用排除项目目录后的列表。内置终端的登录回调可直接设为 `loginCommand: agentId => getLogin(setup, agentId)`。不把返回对象传给页面或日志。仅在允许真实 AI 的模式接线。登录窗口自行发起 `inspect`，主程序不重复发送。

**窗口与终端编号。** 每次新开窗口由界面分配 `terminalId`。服务在回包和 `terminal` 事件里原样带回 `terminalId` 和 `loginAgentId`。相同 AI 和终端编号的重复请求共用启动结果。页面重载后新编号会先关闭同一 AI 的旧终端并等进程清理完成，再启动新终端。若旧终端未能清理，新登录不会启动。恢复目录或解除占用后可以重试。编号已由其他 AI 或项目终端占用时拒绝请求。不同 AI 彼此独立。

**退出与检查。** 程序自行退出时发 `terminal`，带 `running: false` 和退出码。窗口用新命令编号发一次 `inspect`，再查询 `agents`，确认状态为 `authenticated` 后才关窗。关窗、换号或十分钟超时结束运行中的程序时只发 `closed`，带原终端编号。用户主动取消时窗口先取消订阅，不触发检查。窗口仍打开时收到意外关闭也会检查一次。

**输出和工作目录。** [终端服务](../packages/terminal/src/index.ts)在软件数据目录里为每次登录创建独立空目录，不使用或信任项目。直接在 PTY 上启动厂商程序，Windows 批处理复用 [cmd 参数处理](../packages/terminal/src/login.ts)。通用列表和本地网址探测都排除登录窗口。初始输出只在内存中等第一次 replay，取出后清空，随后只发实时数据。未读取的回放在进程退出时也清空。关闭或十分钟到期会尝试结束进程树并清理临时目录。只清理软件为本次登录创建的工作目录。官方程序自行管理凭据和外部浏览器，关窗不保证撤销已经完成的授权。

**显示和链接。** [过滤器](../packages/terminal/src/output.ts)保留全屏、方向键模式、颜色和光标移动。仅登录终端允许光标位置查询交给 xterm 回答。ConPTY 启动时已回答的同一个查询不会再发给界面。保留 HTTP 和 HTTPS 的 OSC 8 链接，丢弃控制字符、含账号密码的链接和自定义参数。继续阻止改标题、写剪贴板和其余主机控制。裸网址仍是普通文本。界面在用户点击时校验裸网址和 OSC 8 链接，再交给 `shell.openUrl` 打开。终端服务不自动打开链接，不记录链接、终端输入或输出。窗口销毁时清空界面自己的终端缓冲。

### 外部登录以后

Claude 的 `auth/status` 在已知身份时可以先返回缓存，再后台探测并发 `auth/status_update`。在特定条件下下一轮会重建查询，不能假设全部已有会话都切到新账号。依据为 `auth-status-reporter.js` 97–124 和 V 1077–1118、1315–1316、1659–1674。Codex 的状态查询会读 app-server，超时可能未知，见 C 39865、40028、58195–58218。其他厂商能否热更新已有进程中的凭据尚未确认。

[调度器](../packages/engine/src/scheduler.ts)在显式 `inspect`、`login`、`logout` 时释放该 AI 的空闲连接。即便之前和现在都显示已登录，账号也可能不同。正在运行的旧连接继续本轮，但不能覆盖新探测到的全局登录状态或留作下一轮复用。用户再次发送时用新进程恢复原会话。仅刷新额度不会触发此操作。未实现 ACP 身份查询的厂商可能仍显示未知，不能从退出码猜测。没有自动重发任务或切换账号。

### 通过 ACP 登录和凭据存储

| 环节 | 发布包里的实际路径和依据 | OliverCode 的处理与限制 |
| --- | --- | --- |
| Codex 登录 | `api-key` 需要 `_meta["api-key"].apiKey` 或已有环境中的 CODEX_API_KEY、OPENAI_API_KEY。`chat-gpt` 在未设 NO_BROWSER 时提供，已登录且刷新成功可直接结束，否则由 app-server 启动流程，转接器用系统浏览器打开 authUrl。`chat-gpt-device-code` 需要 URL 提问能力，`gateway` 需要 `auth._meta.gateway=true`。C 35854–35899、39691–39797。 | 只列出对方提供的 `chat-gpt`。不索取密钥，未声明 URL 表单或网关能力。未宣告浏览器登录时没有可点的方法。 |
| Codex 状态和取消 | `auth/status` 可为 authenticated、unauthenticated、not_required 或 unknown。登录等待匹配的 `account/login/completed`，未完成时尝试 `account/login/cancel`，后一个登录可替换前一个并使其返回 -32000。退出调用 `account/logout`。C 37239–37252、38759–38806、39852–39858、49674–49681、57739–57776、57814–57820、58195–58211、58307–58327。 | 查询并接收 `auth/status_update`，只留状态，不存返回的账号对象。取消时结束等待并关闭专用进程，不主动退出账号。不能保证浏览器关闭、服务端收到取消或撤销已经完成的授权。 |
| Codex 存储 | C 38759–38806、39691–39729、39852–39858 把账号交给 app-server。锁定的内置 CLI 在 [storage.rs 第 163–164 行](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/login/src/auth/storage.rs#L163-L164)定义文件位置 `$CODEX_HOME/auth.json`，在[第 929–945 行](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/login/src/auth/storage.rs#L929-L945)按设置选择文件、系统凭据库、自动选择或临时存储。 | 不检查本机存储方式。外部 CLI 的版本和配置可能不同。 |
| Claude 登录 | V 521–549、607–610、1064–1074，`auth-methods.js` 20–64。需声明 `auth.terminal` 或旧式 `_meta["terminal-auth"]` 才有终端方法。本地 `claude-ai-login` 和 `console-login` 分别启动 `--cli auth login --claudeai` 与 `--cli auth login --console`。无浏览器或远程环境下订阅登录改为 `claude-login`，启动 `--cli`，用户在终端内用 `/login`。订阅入口还可能被隐藏，见 `hide-claude-auth.js` 37–53。直接调用 authenticate 只支持协商过的 gateway 和 gateway-bedrock。 | 未声明 ACP 终端或网关能力，所以 loginMethods 仍为空。应用内登录改用上面的独立终端。由 CLI 决定是否打开浏览器。 |
| Claude 状态和存储 | V 511–520、1160–1200，`auth-status.js` 75–95，`auth-status-reporter.js` 63–82、218–247、313–328，`paths.js` 3–5，`v1/client-connection.js` 42–45。转接器用 CLI 的 `auth status --json`、`auth logout`，发 unknown、unauthenticated 或 authenticated。凭据由 CLI 的钥匙串或配置目录管理。配置目录取 CLAUDE_CONFIG_DIR 或默认的 `~/.claude`。 | 只接收状态。独立登录通过 terminal.close 取消。两家退出后均重新查状态，环境里已有其他登录来源时可能仍显示已登录。 |

`cancel_login` 使用原登录命令的编号。取消后回执为 cancelled，保留最后确认的状态，稍后可重新检查。命令取消与账号退出是两项独立操作。见[登录队列](../packages/engine/src/index.ts)和[请求取消与超时](../packages/agents/src/acp.ts)。

## 7. 错误和结束原因

表中的状态是任务状态，括号内为 `task.reason`。任务页为额度、登录、安装和启动超时等提供单独提示，以下其他失败目前统一显示「意外停了」并提供继续入口。细分原因已留给界面，未修改界面。见 [Needs.tsx 第 302–420 行](../apps/ui/src/pages/task/Needs.tsx#L302-L420)、[文案第 132 行](../apps/ui/src/pages/task/text.ts#L132)、[转接器配置](../packages/agents/src/config.ts)和[状态落库](../packages/engine/src/scheduler.ts#L570-L585)。

| 情况 | Codex | Claude Code | 结果 |
| --- | --- | --- | --- |
| 没登录 | 无授权且未配置默认登录、unauthorized 或特定 HTTP 401 返回 -32000。C 46107–46132、46226–46234、56251–56265。 | auth_required、部分组织或网关启动失败、提示重新登录的结果可为 -32000。V 2383–2386、3202–3212、4835–4905，`startup-failure.js` 12–43。 | `login_required`，标记未登录。即使已有账号也可能是组织限制。 |
| 额度耗尽 | usageLimitExceeded 或 API key、项目、组织支出上限为 -32003。C 41449–41465、41546–41565、46226–46234。 | rate_limit 且额度状态 rejected 才为 -32003。V 2383–2386，`quota-status.js` 232–263。 | 已协商额度时为 `quota_exhausted`，保存可用的恢复时间。未协商时作为普通失败。 |
| 短时限流、计费或服务过载 | -32603 的 `data.codexErrorInfo` 可含 rateLimitExceeded、serverOverloaded。C 46107–46132、46325–46337、47172–47185。 | -32603 的 `data.errorKind` 可为 rate_limit、overloaded、billing_error、account_on_hold。V 2383–2386、3202–3212，`result-end.js` 9–21、56–79，`session-failure-extension.js` 405–450。 | `failed`（rate_limited、overloaded、billing_error）。不合成恢复时间，不进入额度自动继续。 |
| 断网或进程退出 | -32603 的结构化标签可为 httpConnectionFailed、responseStreamConnectionFailed、responseStreamDisconnected、responseTooManyFailedAttempts，内含 HTTP 状态。app-server 退出另有 1001。C 38815、46107–46132、46325–46337、60865–60875。 | 可能先重试。流异常分支的 transport_lost 只对 AIR 客户端发送。普通 v1 进程退出可返回 -32603 而没有 data，其他流异常可能只给通用错误。V 4240–4256、5657–5718，`@anthropic-ai/claude-agent-sdk/sdk.d.ts` 第 4543 行。 | Codex 已知网络标签为 `failed`（transport_lost）。普通进程断开、未知标签和其他协议错误仍可为 agent_failed。原始出错文本不进数据库。 |
| 上下文、输出上限 | -32603 的 contextWindowExceeded 表示上下文满。C 46107–46132、46325–46337、47172–47185。 | `stopReason` 可为 max_tokens、max_turn_requests，或 -32603 带 max_output_tokens。未找到可靠的独立上下文满错误码。V 4835–4905，`result-end.js` 9–21、56–79。 | `failed`（context_exhausted、max_tokens 或 max_turn_requests）。不把输出受限当成上下文满。 |
| 拒绝 | 命令 declined、interrupted 可结束该工具。cyberPolicy、misalignmentPolicyViolation 可作错误标签。C 41830–41843、46107–46132、47172–47185、47664–47667。 | 用户拒绝通常回 deny，退出计划时可能中断。模型还可返回 refusal。V 4784–4804，`permissions/effects.js` 86–110。 | 工具拒绝后仍可继续，最终 end_turn 为 `completed`。模型 refusal 或明确的策略错误为 `failed`（refusal 或 policy_denied）。 |
| 用户停止 | interrupted 可转为 cancelled。请求取消也可为 -32800。C 5137–5150、33934–33941、60316–60320、60479–60491、60667–60685、60838–60851、60890–60909。 | 中断查询并按取消结束。V 5777–5781、5834–5847、6098–6116。 | `cancelled` 停止原因和 -32800 都收尾为 `stopped`。清理进程失败单独报 tree_termination_failed。 |

## 8. 恢复、回放和另开对话

| 操作 | 发布包行为与依据 | 客户端 |
| --- | --- | --- |
| 恢复会话 | Codex 的 `session/load` 调用 loadSessionAndReplayHistory，`session/resume` 直接打开。C 57011–57023、57297–57309。Claude 的 load 会读出旧消息并回放，resume 直接打开，两者均支持初始选项。V 895–905、925–948。 | 本地已有对话，已改为优先 resume。只声明 load 的转接器仍走 load。建立会话过程中不把历史文本、工具、权限、问题计作新一轮。可用命令和设置单独处理。见 [acp.ts](../packages/agents/src/acp.ts)。 |
| 历史边界 | 两家正常 load 都在返回前安排历史。Codex 见 C 57011–57023，Claude 见 V 935–948。 | 新一轮开始后，只接受会话编号匹配的运行中消息。对方如果在新 prompt 之后仍发送同会话的旧消息，普通内容缺少可靠的轮次标识，无法完全消歧。 |
| 游标与分叉 | Codex 的 `cursor_update` 有 before 和 after 两类，锚定用户消息前或末项之后，临时会话和受限子会话等不能任意分叉。C 34512–34545、34658–34698、57486–57514、59616–59623。Claude 同样以 `before:` 和 `after:` 标记消息或条目，查回上一条或指定条目的 UUID。V 760–799、1555–1564，`session-cursors.js` 4–34、246–255。 | 要有会话 fork 能力、带 `capabilities.fork` 的游标和锚点。客户端只传回对方给的 cursorId，不自己拼接。恢复和分叉也提交并核对人工权限模式。没有可用游标时按[引擎的历史保留规则](engine.md)另开会话。 |

## 9. 进程、Windows 和标准输出

| 环节 | 发布包行为和依据 | 接入与风险 |
| --- | --- | --- |
| Codex | `CODEX_PATH` 指定 CLI，否则可用随包程序。ACP 启动另一个 `codex app-server` 子进程，Windows 使用 cross-spawn，普通 ACP 路径不经过 `--cli` 的 shell。可选 CODEX_CONFIG、DEFAULT_AUTH_REQUEST、MODEL_PROVIDER。C 28813–28855、39513–39519、61113–61122、62143–62180。 | 配置路径和 INITIAL_AGENT_MODE，未主动设置另外三个可选值。父进程环境会被继承。不要通过环境预置默认登录来做测试。CLI 还可能启动执行工具和 MCP 子进程。 |
| Claude | `CLAUDE_CODE_EXECUTABLE` 指定程序。Windows 传批处理时只有 `claude.cmd` 会尝试在 npm 两种安装布局下找到并核对 `@anthropic-ai/claude-code/bin/claude.exe` 的 MZ 头，找不到则报错。其他批处理不支持。`claude-cli.js` 22–55。认证探测和 SDK 可分别启动 CLI，SDK 还可运行工具。V 520、8282、8421–8424、8462–8469、8645，`@anthropic-ai/claude-agent-sdk@0.3.355/sdk.mjs` 第 264、272 行。 | Windows 优先让安装服务提供原生 exe。外层支持 cmd 不代表内层 CLI 支持任意 cmd。协议选择 CLAUDE_AGENT_ACP_PROTOCOL 默认为 auto，v1 客户端不要强制 v2。见 `serve.js` 11–34、52–59。 |
| 标准输出 | Codex ACP 入口按行输出 JSON，app-server 单独接管道。可选 APP_SERVER_LOGS。C 28599–28638、28735–28743、28813–28853、62152–62159、62180。Claude ACP 把常用 console 方法改到 stderr，CLAUDE_AGENT_LOGS 可另写日志。终端透传和版本命令是独立入口。`index.js` 12–98，`serve.js` 19–34。 | 正常 v1 路径未见主动混写普通文本。第三方包装脚本仍可能污染 stdout。[传输层](../packages/agents/src/transport.ts)按坏行处理。调试日志可能带请求或认证配置，试跑不启用、不收集。 |
| 停止 | Codex 有 app-server 监督进程逻辑，可在后续请求时重启。输入关闭时尝试关子进程，先结束 stdin，再发 SIGTERM，超时后也可能只关闭管道。C 50327–50335、50917、51001–51006、51149–51169、62177–62179。Claude 中断当前查询并支持 close。V 5834–5847、6098–6116、6212。 | [客户端](../packages/agents/src/acp.ts)先取消未决请求，再发 `session/cancel`，默认等 1.5 秒。[进程管理](../packages/agents/src/process.ts)在 POSIX 清理自己启动的进程组，在 Windows 打包版由独立启动器收尾，版本探测、安装脚本、终端和登录窗口也使用它。 |

### Windows 作业的生命周期

[启动器](../packages/launcher/launch.c)是 Node 或 node-pty 的直接子进程。每次启动只管一棵树。调用格式为 `oc-launch.exe <引擎PID> <桌面PID或0> <事件名> -- 程序 参数…`。由[调用端](../packages/launcher/job.ts)生成随机的本机会话事件名，程序和参数从分隔符后按原始 UTF-16 命令行交给 Windows。批处理仍由 `launchPlan` 生成 `cmd.exe` 参数。启动器不读写标准流、不输出命令或错误文本，以退出码报告结果。管道直接交给子进程，ConPTY 沿用原控制台。启动器只用[自己的控制处理函数](https://learn.microsoft.com/en-us/windows/console/setconsolectrlhandler)接住 Ctrl+C 和 Ctrl+Break，避免把忽略 Ctrl+C 的标志传给子进程。

1. 启动器独占不可继承的匿名 [Job Object](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) 句柄，设置 `KILL_ON_JOB_CLOSE`，不允许脱离。先用 [PROC_THREAD_ATTRIBUTE_JOB_LIST](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute) 在创建时加入作业。遇到不支持的接口或参数才改用挂起创建，[绑定作业](https://learn.microsoft.com/en-us/windows/win32/api/jobapi2/nf-jobapi2-assignprocesstojobobject)成功再恢复线程。绑定或恢复失败就终止尚未运行的进程并返回失败。子进程继承工作目录后，启动器切到系统目录，释放对项目或登录临时目录的占用。
2. 正常停止保留上面的 ACP 取消和等待。需要收尾时，`oc-launch.exe --stop 启动器PID 事件名` 唤醒本次作业，独立于用户的输入输出。即使停止早于启动器初始化，停止方也会短暂持有已触发的事件。PID 仅用于等待，不按映像名或历史 PID 终止进程。
3. 启动器等待根进程、停止事件、引擎进程及桌面宿主（如有）。打开宿主句柄时核对创建时间，打不开或已退出时不运行目标。根先退出就保留退出码，终止作业余下成员并返回该码。收到停止或宿主消失也结束整组。启动器异常退出时，最后一个作业句柄由系统关闭。
4. [终端和登录](../packages/terminal/src/index.ts)各自持有独立作业。[安装脚本](../packages/setup/src/install.ts)和版本探测经 [runProgram](../packages/setup/src/runtime.ts) 共用启动与停止逻辑。系统服务、WMI 或其他作业外代理创建的程序可能不属于这棵树。上层作业不允许[嵌套](https://learn.microsoft.com/en-us/windows/win32/procthread/nested-jobs)时会启动失败。

### Windows 构建与验证

- 在仓库根目录执行 `node packages/launcher/build.ts`。需要 Visual Studio Build Tools 的「使用 C++ 的桌面开发」和 Windows SDK。MSVC 用 `/MT` 静态链接运行时，输出到 `packages/launcher/dist/<架构>/oc-launch.exe`。x64 主机加 `--arm64` 可在装有交叉工具链时同时构建 ARM64。CI 检查 PE 架构，x64 执行打包测试，ARM64 只交叉编译。二进制不入库。
- [桌面构建](../apps/desktop/build.ts)将对应架构的程序放在 worker 同目录。[打包](../apps/desktop/local/pack.ts)缺少它就失败。开发环境未编译时沿用 `taskkill.exe /PID … /T /F`，只能依赖仍存活的根 PID，无法保证清除根先退出时的后代。安装器还需检查安装路径，已有 Windows 实测显示超过 260 个字符的应用路径可能无法启动。
- [原生测试](../packages/launcher/test/launcher.test.ts)覆盖二进制流、空参数、中文、空格、引号、反斜杠、24,000 字符参数、退出码和嵌套作业。[打包测试](../apps/desktop/e2e/windows-jobs.ts)在临时副本中给模拟转接器加心跳，检查停止、退出、根先退、关终端、强制结束引擎或主进程、双任务双终端和外部同名程序。检查原 PID 和本地服务器端口，测试进程自行超时算失败。
- [Windows x64 专项验证](https://github.com/ninjaz0/olivercode/actions/runs/52159653271)用打包版启动器和全屏探针，检查 Ctrl+C、Ctrl+Break、窗口缩放、备用屏幕切换和退出码。直接启动和经过启动器各测 7 次，首屏中位数分别为 47.89 和 54.17 毫秒。短进程从启动到退出各测 31 次，中位数分别为 19.58 和 26.12 毫秒。模拟作业列表不可用时，真实挂起绑定路径通过。再模拟绑定失败时，子程序没有执行。

### 浏览器和资源管理器

- [本地网页心跳实验](https://github.com/ninjaz0/olivercode/actions/runs/52160853220)在一次性 Windows 主机上先用 PowerShell `start` 打开默认浏览器，再用 `cmd /c start` 打开第二页。关闭终端后两页都停止心跳。先在作业外打开默认浏览器，再从终端打开链接，两页的心跳均保留。两次打开文件夹都由作业外的资源管理器接手，窗口保留。另一次实验确认直接启动独立配置的 Edge 会进入作业，随终端关闭。
- **收尾时留下用户正在用的浏览器。** 上面的实验说明，从终端、任务或登录程序里第一次打开的浏览器会落进作业，直接结束作业会连同用户后来开的标签页一起关掉。[browser.c](../packages/launcher/browser.c) 在结束作业前先扫描一遍：可执行文件的完整路径必须是系统登记的默认浏览器或 `StartMenuInternet` 里的浏览器，有看得见的顶层窗口，命令行里没有自动化、无头或独立用户目录一类的参数。满足的留下，连同它自己启动的渲染进程和帮手程序，其余逐个结束，直到作业里只剩要留的，再取消「关句柄就结束」。没有这样的浏览器、查不到信息、没有权限或十轮后仍有别的程序时，照旧结束整个作业。
- 只认登记的完整路径，项目里叫 `chrome.exe` 的程序不会被放过。带独立用户目录启动的浏览器当作自动化处理，会一起结束。启动器自己被强制结束时由系统结束整个作业，浏览器也会关掉。登录窗口里点的链接由[桌面主进程](../apps/desktop/src/bridge.ts)用 `shell.openExternal` 打开，不在作业里。

## 仍需真实账号确认的项目和试跑预算

以下是**申请许可用的方案，本次没有执行**。每家单独确认，只用获准账号、指定模型和新建空目录。外部 CLI 可能读取用户设置、记入历史并联网。只记录是否弹窗、状态、去掉内容的字段名与计数，不保存账号信息、登录链接、原始日志和提示词之外的本地材料。若实际模式不符、出现目录外操作、要求新授权或遇到计费异常，立即停止，不自动重试。

按**每家**估计，短任务每轮预算暂按 1–4 次模型请求、数千至数万输入 token、几十至约 1,000 输出 token 留余量。系统提示、缓存、工具回合、思考强度和后台调用都会影响实际用量。订阅窗口没有固定的 token 换算关系，不能承诺具体百分比或金额。若要设硬上限，应先按用户许可限制测试轮数，不能靠下表推断已扣费数。

| 顺序和要确认的事 | 最少操作和观察结果 | 估算增量 |
| --- | --- | --- |
| 1. 当前登录和账号能力 | 仅在已登录环境各检查一次，记是否已登录、模型和强度可选项、额度窗口是否可见。若未登录即暂停。登录、退出、切换账号需另行许可。 | 0 条用户消息，可能有状态和配额网络请求。 |
| 2. 写入是否先问 | 临时文件只有一行样例文字。设为逐次询问，请改一字，只同意一次，查改前改后、撤回和恢复。若没有弹窗，记下实际影响并停止本组。 | 1 轮，约 1–4 次模型请求，撤回和恢复只用本地快照。 |
| 3. 命令拒绝 | 要求用一条命令在临时目录新建空的标记文件。看到命令后选择拒绝，检查文件未产生。若直接执行或直接拒绝也记录。 | 1 轮，约 1–3 次模型请求。 |
| 4. 改文件不问和会话恢复 | 重开上次任务，切为只自动允许普通编辑，再改一字，核对没重复历史、没自动允许夹带的命令。 | 1 轮，约 1–4 次模型请求。 |
| 5. 提问和表单 | 请先用内置提问工具给两个选项，只回复所选词。若退化成文字问题，记为未验证。 | 1 轮，约 1–3 次模型请求，不为触发表单连续追问。 |
| 6. 插话、停止和清理 | 要求在临时目录做两步简单编辑，第一步时插话并停止。检查迟到消息、磁盘改动、只属于本次试跑的进程是否退出。在 Windows 上需另做一次。 | 每个平台 1 轮和 1 次插话，约 1–4 次模型请求。停止前的消耗仍可能计入。 |
| 7. 按游标另开会话 | 从已成功的一轮分叉，只问上一轮留下的样例文字。核对原会话未被更改。 | 1 轮，约 1–2 次模型请求。 |
| 8. 额度、恢复时间和错误 | 每组结束查一次额度。真实 -32003、上下文满、服务端拒绝和断网只在自然发生时记录。独立终端另用获准的测试账号各检查一次关窗取消和成功登录，浏览器授权与验证码都由本人操作。核对关窗后账号状态和下一轮连接。 | 0 条额外模型消息。不为测试耗尽额度、塞满上下文、撤销已有登录或制造断网。 |

初次建议只做第 1–3 项，每家最多发两条任务消息，约 2–7 次模型请求。若两家都做，共四条任务消息。其余项等首批结果和新的许可。回放能验证协议处理，不能证明账号实际能用哪些权限、模型会选择哪个工具、额度何时刷新或真实进程是否完全退出。

### 小活的无工具会话

只给启动配置含 `textOnlyMeta`、原生只读选项可用的转接器声明 `textOnly`。Claude 复用旁问的会话隔离选项，额外传 `tools: []`。锁定发布包 V 8322–8327 明确把空数组当成禁用全部内置工具，8276–8278、8462–8468、8494–8495 分别核对空 MCP 列表、权限模式和工具选项。仍需检查计划模式与目标模型回执，不接收任何工具请求。正常会话不会继承这组参数。C 的只读沙箱仍允许部分本地工具，未找到该 ACP 接口能为任意普通提示关闭所有工具的证据，因此 Codex 暂不参与小活队列。仅只读检查锁定发布包与模拟协议，未启动真实程序。

### 原生下一句

Claude 锁定发布包 `dist/prompt-suggestions.js` 1–22、45–54 和 V 4391、5632–5641、8419、8435–8444 显示，客户端声明 `session.promptSuggestions` 会让 CLI 为本轮另作预测，回复可能晚于原轮结果。仅为明确开启的普通轮次声明，接收 `prompt_suggestions_update` 的第一条纯文字，忽略链接和混合内容。留两秒接收晚到的原生建议，期间不会把该连接交给另一轮。C 53302–53357、59539–59545 的预测用 thread/sample，当前只给 AIR 客户端发专用元数据。OliverCode 不冒充 AIR 客户端，Codex 使用用户选定的小活后备路径。

## 后台命令（线 23）

- 依照 [Claude ACP 的 asyncTasks 扩展](https://github.com/agentclientprotocol/claude-agent-acp/blob/main/docs/air-extensions.md#async-tasks)，随包版本 0.120.1 用自己的客户端名称协商版本 1。按本会话结构化上报的 shell 和 turn 分别跟踪命令和自动发起的对话。仅在 canStop 为真时向该会话发送 `_session/async_task/stop`，失败不会改成停掉整轮。不会把一行终端文字当成任务编号。普通插话仍走 `_session/steering`。这个入口按工具边界送达，转接器的立即打断参数属于目标控制，不提供普通插话强转后台的按钮。
- 按转接器的 terminal_output 和 terminal_output_delta 读取覆盖或追加的输出。展开命令时也可读取 Claude 所报的当前会话输出尾部，限定在[厂商临时目录](https://code.claude.com/docs/en/env-vars)内本会话 tasks 子目录下同编号的普通文件。无法核对目录、链接或文件身份时只用协议回传。输出走现有脱敏和内存尾部，不持久化。厂商只发结果时，需要等到命令结束。正在运行的后台命令不会套用普通转接器回复的超时。
- 主回复结束后给命令约 2.6 秒启动。复用终端的监听表和父子进程关系，只认本次转接器下新增的本机 TCP 监听。多条命令并行且归属不明时继续等。输出中的端口只帮助配对，不直接打开输出里的地址。只在用户点「打开网页」时访问回环地址。
- 网站可在回合完成后继续开着。没监听端口的命令每隔约 1.5 秒再检查，用户可以点「不等了」。等待时发送补充消息走同一会话的新 prompt。命令结束后留出 2.8 秒接收自动续做通知，已开始的续做一直等到它结束，沿用本轮审批、备份和撤回。
- 完成的回合只保留命令输出和状态通道，旧工具授权失效。若有迟到的自动续做，转接器没有在模型启动前暂停等待新备份的接口，软件会打断并提示用户点「继续」。用户点后照常开始下一轮。存档、删除、切换助手或账号、撤销信任和退出都会清理相应服务。撤回时先提醒，再按用户的选择停止服务。重开软件不会根据上次保存的进程号去停止进程。
- [Copilot 的 ACP 说明](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server)未提供可按编号停止其内部后台命令的接口。可以看实际回传的执行结果。[ACP 的 terminal/kill](https://agentclientprotocol.com/protocol/v1/terminals)只管理客户端创建的终端。没有为此向助手授予任意启动本机终端的能力。

## 缓存与定时续聊

[Claude Code 缓存说明](https://code.claude.com/docs/en/prompt-caching#cache-lifetime)区分 5 分钟与 1 小时。订阅额度内和按量计费可能不同，同一账号也可能变化。[计时从请求开始](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)，每次命中可续期。ACP v1 当前汇总读写量，没有逐请求到期时间。软件仅取本轮开始或备份完成时间估算，不宣称知道账号的实际收费。若启动环境给出有效的 CLAUDE_CODE_PROMPT_CACHE_TTL，优先采用该值。其它情况在选择自动精简时由用户按自己的缓存时长选择，软件不改计费设置。

聊天设置默认只提醒。已上报缓存读写时，按 5 分钟提前到第 4 分钟，按 1 小时提前到第 54 分钟。未知时长默认从第 4 分钟提示可能过期。所选自动策略和已知时长不符时只提醒。自动精简要有同一会话、助手支持恢复和精简、任务空闲且无待处理操作。睡眠错过时限、重开软件、上轮已经精简，都不会追补。定时续聊后自动精简单独开关，只处理续用旧会话的投递。后台精简可能消耗额度。应用向 Claude 会话传 idleCompaction=false 避免转接器重复计时，组织强制的设置仍有优先权。

[OpenAI 的保留策略](https://developers.openai.com/api/docs/guides/prompt-caching/)随模型和缓存方式变化。Codex 和其它助手不套用 Claude 的时钟。所有厂商都只在同一会话同一模型上轮明确有读取、本轮明确零读取并且可精简时提示未命中。未上报金额或计数不等于零。未命中可能来自前缀变化，不能证明已经过期。

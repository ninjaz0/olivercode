# 引擎接入和测试

## 运行

使用 Node.js 24.24.0、pnpm 10.34.10 和可执行的 Git。工作区直接运行可擦除类型的 TypeScript。引擎使用 Node 自带的 SQLite，桌面进程的封装留给后续接入。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
pnpm --filter @olivercode/ui build
pnpm dev:cli
```

测试和演示都在系统临时目录内创建独立项目、数据库、脚本和快照，结束后清理。演示只注册假转接器，自动回答脚本里预设的同意请求和问题。默认权限为 `ask`，需要用户逐次决定。演示程序用系统路径找到 Git，也可以直接用 `node apps/dev-cli/src/index.ts <Git绝对路径>` 指定。

## 界面从哪里开始

[contracts 入口](../packages/contracts/src/index.ts)导出同名的 Zod 校验器和 TypeScript 类型。接入方只需实现或使用 `EnginePort`。传输层只交换 JSON，所有文件路径、消息和工具说明都当作普通文本展示。调用方负责把异常映射成用户看得懂的提示。

- `request(message)` 接收 `Command` 或 `Query`，返回 `Response`。每次新操作分配唯一 `commandId`，传输重试沿用原值。重复请求得到原操作的最新回执，同一编号搭配不同内容会报 `command_id_reused`。
- `subscribe(listener)` 在数据库提交后推送 `EngineEvent`，返回取消订阅函数。事件按同一数据库的 `seq` 排序。重新连接时先订阅并缓冲，再用 `{type:"events", after:lastSeq, limit:500}` 取严格大于上次序号的事件。逐页拉取，合并缓冲中的事件，按序号去重。每页最多 1000 条。若 `resetRequired` 为真，清空本地旧投影，记录本次返回的 `latestSeq`，重新读取任务、对话、项目和代理状态，再合并此序号以后的事件。
- `task`、`turn` 和 `entry` 事件都是对应记录的完整新值，按各自的 ID 覆盖。分段文字各有一个 `entryId`，同一工具、同意请求或提问的后续状态沿用原 ID。也可查询 `tasks` 和 `conversation` 取得当前记录。
- `project` 查询信任与恢复状态。由用户明确同意后发 `trust`。信任按真实路径记录，子目录需单独信任。首次启动和后续恢复都会检查路径。引擎的数据目录和项目目录要彼此独立。
- `agents` 只读取已知状态。未探测时 `installed` 为 `null`。`inspect`、`login`、`logout` 和 `refresh_quota` 可省略 `projectDir`。引擎会在数据目录下为每次请求创建空目录，结束后移除。若明确指定文件夹，仍需先信任。四种操作共用单独的队列，默认上限为 2。只保存登录状态和可选方法，不保存 ACP 返回的账号资料。用户添加的 AI 可带 `AgentStatus.name`。收到 `agent_removed` 后把对应 AI 从可用列表中移除，保留历史对话。
- 关闭登录页时发送 `cancel_login`，用新的 `commandId`，把原 `login` 的命令号放在 `loginCommandId`。等待中和排队中的登录都能取消。原登录回执为 `failed`，错误码为 `cancelled`，已保存的登录状态保持不变。已成功的登录保留成功结果，取消不会触发 `logout`。原命令已结束或找不到时，取消仍返回 `done`。目标是其他类型的命令时，取消返回 `failed` 和 `not_login_command`。软件退出时自动中断未完成的登录和探测。
- `create` 由调用方分配 `taskId`，同时开始第一轮。`send` 开下一轮，`continue` 由用户主动恢复中断、停止、失败、需登录或额度耗尽的任务。`steer` 只对支持插话的进行中任务开放。`fork` 需要代理支持分叉和具体游标的 `canFork`，并分配 `newTaskId`。
- 任务的 `title` 默认取首句，最多 80 个 Unicode 码点。`rename`、`pin`、`mark_read` 分别传入 `title`、`pinned`、`unread`。等待用户和任务结束时会标成未读。对已经停止或结束的任务发 `delete` 会移除任务、对话和独占的快照，保留工作目录文件和命令去重记录。收到 `task_deleted` 时移除该任务。
- 按 `configOptions` 的 `category` 展示转接器实际提供的设置，支持布尔项和分组选项。`create`、`send` 和 `set_config` 的 `settings` 用选项 ID 作键，值为选项值或布尔值。若支持会话前查询，创建会话时传入设置，否则在会话建立后、首条消息发出前设置。进行中的任务立即提交更改，空闲任务在下一轮应用。未提供的选项返回 `unsupported_config`。
- `create`、`send` 和 `steer` 可带 `attachments`。图片提供 `type: "image"`、`mimeType`、Base64 的 `data`，缺少图片能力时返回 `unsupported_image`。文件传 `type: "file"` 和 `path`，相对路径以工作目录为准。按 [ACP v1 初始化约定](https://agentclientprotocol.com/protocol/v1/initialization)发送 `resource_link`，不读取文件或嵌入文件内容。
- 只对 `pending` 的条目发 `approve` 或 `answer`。同意前展示 `toolKind`、`command`、`paths`、`diffs` 和 `rawInput`。原始输入只保留前 16,384 个 UTF-16 码元，`rawInputTruncated` 表示截断。若 `detailsMissing` 为真，请明确提示缺少操作细节。缺少有效原始输入时，执行操作需要命令，编辑需要 diff，删除或移动需要路径。仅提供位置无法说明要执行的命令或改动内容。同意请求原样展示 `options`，回传选中的 `optionId`。表单按 `question.schema` 呈现，`answer:null` 表示拒答。普通回答会保存进对话，标有密码格式或明确秘密标记的字段会使整张表单直接拒答。停止时取消尚未答复的请求。
- 对话中的 `plan`、`usage` 以及轮次上的 `steps`、`usage` 提供进度、上下文用量和费用。新工具和轮次有 `startedAt`，结束或取消会写 `endedAt`。排队中的轮次暂用入队时间，实际调度时更新。
- 步骤首次进入进行中时记下 `startedAt`，完成时记下 `endedAt`。直接完成的步骤只有结束时间，停止或失败时尚在进行的步骤没有结束时间。同一轮、同一份计划更新时先核对原位置和文字。位置改变后，只有文字在前后两份里都唯一才沿用时间。
- 未知额度显示「未知」。已知额度是多个池和计量窗口的完整快照，可选值缺失时不推算百分比。任务的 `resetsAt` 是带时区的时间字符串，其他时间均为 Unix 毫秒。默认等待用户继续，始终不会自动切换账号。

## 先给方案、目标和分开的对话

以下行为参考了 T3 的做法，没有复制代码。对照版本为 T3 Code（MIT）`1f00ab81`，重点是 Codex 和 Claude 的会话恢复、目标轮次、退出计划和旁问逻辑。OliverCode 需要在所有转接器上统一限制自动轮数、保留逐轮撤回，所以由引擎调度下一轮。

`create` 可传 `mode`、`goal`、`report`、`batchId`、`scheduleId`。后两个标记留在原任务。按现有合同，`send` 只接受本轮的 `mode`、`report`，改目标另用 `set_goal`。普通新消息默认 `do` 和正常提醒，手动 `continue` 沿用被打断那轮的模式和提醒规则。旧任务和导入记录按原文件夹、普通轮次读取，没有目标或待确认方案。新增的控制记录沿用 SQLite 的 `records` 表，不增加数据库升级步骤。

### 先给方案

- 仅当 `capabilities.plan` 可用时显示入口。新建、恢复、加载、分叉都重新提交并核对[启动配置映射](adapters.md#三种会话模式)。没有映射、缺少能力或无法核对受限模式，报 `unsupported`。普通模式核对失败报 `unsupported_config`。可能在入队前拒绝，也可能在实际握手后通过失败回执和 `task.reason` 报告。带模板文件的 `seedId` 会改动目录，不能和计划模式一起启动。
- 计划和旁问都只把可辨认的读取、搜索或网页请求交给人，限定单次决定。执行命令、写入、提权和不能确定内容的请求一律拒绝或取消，直接记录最终状态，不短暂显示同意按钮。即使原任务设为全自动也一样。对转接器专用的实施请求，先保存方案，再选它的拒绝项，不进入普通同意流程。拒绝 Claude 的 ExitPlanMode 后仍可能留在计划模式，绝不据此推断已经可以动手。
- 单独的方案优先，缺少时合并最后一段回答。正常结束且快照没有文件变化才把 `plan` 记录的编号写进 `task.planReady`。此时任务为 `completed`，列表算「等你」，退出时不用当作正在运行。草稿在失败或停止后仍可查看。检查到文件变化会报 `plan_changed_files`，由用户决定是否撤回。
- `accept_plan` 要带当前的 `entryId`。默认恢复原会话并核对普通模式。传 `newTaskId` 则把同意的方案交给全新会话，保留原任务的对话，同时清除原任务的待看和未读标记。两种做法都把使用记录、新轮与回执一起提交，原方案即使在重启或删除新任务后也只能同意一次。新命令重复同意报 `stale_plan`。未同意的卡片可用 `dismiss_plan` 收起。发新消息、换 AI、清空上下文和从某条消息重来也清掉待看标记。

### 目标和没事不提醒

- T3 依赖厂商的原生目标，会产生由厂商自行启动的轮次，需要另外处理认领、停止和重连。这里从转接器公布的命令及旧任务中移除 `goal`、`plan`，也清除旧设置里的原生模式项。以 `/goal` 或 `/plan` 命令开头的发言、插话、排队和修改队列会报 `unsupported`，包括大小写和斜线后的空白。请走引擎的目标和方案入口。
- 建任务时先做用户那一轮。之后每个目标轮次单独入队、拍前后快照、记对话与回执，可分别撤回。`turn.goalRound` 从 1 开始，`task.goal.round` 只计已完成的目标轮次。达到目标记 `met`。到达上限记 `limit`（默认 10，可设 1 到 50）。连续两个目标轮次在快照范围内都没有改动记 `stuck`。同时到达上限时优先记 `limit`。
- `set_goal` 替换目标，传 `null` 移除。空闲时可直接启动，当前轮还没结束则等它做完。即使新旧文字相同，上一轮的结论也不能替新目标作答。`pause_goal` 暂停时允许已经开始的轮次收尾，取消仅排队的目标轮次。要立即停止用 `stop`。恢复暂停目标沿用已用轮数，明确恢复 `limit` 或 `stuck` 才重新计数。清空上下文清除目标，切换 AI 和重来会暂停。
- 用户消息先送。每轮结束后重新检查任务、轮次、队列、目标和文件夹状态。等同意或等回答期间不启动下一轮。被拒绝、失败、停止、缺少登录、用完额度、转入计划、收好或存档都会暂停。重启时即使刚好在两轮之间也暂停，已经排队或运行的轮次记为中断，绝不重发。带目标的任务和旁问不参加额度恢复后的自动继续。
- [结束标记](../packages/engine/src/signals.ts)由固定格式、本轮独立的 128 位随机识别码和结果组成。提示只给出拼法和本轮识别码。只认成功轮次中唯一一条完整回答，要求整条都是标记。用户输入、工具或文件内容、思考、旧轮的识别码、带引号或说明的举例均不能作为结论。流式片段在写对话、发布事件和索引前暂存可能构成标记的末尾，剔除完整标记。这个约定不能证明 AI 自己对目标的判断正确。
- `report: "if_needed"` 收到明确的安静标记，或像 T3 一样成功但没有任何回答和方案时，设置本轮和任务的 `nothingToReport`，不标未读。其他情况按有事处理，失败不静默。目标运行中的中间结果也不标未读。

### 旁边问

`ask_side` 用 `newTaskId` 建独立只读会话，`sideOf` 指回原任务。需要 `capabilities.readOnly`，两个内置转接器都支持。Claude 使用原生计划模式，另外限制可用工具、设置来源和钩子。若仍交出方案，正文按普通回答显示。首轮未完成也能问，按下节的历史规则取当时已有的摘要，另附用户的 `quote` 并注明来源。只继承模型和普通设置，权限固定逐次询问。可继续发问，不能再开旁问、目标或分叉。

旁问另有两个并发名额，第三个只等只读名额。它不拍快照、不持有文件夹写锁、不复用主任务进程、不更新公共 AI 状态、额度提醒或项目使用时间。读到的文件可能正在由主任务修改。冷启动的 `tasks` 和实时事件保留旁问供界面按 `sideOf` 归入 `sides`。普通列表、计数、搜索、未读和通知都排除它们。

原任务存档时一起存档，排队的旁问取消，正在运行的允许收尾。取消存档时只恢复当初跟随原任务存档的旁问。清空或切换原任务的 AI 保留已有旁问及其原会话，后续追问不会自动附上原任务的新内容。删除原任务先停旁问，再把全部关联对话和回执一起清理。

### 另开一份对话和历史摘要

`branch` 复制到 `entryId` 为止，省略时取已有全部对话。新任务标记 `forkedFrom`，保留可见发言、方案正文和分隔线，使用新的记录编号。附件、工具授权、快照、文件改动和撤回记录都留给原任务。建好后保持空闲，用户写下一句才连接转接器。

有精确对应整条回答末尾的可分叉游标，且没有附件、切换或清空等冲突时，首轮才请求原生分叉。缺少游标、不能分叉或游标已失效则新开会话带历史。模式验证失败不会降级发送。新会话的上下文明示为历史，保留最早要求、最近五轮（含被打断时已有的回答）、文件和进度、最近四条命令的程序名和状态。省略命令参数、思考、过期的被撤回内容和清空分隔线以前的记录。只裁剪历史，用户新写的话保持完整。

## 消息大小

引擎在入队或插话前校验。定时任务和工具箱准备的正文也经同一入口。恢复旧队列、接受方案或继续旧轮次时会复查。上限可以取到，超过时整条拒绝，不截短。

| 内容 | 上限 | 错误码 |
| --- | --- | --- |
| 消息正文或目标文字 | 每项 120,000 个 Unicode 码点 | `message_too_long` |
| 附件，含图片和文件引用 | 每条 100 个 | `too_many_attachments` |
| 单张图片 | 10 MiB | `image_too_large` |
| 所有图片 | 每条合计 80 MiB | `images_too_large` |

图片按 Base64 解码后的字节数计。系统附加的历史摘要、目标核对说明和结束规则不挤占用户正文额度。文件引用只传路径，工具模板文件按原有的文件安装限制处理。

## 草稿和长对话

- `draft` 是引擎的本机读写请求。`taskId` 和 `key` 一起标识位置，省略 `write` 读取。写入必须带上读到的 `revision`，初值为 0。冲突返回 `conflict` 和最新修订号，当前窗口保留自己的文字，禁止用新修订号直接覆盖。清空也会递增修订号。自动保存按 220 毫秒合并，主进程正常退出前等待图片准备和写入，失败时可取消退出。
- 草稿正文、先放着的内容、旁问、行意见和看过的文件版本都存入 SQLite。新图用独立编号传一次，草稿只记录引用，图片写入数据目录下的 `draft-images`。先写文件再提交事务，确认替换后回收无引用文件，启动和删除时再清理遗留文件。草稿请求不进入命令历史或广播。重开应用后，外部绝对路径仍受本窗口的选取授权约束。
- 第 7 版增加按任务查找提问、待处理请求、流式消息片段和搜索内容的索引。`conversation` 省略 `page` 仍返回完整对话。任务页初次传 `page.limit=60`，按条目编号请求 `before`、`after`、`around`、`previous`、`next` 或 `last`。正文默认预算为 512 KiB，单个超大条目可以独占一页。`page.older` 和 `page.newer` 表示两端还有记录。首屏以外仍需处理的审批、提问和方案额外放在 `page.pinned`。
- `find` 返回条目编号和命中次数。搜索时把同一条回答的分片连起来匹配，再映射到实际命中的起始片段。`reply` 只读取指定任务的回答，供复制完整内容使用。
- `output` 按任务、轮次、工具调用编号读取命令输出。传上次的 `revision` 可省去相同文本。只保留最近更新的 64 个调用，每个最多 32,768 个 UTF-16 码元。界面展开时读取，运行中每 180 毫秒再查，状态改变时补读，收起或切换任务即停止。转接器没有输出时只展示已有详情。
- 问题附件使用可选的 ACP 扩展。在表单提问的 `_meta["olivercode/attachments"]` 里分别声明 `files` 或 `images`，并且会话支持该类输入，界面才显示对应入口。答复的同名字段携带资源链接或图片块。未声明时附加文件会被拒绝，问题继续等待回答。此扩展只用假转接器验证过。

在本机启动 `pnpm dev:ui` 后，可用 `node apps/desktop/e2e/conversation.mjs 端口号 chrome` 测试假数据。脚本会打印万条对话加载后首行出现再过两帧的时间，检查翻页、切换任务、1 MiB 回答末尾查找、回到最新及每秒 200 个片段。引擎首屏耗时由 `packages/engine/test/pages.test.ts` 单独记录。

## 列表、排队与权限

- `tasks` 返回列表所需的短信息。`waitingFor` 只在前面有同目录或嵌套目录的任务时出现。`progress.current` 从 1 开始，`pending` 是第一个待答复的问题或同意标题。这个同意请求缺少具体内容时，`pendingUnclear` 对执行命令给出 `command`，对其他操作给出 `action`。轮前备份开始时，`task` 事件带有 `backingUp: true`。拍完后清除标记，`turn` 事件里的 `backedUpAt` 记录备份入库的时间。备份失败或中止时清除标记。旧轮次可能没有这个时间，轮末快照和重启补拍均不会填入或更新它。`startedAt`、`endedAt` 和 `summary` 对应当前轮。撤回后统计仍保留的文件和行数。`conversation.queue` 是按入队顺序保存的完整队列，收到 `queue` 事件时整体替换。
- `enqueue` 的 `queueId` 在该任务队列内唯一。`next_step` 等一次工具完成或计划完成步数增加后插话。不能插话或没遇到下一步时，在本轮正常结束后另发一轮。`next_turn` 始终等本轮正常结束，`interrupt` 明确停止当前轮再发。传入的 `targetTurnId` 已过期时拒绝入队，避免打断其他轮次。旧调用方的 `now` 和 `send_queued` 优先插话，无法插话时先停旧轮，等快照完成再另发。任务空闲时可直接开始新一轮。`edit_queued` 省略附件会保留原附件，传空数组清除。`remove_queued` 移除一项。正在发送的一项拒绝编辑或删除。
- 用户停止、运行失败、额度耗尽、重启和切换会话都会暂停剩余消息。编辑暂停项不会重新发送，需明确调用 `send_queued`。插话前先持久化暂停标志，收到成功答复才出队。若中途断开，`uncertain` 提醒用户核对是否送达。后面的消息不能越过暂停项。等同意、等回答的任务不参加正常退出后的自动继续。
- `create.permission` 和 `set_permission` 控制转接器实际交给引擎的同意请求。`ask` 逐次询问。`edit` 只允许明确的纯文本编辑，逐一检查位置、diff、原始输入里的文件名及已存在的祖先目录。遇到命令、未知字段、截断、缺少详情、硬链接或任何符号链接时交给用户确认。同一工具之前出现过命令、删除、改名或无法核对的文件变更时，后续只写 edit 的补充消息也要询问。`all` 对各种工具选用转接器提供的 `allow_once`。没有单次允许选项时仍询问，避免给后续会话留下永久授权。自动选择保留原选项并写 `automatic: true`。调档会重新检查未决请求，已答复或已停止的请求不再处理。
- `auto` 需要先 `inspect` 或从已启动的会话确认 `capabilities.autoReview`。实现使用 [ACP v1 扩展机制](https://agentclientprotocol.com/protocol/v1/extensibility)。转接器在初始化结果的 `_meta.olivercode.autoReview` 显式声明 `true` 后，引擎才会调用 `_olivercode/review_permission`，携带会话、工具编号及选项。这里只采纳原选项中的单次同意或单次拒绝。审查未返回决定、超时或结果无效时仍询问用户。这是 OliverCode 的可选扩展，仅用假转接器验证过。
- `switch_agent` 先停当前轮，在原任务记录 `agent_changed`，重置权限为 `ask`。若原来的档位不是 `ask`，分隔线还会带 `permissionReset: true`。界面可据此说明新的 AI 将逐次询问。下一句话使用新会话。历史记录明确标注来源，保留最早要求、最近五轮文字、改动文件和上次进度，合计约 12,000 个 UTF-16 码元。省略思考、附件内容和已撤回轮次的过时说明。`clear_context` 保留可见对话，在新会话中排除分隔线之前的记录。
- 转接器用 [ACP 的可用命令通知](https://agentclientprotocol.com/protocol/v1/slash-commands)更新 `task.commands`。同一会话明确公布 `compact` 后，`compact` 命令才可以发送 `/compact`。这会正常排队、询问权限、拍摄快照，完成后写 `context_compacted`。通过 `receipt` 事件跟踪最终状态。

### 改文件仍需询问的范围

`edit` 会检查工作目录、所有原始路径和解析后的每一段目录名，包括还不存在的路径。比较时处理大小写、Unicode 兼容形式、组合标记、不可见字符和点号变体。无法确定指向的短文件名继续询问。只要任一路径涉及项目规则、代理配置、钩子、编辑器启动设置、环境或 Git 控制文件，整次请求都交给用户。切换到 `all` 时仍按原来的单次允许规则处理。

[受保护名称](../packages/engine/src/protected-paths.ts)不依赖当前选择的 AI。名单参考 [Codex 项目指令](https://developers.openai.com/codex/guides/agents-md/)、[Claude Code 项目设置](https://code.claude.com/docs/en/settings)、[Gemini CLI 配置](https://geminicli.com/docs/reference/configuration/)、[Antigravity 自定义项](https://antigravity.google/docs/customization-discovery/)、[CodeBuddy 项目目录](https://www.codebuddy.ai/docs/cli/codebuddy-dir)、[TRAE 规则](https://docs.trae.cn/ide_rules?_lang=zh)、[Cursor 规则](https://cursor.com/docs/rules)、[VS Code 钩子](https://code.visualstudio.com/docs/agent-customization/hooks)、[Kiro 钩子](https://kiro.dev/docs/hooks/management/)和 [OpenCode 配置](https://opencode.ai/docs/config/)。转接器可以使用自定义文件名。新增约定时需同步更新名单和测试。

## 项目、提醒与搜索

- `projects`、`groups` 返回全部项目和分组。`save_project` 保存置顶状态和常用操作，命令文本仅作记录。`untrust` 会关闭空闲连接，活动、排队或恢复中的项目需先处理完毕。`save_group` 新建或改名，`set_group` 的 `groupId: null` 解除归属，`delete_group` 同步清除任务上的引用。
- `set_box` 可设为 `active`、`snoozed`、`settled`、`archived`。存档前要先停止任务，存档后拒绝新消息。`snoozed` 可指定 `wakeAt` 或 `wakeOnQuota`，到点或收到可用额度后回到活动列表并标为未读。启动时补处理已错过的时间。提醒本身不会发出消息。`wakeReason` 记录到时（`time`）、额度恢复（`quota`）或提前叫醒的原因。等同意（`awaiting_approval`）、等回答（`awaiting_answer`）、要登录（`login_required`）、失败（`failed`）和新一轮入队（`new_turn`）都会立即回到活动列表并取消旧定时。手动重新放入「稍后」清掉原因，记住当前那张卡的编号，重复更新同一张卡不会再次叫醒。
- `set_auto_resume` 控制单个任务。接入方可将全局设置作为 `EngineOptions.autoResumeQuota` 传入，类型为布尔值或同步取值函数，默认关闭。额度耗尽并到达 `resetsAt` 时，先在 SQLite 认领一次检查，再在独立空目录查询额度。只有各池和各窗口都有可用证据且没有相反证据，才会在原任务继续一次。检查失败、未知额度、项目失信、仍无余额或自动继续又耗尽时等待用户操作。检查期间的 `stop` 会阻止本轮自动继续。用户主动恢复后，旧检查的迟到结果不会触发第二轮。
- `search` 对标题、目标、对话文字、方案正文、工具和请求标题做子串匹配。共用消息编号的同轮文字片段可以跨片段检索。返回按时间倒序的摘要，默认 50 条，最多 200 条。`storage` 统计 SQLite 主文件、WAL、共享内存文件和私有快照目录的文件字节数，并返回最早快照清单的修改时间。
- `folderMissing` 和 `project.missing` 在启动和运行前更新。请先让用户信任新位置，再发 `relocate`。`scope` 可选 `task` 或 `folder`。引擎从私有库导入相应任务引用的快照和撤回备份，成功后才切换路径、恢复默认权限并标记下轮重建会话。用户的实际文件由用户自行搬迁，原路径可以已离线。目标内容不一致时撤回仍要处理冲突。迁移失败回执为 `relocation_failed`，原任务路径保持不变。

## 旧工具步骤

设置 `keepStepsDays` 可选 0（默认关闭）、30 或 90。启用后，在启动、修改天数、每天和手动 `cleanup` 时检查。按工具结束时间（缺少时取记录时间）判断，只处理早于保留期且所属任务已停止的步骤。排队、正在执行、等待同意和等待回答的任务都跳过。文件备份保留期另算。

清理仅对 `entry.kind === "tool"` 生效。去掉原始参数、完整命令和差异正文，保留标题、状态、时间、路径，设 `trimmed: true`。原先每段差异的 `diffLines` 记录路径和前后正文的总行数（`oldLines` 缺失表示旧文本未知，`newLines` 为新文本行数）。末行无换行也算一行，空文本为零行。界面可以显示「旧的输出清掉了」。对话、方案、同意、用量、搜索文字和撤回快照保持原样。

按记录顺序每次最多读 16 条，批次之间让出执行时间。工具记录按原编号通知界面，再按原序号清掉事件回放里的旧内容。中断后下次清理会补做，关闭设置会停止后续批次。SQLite 会复用空闲页，数据库文件不一定立即变小。

## 引擎和接入层

[openEngine](../packages/engine/src/index.ts) 接收独立的 `dataDir`、绝对 `gitPath`、按 ID 登记的 `agents`，可选 `concurrency`、`probeConcurrency`、`maxFileBytes`、`idleTimeoutMs`、`eventLimit` 和 `snapshotRetentionDays`。同一个数据目录应由一个引擎实例管理。默认最多同时运行三个互不重叠的项目。保留单独的 `workDir`，当前等于 `projectDir`。关闭窗口只取消订阅，完全退出时等待 `close()`。默认 `idleTimeoutMs=0`，每轮结束时关闭转接器。正值允许完成的同一任务在指定毫秒内复用连接。停止、失败、退出、文件撤回或切换工作任务时舍弃相应连接。

对现有目录，先用原生 `realpath` 解析链接和 Windows 短文件名，再统一盘符、分隔符和大小写。信任、排队和快照按同一规则识别目录。已登记的路径保留原来的值，防止原处被换成链接后把信任转给新目标。同步检查使用 [realpathSync.native](https://github.com/nodejs/node/blob/v24.24.0/lib/fs.js#L2765-L2771)，对应[异步实现](https://github.com/nodejs/node/blob/v24.24.0/lib/internal/fs/promises.js#L1790-L1797)。

[SQLite 存储](../packages/engine/src/store.ts) 通过 `Store` 接口与任务逻辑隔开。升级使用 `PRAGMA user_version` 和顺序迁移。任务、轮次、执行计划、命令回执和事件在同一事务写入。进入运行状态的事务提交后，才拍快照并创建子进程。重启将未结束和仍在排队的任务标记为被中断，关闭遗留的工具和请求，不重放操作。数据库版本为 5，升级时补齐旧记录的默认字段和起止时间，重建不含附件的检索表。默认只保留最近 10,000 条事件。删除任务会裁掉覆盖该任务的事件前缀，避免留存已删除的对话。启动和 `cleanup` 命令会清理早于保留期的无引用快照，默认 30 天。仍被轮次、撤回备份或待恢复日志使用的快照受保护。删除任务会在同一事务内记录待释放的快照编号和成功回执。项目目录已删除、改名或离线时，启动或下次 `cleanup` 会直接从独立 Git 库清理已释放的快照，无需接回原盘或等满保留期。清理失败时保留编号供重试。

[统一接口](../packages/agents/src/port.ts)只描述能力和事件。[ACP 实现](../packages/agents/src/acp.ts)使用官方 SDK 的 `/unstable` 导出访问 v1 草案，握手明确要求协议 1。对照[初始化](https://agentclientprotocol.com/protocol/v1/initialization)、[额度草案](https://agentclientprotocol.com/rfds/quotas-and-limits)、[会话游标](https://agentclientprotocol.com/rfds/session-cursors)和[插话示例](https://github.com/agentclientprotocol/claude-agent-acp/blob/main/examples/steering.ts)。没有声明支持的扩展不会调用。

握手、创建、加载、恢复和分叉会话的每次请求默认等 90 秒。超时返回 `startup_timeout`，与未安装的 `not_installed` 和异常退出的 `agent_failed` 分开。启动期间可立即停止。登录默认等 10 分钟，超时返回 `timeout`。额度、登录状态和会话选项各等 15 秒，超时后保留未知状态并继续任务。转接器启动配置中的 `requestMs` 可覆盖这些默认时限，发消息本身没有时限。

[标准输入输出](../packages/agents/src/transport.ts)按顺序交付坏行或断开前已收齐的消息。停止时，以收到完整一行的时间为界。先处理界线前的消息，取消未答复的请求，再发出协议取消通知。界线后的内容不会写入对话，仍会接收取消结果。停止和断开后的等待均有上限，默认 1.5 秒。超时后按进程组或 Windows 的指定 PID 进程树清理。

[两份启动配置](../packages/agents/src/config.ts)固定转接器版本并声明 CLI 最低版本。安装服务负责提供可信的绝对启动路径并另验 CLI 最低版本。批处理路径和参数拒绝百分号、换行和 NUL，用户消息只通过标准输入传递。Codex 使用 ACP 声明的 ChatGPT 浏览器登录。Claude 等程序使用[独立登录终端](adapters.md#6-登录取消和存储)。URL 提问尚未接入。退出后重新查询状态，其他登录来源可能仍有效。登录程序结束后，由登录窗口发一次 `inspect`，释放空闲的旧连接。正在进行的任务先完成当前轮，再由新连接恢复会话。普通额度查询不会替换这些连接。

普通轮次中，内置 Codex 以 `read-only`、Claude 以 `default` 协商权限。模式映射中的原生选项不会开放给普通设置。两家都可能在 CLI 内部放行或拒绝操作，无法保证所有行为都先问客户端。用户手选会话授权或持久规则时，切回 `ask` 不会自动撤销该授权。

优先用 `session/resume` 恢复本地已有对话，仅在只支持 `session/load` 时加载历史。请求取消错误 -32800 与停止原因 cancelled 都会收尾为 `stopped`。声明额度能力且返回 -32003 时进入额度耗尽状态。目标轮次还会在发话前检查已知的额度窗口。临时限流、上下文满等失败在 `task.reason` 中细分，未知错误不存原始诊断文本。

[转接器核对表](adapters.md)列出两个锁定版本的源码位置、授权范围、登录限制及建议试跑预算。运行 `node --test packages/engine/test/adapters.test.ts` 可单独用合成消息检查两家流程，只启动假转接器。

### 主程序内部入口

下列方法仅在 `openEngine()` 返回的对象上提供。界面仍然只拿到 `EnginePort`，不要经 IPC 透传整份对象。

- 将 `engine.importConversation` 直接传给安装服务的 [importConversation](../packages/setup/src/history.ts)。一次事务写入已完成的任务、按用户消息划分的轮次、原时间的对话和检索内容。标题取第一条用户消息的首句，没有用户消息时用首条消息。按 `sourceId` 去重，返回 `imported` 或 `duplicate`。任务删除后仍保留去重标记，防止再次扫描把它自动带回来。
- 导入不授予信任，不改动用户原有的信任决定，不启动 AI，不复制外部会话编号和文件备份。找不到原目录时标记 `folderMissing`，可以之后重新定位。用户主动发送新消息时，仍须通过信任检查，然后以带历史说明的新会话开始。
- `await engine.updateSettings({ maxFileMegabytes, keepBackupsDays, agents })` 支持只传变化的项。也可传 `maxFileBytes` 和 `snapshotRetentionDays`，同一项按两种单位传入时必须一致。运行中的一轮沿用原上限，下一轮使用新上限。保留期按启动或下一次 `cleanup` 时的值执行，**0 表示永久保留**。用户明确删除任务时仍会释放该任务独占的快照。
- `agents` 是完整的新转接器工厂映射。已连接的任务可以结束当前轮，已移除或替换的空闲连接会关闭。更新后重查 `agents`。主程序负责保存设置，下次启动再把保存的值传给 `openEngine`。

## 做完和记录改动

AI 本轮的提示请求返回或报错时记录 `turn.agentEndedAt`。任务和轮次的 `endedAt` 同时停止计时，旧数据和没有实际发话的轮次继续读原来的 `endedAt`。需要记录改动时，任务从此时到最终快照收尾带 `recording: true`。界面可显示「正在记录改动」。任务状态和工作目录占用维持到收尾完成，是否能撤回或发送下一句仍按任务状态判断。中断恢复会清掉进行中的标志，保留已经记下的结束时间。

## 副本复制进度

新建任务和另开一份带 `copy` 时，副本开始准备即发出 `snapshot_progress`。兼容旧版的 `phase: "before"` 不变，新增 `progress.copying: true` 表示此时显示「正在复制」，不要显示跳过备份。第一条为零，`files`、`bytes` 是已完成文件的个数和逻辑字节数。文件复制完后，仍显示完整计数，直到副本就绪或准备中止才发 `done: true` 清掉进度。是否可用看 `workspace.state`。之后轮前备份单独计数，不带 `copying`。

## 轮前备份的等待上限

默认等轮前备份完成，最多 10 分钟（能撤回是对用户的承诺，不想等的人随时可以自己跳过。引擎启动参数 `backupTimeoutMs`，单位毫秒）。只有 `task.backingUp` 时能发 `skip_backup`，传 `taskId` 和新的 `commandId`。迟到的请求报 `backup_not_running`，同一命令号重试仍返回原回执。只取消轮前扫描，不取消任务，也不能跳过轮末和恢复快照。用户点停止仍会阻止启动。扫描晚到的结果和进度都不再采用。

- 发给 AI 之前先保存并通知 `turn.noBackup: true`，任务和本轮的 `backupSkipped` 说明原因。手动跳过为 `user`，超时为 `timeout`，因单文件过大且没有任何文件能纳入快照为 `too_large`。能保留部分文件时照常备份，过大项列在 `turn.skipped`，空目录仍正常备份。其他备份错误仍会阻止启动。
- 同一工作目录连续两次因过大或超时未备份，后续 30 分钟内直接说明 `repeated`，不再扫描。原目录和副本分别计数。更改大小上限后重新尝试，手动跳过、成功或中断会打断连计。记录存在原有表里，重启仍生效。
- 缺失快照的轮次不能撤回，跨过它的整段文件重来或任务总差异也报告 `snapshots_unavailable`，避免把这轮变化算到别的轮次。仍可查看和撤回其他有备份的轮次。目标暂停自动继续。跳过备份不改变原生模式与权限，但无法在计划结束时检查文件变化。

## 文件和恢复

[快照库](../packages/snapshots/src/index.ts)按真实工作目录隔离，使用独立的 Git 目录和工作树环境变量。小文件通过 `fast-import` 录入，大文件直接按 Git 松散对象格式压缩并原子写入，`cat-file` 读取对象。避免使用项目索引和检出流程。只读取项目中的忽略规则，排除各级 Git 元数据和默认忽略目录。符号链接保存链接目标，不递归访问目标。默认单文件上限为 16 MiB。

每次仍会枚举文件。只在设备号、文件编号、大小、纳秒级 mtime 和 ctime、模式及链接数都匹配时复用哈希。最近一秒写入的文件、首次读取处于同一时间戳精度区间的文件、符号链接都会重新读取。Windows 通过系统 PowerShell 的 DriveInfo 检查磁盘类型和格式，只在已确认的本地 NTFS 卷上复用缓存。网络盘、探测失败、卷号不匹配、缺少文件编号或有效 ChangeTime 时重新读取。Node.js 24.24.0 随附的 [libuv](https://github.com/nodejs/node/blob/v24.24.0/deps/uv/src/win/fs.c#L1962-L1971) 分别把 ChangeTime 和 CreationTime 映射到 ctime 和 birthtime。内容和元数据均不变时沿用快照编号。首次或后续拍摄均发出 `snapshot_progress`，包含阶段、文件数、字节数、缓存命中数和完成标志。调用 `stop` 可取消启动前的拍摄，结束时的安全快照会继续完成。

1. `changes` 和 `diff` 使用 `taskId`、`turnId`。对比还需传入列表里的相对路径 `path`。文本改动带 `additions` 和 `deletions` 行数。二进制文件省略行数，内容用 Base64，缺少某一侧表示该侧文件不存在。内容一致的删除和新增按改名配对，改名同时改内容可能显示为两项。
2. 展示 `turn.skipped` 和 `changes.skipped`。被忽略、过大、无法读取、路径不安全、硬链接或不支持的特殊文件无法撤回。Windows 无创建链接权限时也报告跳过。空目录、外部请求、安装的软件和目录外的变化不在快照范围内。
3. `undo_preview` 只检查不写入。建议默认勾选 `canUndo && !modified && !undone` 的行。改名按新路径选中，两端一起处理。把勾选的相对路径传入 `undo.paths`，省略时处理所有尚未撤回的改动。执行时先拍备份，重新检查冲突。收到 `conflict` 后先展示 `conflicts`。用户同意覆盖后，换新命令编号，把确认过的相对路径放入 `overwrite`。仍无法安全读取或备份的路径继续报冲突。`redo` 以撤回前的备份和同一组路径恢复，包括当时明确覆盖过的手动改动。连续撤回多批时，`redo` 每次恢复最近一批，`undonePaths`、`undone`、`canRedo` 分别表示已撤回的路径、是否全部撤回和能否再恢复一批。
4. 逐文件用同目录临时文件替换，写入前持久化恢复记录。若中途退出，`project.recoveryPending` 会阻止相关任务。通过 `recover` 的 `finish` 或 `rollback` 完成或回退。遇到恢复期间新增的未知文件内容时停止，保留记录。多文件操作在恢复前可能暂时显示部分结果。
5. 撤回后下一次发消息，优先使用保留轮次末尾可分叉的游标。没有合适游标时新开会话，带上保留的文字。部分撤回会排除该轮可能过时的对话内容，开新会话并提示先检查磁盘文件。
6. 引擎异常退出后，若已拍轮前快照但缺轮末快照，重启时补拍并标记 `mayIncludeUserChanges`。`undo_preview.requiresConfirmation` 会提示调用方。用户确认可能包含自己的改动后，显式传 `confirmMixedChanges: true` 才能撤回。离线目录等再次可用后重开再补拍。转接器单独崩溃时，引擎仍会拍轮末快照。

7. `task_changes` 和 `task_diff` 对比第一轮保留改动前和最后一轮保留改动后的快照，排除已撤回的选择。`rewind` 传目标用户消息的 `entryId`，要求任务已停止或结束。`files: false` 仅移除该条及其后的对话和轮次。`files: true` 会先核对所有涉及的文件，混合改动需 `confirmMixedChanges`，跨轮的手动编辑和最终文件冲突需传 `overwrite`。有未确认的冲突时文件与对话都不变。多轮共用一个恢复日志，写完后才移除对话。收到 `entries_removed` 时重新查询 `conversation` 同步轮次，下一句话会从保留的历史新开会话。

## 接入带文件的工具

`EngineOptions.resolveSeed` 接收 `seedId` 和 `AbortSignal`，返回 `Promise<Seed>`。工具服务提供工具名和每个文件的相对路径、原始字节。函数应响应取消信号。示例使用内存里的文件。

```ts
const resolveSeed: EngineOptions["resolveSeed"] = async (id, signal) => {
  signal.throwIfAborted();
  if (id !== "sample") throw new Error("unknown_seed");
  return {
    name: "整理表格",
    files: [{ path: "模板/说明.txt", data: new TextEncoder().encode("说明") }],
  };
};
```

首轮拍完第一张快照后才读取文件。如果同名或带编号的目录中所有文件、子目录和文件字节完全一致，直接使用该目录。存在多份时选编号最小的。其他情况依次尝试工具名、工具名加空格和 2、3 等，先写项目内临时目录，再整体改名。不会沿着链接查找模板。撤回只清理本次新建且已经为空的目录。用户看到的原文不变，发给 AI 的提示末尾会补上实际相对目录名。

越界、模板内大小写冲突、超过单文件上限、受忽略规则影响或含有 `.gitignore` 时返回 `seed_unavailable`，不启动转接器。

- 将工具箱的 `resolveSeed` 和 `releaseSeed` 传给 `openEngine`。引擎在登记放入或复用成功后释放工具箱临时副本。项目里的文件和撤回备份独立保留。停止、失败或重启后仍可继续安装的模板保留到成功、放弃或删除。多个任务共用一个编号时等最后一个任务释放。
- 释放决定与任务状态在同一事务中入库，提交后才调用 `releaseSeed(seedId)`。释放失败时下次启动或执行 `cleanup` 重试。退出时先关闭引擎，再关闭工具箱。
- 若还要回收工具箱已经准备好、应用却在提交 `create` 前退出的模板，主程序应提供 `listSeeds(): Promise<readonly string[]>`。只列出同一数据目录里可回收的临时模板编号，启动对账结束后再接受新的准备请求。无此入口时，引擎只能回收自己记录过的编号。可参考[工具箱联调测试](../packages/engine/test/seeds-lifecycle.test.ts)。

## 快照实测

使用同一批文件对照本地提交 `43e4024`。每组在新数据目录拍一次，等待 1.2 秒，连续再拍三次，取后三次的中位数。存储列是四次后 `du -sk` 的数据目录占用。磁盘缓存、文件系统和机器负载会影响结果。

| 平台和输入                       |     首次，毫秒 | 未改动，毫秒 |         数据目录，KiB |
| -------------------------------- | -------------: | -----------: | --------------------: |
| macOS，20,000 × 128 字节         |  2,184 → 1,344 |   2,270 → 64 |        11,116 → 6,080 |
| macOS，320 × 4,000,000 字节      | 41,906 → 4,692 |    2,355 → 3 | 1,262,304 → 1,250,668 |
| Linux 容器，20,000 × 128 字节    |  4,183 → 1,052 |   4,093 → 62 |        11,180 → 5,928 |
| Linux 容器，320 × 4,000,000 字节 | 39,945 → 6,148 |    1,813 → 2 | 1,250,688 → 1,251,480 |

小文件按每目录 200 个生成。大文件使用独立随机字节，首次仍需约一份原始数据的空间，Linux 这次多占 792 KiB。未改动的后三次没有新增占用。Windows 的 NTFS 缓存尚未在原生系统上计时。

在仓库根目录执行 `node packages/snapshots/benchmark.ts /usr/bin/git` 可复测当前版本，按实际安装位置替换 Git 绝对路径。需要约 3 GB 临时空间，脚本退出时清理。此基准独立于常规测试。

## 依赖

| 依赖                          | 版本    | 许可              | 用途                                                  |
| ----------------------------- | ------- | ----------------- | ----------------------------------------------------- |
| zod                           | 4.6.7   | MIT               | 校验消息、ACP 边界数据和快照记录，满足 SDK 的对等依赖 |
| @agentclientprotocol/sdk      | 2.16.1  | Apache-2.0        | 客户端和假进程共用官方 v1 消息与连接实现              |
| ignore                        | 7.0.18  | MIT               | 在隔离的扫描器里处理多级 .gitignore 和反向规则        |
| typescript                    | 6.0.3   | Apache-2.0        | 严格模式静态类型检查                                  |
| @types/node                   | 24.19.5 | MIT               | 对齐 Node 24 的文件、进程、测试和 SQLite 类型         |
| undici-types                  | 7.24.6  | MIT               | 由 Node 类型声明传递引入，提供 Web API 类型           |
| @biomejs/biome 和平台二进制包 | 2.6.12  | MIT 或 Apache-2.0 | 一套工具检查格式、导入和静态规则                      |

测试直接使用 `node:test`、`node:assert` 和临时目录，减少独立编译与测试依赖。Git 是调用方提供的外部程序，仓库不含 Git、真实转接器或 AI CLI 二进制文件。双平台检查在 [GitHub Actions](../.github/workflows/engine.yml) 中定义。平台分支的本地单元测试不能替代原生 Windows 运行。

## 任务整理与输入框的引擎接口

原有请求使用的 `Request` 仍可用于浏览器模拟器。原生引擎接收其超集 `EngineRequest`，包含 `EngineCommand` 和 `EngineQuery`。返回 `Response`，订阅同一个 `EngineEvent` 流。桌面接线时请求校验也需要选择 `EngineRequest`。变更命令照旧带唯一的 `commandId`，重发同一命令得到原回执。

### 自动收好

- `autoSettleDays` 为 0 时关闭，可设 1 到 3650 天。先查 `settlement_preview {days}`，展示 `candidates` 的标题、最后活动时间及 `idle_completed`（任务已完成并闲置到期）。用户同意后保存天数并发 `confirm_settlement {previewId}`。预览十分钟内一次有效，不跨重启。仅改天数不会授权，停用或变更天数后要重新确认。
- 首批只处理预览里仍满足条件且未改变的任务。记录确认后，每次启动和运行期间每半小时检查一次。以任务更新时间计，每天按 24 小时算。仅处理已读、完成、活动列表内的普通任务。置顶、稍后、仍在等人或还有排队消息、待看方案、目标进行中、定时任务来源、同目录忙、未放回或无法确认安全的副本都跳过。单任务用 `set_auto_settle {taskId,enabled:false}` 永久排除，设为 true 恢复。只移动分类，不执行脚本或删除文件。
- 订阅 `task` 的 `box: "settled"`、`settledBy`、`settledAt`。查询 `settlement_batches` 得到确认天数和仍可撤回的批次。调用 `undo_settlement {batchId}` 仅恢复该批仍停留在原分类的任务。新一轮和手动分类解除批次关联。回执的 `affected` 是实际变化的任务编号。

### 按邻居移动

`move_group {groupId,anchor}` 调整组的次序。`move_tasks {taskIds,groupId,anchor}` 按提供的顺序整块移动，`groupId: null` 表示移到未分组。两者的 `anchor` 可省略（放在最后），或传 `{id,side:"before"|"after"}`。邻居必须仍在目标列表且不在选中集合里。提交时在同一事务重新查位置，失效报 `stale_anchor`。任务按输入顺序返回 `results`，各项有 `taskId`，拒绝的另有 `error`。只更新次序和归组，不改置顶、分类、工作目录和活动时间。

`task` 和 `group` 事件带 `manualOrder`。手动视图按组、组内任务分别升序，尚无序号的按原始顺序排在后面，序号不要求连续。其他视图仍可按进度筛选。

### 常用提醒时间

设置 `snoozePresets` 是最多 20 个 `{presetId,label,days,time}`，编号唯一。时间为本地 24 小时制 HH:mm，days 为 0 表示下一次该时刻（已过则明天），1 到 30 表示从明天起的日历日期。引擎用定时任务同一个 `scheduleTime`、`calendarDay` 和 `calendarTime` 处理夏令时跳过或重复的时刻。

打开菜单查询 `snooze_times`。选中后用 `set_box` 传 `box:"snoozed"` 和 `presetId`，不要另传 `wakeAt`。提交时按本机时区重新算，已移除的预设报 `unknown_preset`。任务事件只保存绝对到期时间，修改预设、时区变化、重发同一命令均不会改动已设好的提醒。

### 小活的通用入口

在 `textModels` 下按 `title`、`branch`、`commit`、`pull_request`、`speech`、`suggestion` 独立设置。省略或 `{mode:"off"}` 均不用 AI。开启前请告知「会把选定的少量文字发给 AI，可能消耗额度」。`{mode:"model",agentId,modelId}` 只用指定模型。`{mode:"cheap"}` 只在已经探测、支持禁用工具、未显示额度耗尽且有本地价格记录的模型里选，按 4 份输入加 1 份输出的标准单价比较，不试用、轮换或重发。

版本管理和语音调用 `generate_text {requestId,purpose,input,projectDir?,paths?}`。传这次请求的唯一编号和选中的文字，提交或合并请求附相关相对路径用于敏感文件筛查。桌面端传非空 `paths` 时，须同时传已选过且仍受信任的 `projectDir`。只接受项目内的相对路径，拒绝绝对路径和越界路径，已经删除的文件名也能筛查。路径不发给模型，不读取目录、文件或附件。只接受用户选中的非敏感内容，常见密钥和敏感文件名会额外拦截，不能保证识别所有秘密。返回 `{type:"generate_text",requestId,text,source:"local"|"model"}`。语音失败保留原文，标题失败保留本地第一句，其他用途返回空串，界面保留原表单。结果不自动提交或发布。新建任务未指定标题且非定时、模板任务时可异步替换本地标题。收到 `rename` 即标记 `titleEdited`，即使改回原文也不再让该轮结果覆盖。

每个引擎一条队列，含运行中最多 8 个，每次最多 15 秒，一个 UTC 日最多发出 30 次。上述用途依次最多发送 800、1200、4000、6000、4000、1500 个码点，最多接受 80、100、400、2000、5000、160 个码点。超长口述直接保留原稿。每次独立空目录，全新禁用工具的只读会话，收到工具、权限请求或计划就放弃。发送前记录请求编号摘要和计数，不持久化队列里的原文及候选结果。重复调用不二次付费，重启后同一编号只走本地。查询 `usage` 的 `smallJobs` 按用途、实例和模型单列，调用数包含已发出但中断的请求，缺失计数计入 `unknownCalls`，不把上下文大小当作消耗。仅当本组全有服务端美元数值时给 `costUsd`，不并入任务数和编程用量。

### 猜下一句

默认关闭。启用 `textModels.suggestion` 前提示用户「原生建议可能按轮消耗额度，没有建议时还可能发出一次小活请求」。只有当前输入框在发送后会清空、用户同意时，才在普通 `create` 或 `send` 带 `suggest:true`。计划、目标、模板、定时、带附件的请求和旁问不会因此请求建议。Claude 优先接原生建议。未支持或在等候时间内没有可用建议时，按该用途配置的小活选项处理。

- 任务完成、仍聚焦且没有草稿时，查 `suggest_prompt {taskId,turnId,revision,empty:true}`。revision 是当前编辑器递增的草稿版本。返回同样的三项标识，可选一句 `text` 和 `source`。原生来源为 `native`，客户端另发了小活的为 `model`。只有后者的 `extraUsage` 为 true，原生仍可能占用厂商额度。
- 开始打字、切换任务或取消时用更新的版本发 `empty:false` 或 `dismiss:true`，本轮不再提供。界面收到异步回复仍需核对任务、轮次、版本、焦点和输入法状态。建议最多 160 字，仅供填入草稿，不能自动发出。没有正文就是不显示。
- 只在完成后三分钟内有效。撤回、清空上下文、尚有待发或待办、额度用完、插话、设置已关闭、旧轮和重启后的旧请求都不给建议。只存内存，不把建议写进对话或可回放事件。

### 找回发过的话

`prompt_history {taskId?,beforeEntryId?,limit?}` 从新到旧取某个任务或全部任务的已发输入，每页默认 20 条，最多 100 条。下一页原样带上 `nextBeforeEntryId`。大图所在的一条可单独成页。相同输入不去重。将用户消息与原始命令核对，保留插话、已发队列和旁边问原文，排除自动目标轮、同意方案后的执行提示、精简、无文字的继续、导入、另开时复制的记录以及定时任务创建或带完整定时参数的续发。

每项有 `entryId,taskId,at,text,attachments,unavailable`。图片沿用消息内存档，文件只返回此刻仍在受信任原工作目录内的安全相对路径。缺失、超限、绝对路径或需重新授权的附件计入 unavailable，不再读取。换到另一个任务时需重新选文件，不能把同名相对路径当成同一个文件。只查询，没有事件，不替用户发送。

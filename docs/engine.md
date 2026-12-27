# 引擎接入和测试

## 运行

使用 Node.js 24.24.0、pnpm 10.34.10 和可执行的 Git。工作区直接运行可擦除类型的 TypeScript。引擎使用 Node 自带的 SQLite，桌面进程的封装留给后续接入。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
pnpm dev:cli
```

测试和演示都在系统临时目录内创建独立项目、数据库、脚本和快照，结束后清理。演示只注册假转接器，自动回答脚本里预设的同意请求和问题。引擎本身不代用户选择。演示程序用系统路径找到 Git，也可以直接用 `node apps/dev-cli/src/index.ts <Git绝对路径>` 指定。

## 界面从哪里开始

[contracts 入口](../packages/contracts/src/index.ts)导出同名的 Zod 校验器和 TypeScript 类型。接入方只需实现或使用 `EnginePort`。传输层只交换 JSON，所有文件路径、消息和工具说明都当作普通文本展示。调用方负责把异常映射成用户看得懂的提示。

- `request(message)` 接收 `Command` 或 `Query`，返回 `Response`。每次新操作分配唯一 `commandId`，传输重试沿用原值。重复请求得到原操作的最新回执，同一编号搭配不同内容会报 `command_id_reused`。
- `subscribe(listener)` 在数据库提交后推送 `EngineEvent`，返回取消订阅函数。事件按同一数据库的 `seq` 排序。重新连接时先订阅并缓冲，再用 `{type:"events", after:lastSeq, limit:500}` 取严格大于上次序号的事件。逐页拉取，合并缓冲中的事件，按序号去重。每页最多 1000 条。若 `resetRequired` 为真，清空本地旧投影，记录本次返回的 `latestSeq`，重新读取任务、对话、项目和代理状态，再合并此序号以后的事件。
- `task`、`turn` 和 `entry` 事件都是对应记录的完整新值，按各自的 ID 覆盖。分段文字各有一个 `entryId`，同一工具、同意请求或提问的后续状态沿用原 ID。也可查询 `tasks` 和 `conversation` 取得当前记录。
- `project` 查询信任与恢复状态。由用户明确同意后发 `trust`。信任按真实路径记录，子目录需单独信任。首次启动和后续恢复都会检查路径。引擎的数据目录和项目目录要彼此独立。
- `agents` 只读取已知状态。未探测时 `installed` 为 `null`。`inspect`、`login`、`logout` 和 `refresh_quota` 可省略 `projectDir`。引擎会在数据目录下为每次请求创建空目录，结束后移除。若明确指定文件夹，仍需先信任。四种操作共用单独的队列，默认上限为 2。只保存登录状态和可选方法，不保存 ACP 返回的账号资料。
- `create` 由调用方分配 `taskId`，同时开始第一轮。`send` 开下一轮，`continue` 由用户主动恢复中断、停止、失败、需登录或额度耗尽的任务。`steer` 只对支持插话的进行中任务开放。`fork` 需要代理支持分叉和具体游标的 `canFork`，并分配 `newTaskId`。
- 任务的 `title` 默认取首句，最多 80 个 Unicode 码点。`rename`、`pin`、`mark_read` 分别传入 `title`、`pinned`、`unread`。等待用户和任务结束时会标成未读。对已经停止或结束的任务发 `delete` 会移除任务、对话和独占的快照，保留工作目录文件和命令去重记录。收到 `task_deleted` 时移除该任务。
- 按 `configOptions` 的 `category` 展示转接器实际提供的设置，支持布尔项和分组选项。`create`、`send` 和 `set_config` 的 `settings` 用选项 ID 作键，值为选项值或布尔值。若支持会话前查询，创建会话时传入设置，否则在会话建立后、首条消息发出前设置。进行中的任务立即提交更改，空闲任务在下一轮应用。未提供的选项返回 `unsupported_config`。
- `create`、`send` 和 `steer` 可带 `attachments`。图片提供 `type: "image"`、`mimeType`、Base64 的 `data`，缺少图片能力时返回 `unsupported_image`。文件传 `type: "file"` 和 `path`，相对路径以工作目录为准。按 [ACP v1 初始化约定](https://agentclientprotocol.com/protocol/v1/initialization)发送 `resource_link`，不读取文件或嵌入文件内容。
- 只对 `pending` 的条目发 `approve` 或 `answer`。同意前展示 `toolKind`、`command`、`paths`、`diffs` 和 `rawInput`。原始输入只保留前 16,384 个 UTF-16 码元，`rawInputTruncated` 表示截断。若 `detailsMissing` 为真，请明确提示缺少操作细节。缺少有效原始输入时，执行操作需要命令，编辑需要 diff，删除或移动需要路径。仅提供位置无法说明要执行的命令或改动内容。同意请求原样展示 `options`，回传选中的 `optionId`。表单按 `question.schema` 呈现，`answer:null` 表示拒答。停止时取消尚未答复的请求。
- 对话中的 `plan`、`usage` 以及轮次上的 `steps`、`usage` 提供进度、上下文用量和费用。新工具和轮次有 `startedAt`，结束或取消会写 `endedAt`。排队中的轮次暂用入队时间，实际调度时更新。
- 未知额度显示「未知」。已知额度是多个池和计量窗口的完整快照，可选值缺失时不推算百分比。任务的 `resetsAt` 是带时区的时间字符串，其他时间均为 Unix 毫秒。达到限额没有自动重试或账号切换。

## 引擎和接入层

[openEngine](../packages/engine/src/index.ts) 接收独立的 `dataDir`、绝对 `gitPath`、按 ID 登记的 `agents`，可选 `concurrency`、`probeConcurrency`、`maxFileBytes`、`idleTimeoutMs`、`eventLimit` 和 `snapshotRetentionDays`。同一个数据目录应由一个引擎实例管理。默认最多同时运行三个互不重叠的项目。保留单独的 `workDir`，当前等于 `projectDir`。关闭窗口只取消订阅，完全退出时等待 `close()`。默认 `idleTimeoutMs=0`，每轮结束时关闭转接器。正值允许完成的同一任务在指定毫秒内复用连接。停止、失败、退出、文件撤回或切换工作任务时舍弃相应连接。

[SQLite 存储](../packages/engine/src/store.ts) 通过 `Store` 接口与任务逻辑隔开。升级使用 `PRAGMA user_version` 和顺序迁移。任务、轮次、执行计划、命令回执和事件在同一事务写入。进入运行状态的事务提交后，才拍快照并创建子进程。重启将未结束和仍在排队的任务标记为被中断，关闭遗留的工具和请求，不重放操作。默认只保留最近 10,000 条事件。删除任务会裁掉覆盖该任务的事件前缀，避免留存已删除的对话。启动和 `cleanup` 命令会清理早于保留期的无引用快照，默认 30 天。仍被轮次、撤回备份或待恢复日志使用的快照受保护。删除任务会在同一事务内记录待释放的快照编号和成功回执。项目目录已删除、改名或离线时，启动或下次 `cleanup` 会直接从独立 Git 库清理已释放的快照，无需接回原盘或等满保留期。清理失败时保留编号供重试。

[统一接口](../packages/agents/src/port.ts)只描述能力和事件。[ACP 实现](../packages/agents/src/acp.ts)使用官方 SDK 的 `/unstable` 导出访问 v1 草案，握手明确要求协议 1。对照[初始化](https://agentclientprotocol.com/protocol/v1/initialization)、[额度草案](https://agentclientprotocol.com/rfds/quotas-and-limits)、[会话游标](https://agentclientprotocol.com/rfds/session-cursors)和[插话示例](https://github.com/agentclientprotocol/claude-agent-acp/blob/main/examples/steering.ts)。没有声明支持的扩展不会调用。停止先答复取消并通知转接器，默认等待 1.5 秒，之后按进程组或 Windows 的指定 PID 进程树清理。

[两份启动配置](../packages/agents/src/config.ts)固定转接器版本并声明 CLI 最低版本。这里只传入 CLI 路径，没有探测本机 CLI 版本或安装真实转接器。接入真实程序时需提供可信的绝对启动路径并另验最低版本。批处理路径和参数拒绝百分号、换行和 NUL，用户消息只通过标准输入传递。支持由代理处理的登录和会话内表单，未开放终端登录和 URL 提问。

## 文件和恢复

[快照库](../packages/snapshots/src/index.ts)按真实工作目录隔离，使用独立的 Git 目录和工作树环境变量。小文件通过 `fast-import` 录入，大文件直接按 Git 松散对象格式压缩并原子写入，`cat-file` 读取对象。避免使用项目索引和检出流程。只读取项目中的忽略规则，排除各级 Git 元数据和默认忽略目录。符号链接保存链接目标，不递归访问目标。默认单文件上限为 16 MiB。

每次仍会枚举文件。只在设备号、文件编号、大小、纳秒级 mtime 和 ctime、模式及链接数都匹配时复用哈希。最近一秒写入的文件、首次读取处于同一时间戳精度区间的文件、符号链接都会重新读取。Windows 通过系统 PowerShell 的 DriveInfo 检查磁盘类型和格式，只在已确认的本地 NTFS 卷上复用缓存。网络盘、探测失败、卷号不匹配、缺少文件编号或有效 ChangeTime 时重新读取。Node.js 24.24.0 随附的 [libuv](https://github.com/nodejs/node/blob/v24.24.0/deps/uv/src/win/fs.c#L1962-L1971) 分别把 ChangeTime 和 CreationTime 映射到 ctime 和 birthtime。内容和元数据均不变时沿用快照编号。首次或后续拍摄均发出 `snapshot_progress`，包含阶段、文件数、字节数、缓存命中数和完成标志。调用 `stop` 可取消启动前的拍摄，结束时的安全快照会继续完成。

1. `changes` 和 `diff` 使用 `taskId`、`turnId`。对比还需传入列表里的相对路径 `path`。文本改动带 `additions` 和 `deletions` 行数。二进制文件省略行数，内容用 Base64，缺少某一侧表示该侧文件不存在。内容一致的删除和新增按改名配对，改名同时改内容可能显示为两项。
2. 展示 `turn.skipped` 和 `changes.skipped`。被忽略、过大、无法读取、路径不安全、硬链接或不支持的特殊文件无法撤回。Windows 无创建链接权限时也报告跳过。空目录、外部请求、安装的软件和目录外的变化不在快照范围内。
3. `undo_preview` 只检查不写入。建议默认勾选 `canUndo && !modified && !undone` 的行。改名按新路径选中，两端一起处理。把勾选的相对路径传入 `undo.paths`，省略时处理所有尚未撤回的改动。执行时先拍备份，重新检查冲突。收到 `conflict` 后先展示 `conflicts`。用户同意覆盖后，换新命令编号，把确认过的相对路径放入 `overwrite`。仍无法安全读取或备份的路径继续报冲突。`redo` 以撤回前的备份和同一组路径恢复，包括当时明确覆盖过的手动改动。连续撤回多批时，`redo` 每次恢复最近一批，`undonePaths`、`undone`、`canRedo` 分别表示已撤回的路径、是否全部撤回和能否再恢复一批。
4. 逐文件用同目录临时文件替换，写入前持久化恢复记录。若中途退出，`project.recoveryPending` 会阻止相关任务。通过 `recover` 的 `finish` 或 `rollback` 完成或回退。遇到恢复期间新增的未知文件内容时停止，保留记录。多文件操作在恢复前可能暂时显示部分结果。
5. 撤回后下一次发消息，优先使用保留轮次末尾可分叉的游标。没有合适游标时新开会话，带上保留的文字。部分撤回会排除该轮可能过时的对话内容，开新会话并提示先检查磁盘文件。
6. 引擎异常退出后，若已拍轮前快照但缺轮末快照，重启时补拍并标记 `mayIncludeUserChanges`。`undo_preview.requiresConfirmation` 会提示调用方。用户确认可能包含自己的改动后，显式传 `confirmMixedChanges: true` 才能撤回。离线目录等再次可用后重开再补拍。转接器单独崩溃时，引擎仍会拍轮末快照。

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

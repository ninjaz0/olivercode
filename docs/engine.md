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
- `subscribe(listener)` 在数据库提交后推送 `EngineEvent`，返回取消订阅函数。事件按同一数据库的 `seq` 排序。重新连接时先订阅并缓冲，再用 `{type:"events", after:lastSeq, limit:500}` 取严格大于上次序号的事件。逐页拉取，合并缓冲中的事件，按序号去重。每页最多 1000 条。
- `task`、`turn` 和 `entry` 事件都是对应记录的完整新值，按各自的 ID 覆盖。分段文字各有一个 `entryId`，同一工具、同意请求或提问的后续状态沿用原 ID。也可查询 `tasks` 和 `conversation` 取得当前记录。
- `project` 查询信任与恢复状态。由用户明确同意后发 `trust`。信任按真实路径记录，子目录需单独信任。首次启动和后续恢复都会检查路径。引擎的数据目录和项目目录要彼此独立。
- `agents` 只读取已知状态。对已信任目录发 `inspect` 才会启动探测。未探测时 `installed` 为 `null`。登录、退出和额度刷新分别使用 `login`、`logout`、`refresh_quota`。只保存登录状态和可选方法，不保存 ACP 返回的账号资料。
- `create` 由调用方分配 `taskId`，同时开始第一轮。`send` 开下一轮，`continue` 由用户主动恢复中断、停止、失败、需登录或额度耗尽的任务。`steer` 只对支持插话的进行中任务开放。`fork` 需要代理支持分叉和具体游标的 `canFork`，并分配 `newTaskId`。
- 只对 `pending` 的条目发 `approve` 或 `answer`。同意请求原样展示 `options`，回传选中的 `optionId`。表单按 `question.schema` 呈现，`answer:null` 表示拒答。停止时取消尚未答复的请求。
- 未知额度显示「未知」。已知额度是多个池和计量窗口的完整快照，可选值缺失时不推算百分比。任务的 `resetsAt` 是带时区的时间字符串，其他时间均为 Unix 毫秒。达到限额没有自动重试或账号切换。

## 引擎和接入层

[openEngine](../packages/engine/src/index.ts) 接收独立的 `dataDir`、绝对 `gitPath`、按 ID 登记的 `agents`，可选 `concurrency` 和 `maxFileBytes`。同一个数据目录应由一个引擎实例管理。默认最多同时运行三个互不重叠的项目。保留单独的 `workDir`，当前等于 `projectDir`。关闭窗口只取消订阅，完全退出时等待 `close()`。

[SQLite 存储](../packages/engine/src/store.ts) 通过 `Store` 接口与任务逻辑隔开。升级使用 `PRAGMA user_version` 和顺序迁移。任务、轮次、执行计划、命令回执和事件在同一事务写入。进入运行状态的事务提交后，才拍快照并创建子进程。重启将未结束和仍在排队的任务标记为被中断，关闭遗留的工具和请求，不重放操作。

[统一接口](../packages/agents/src/port.ts)只描述能力和事件。[ACP 实现](../packages/agents/src/acp.ts)使用官方 SDK 的 `/unstable` 导出访问 v1 草案，握手明确要求协议 1。对照[初始化](https://agentclientprotocol.com/protocol/v1/initialization)、[额度草案](https://agentclientprotocol.com/rfds/quotas-and-limits)、[会话游标](https://agentclientprotocol.com/rfds/session-cursors)和[插话示例](https://github.com/agentclientprotocol/claude-agent-acp/blob/main/examples/steering.ts)。没有声明支持的扩展不会调用。停止先答复取消并通知转接器，默认等待 1.5 秒，之后按进程组或 Windows 的指定 PID 进程树清理。

[两份启动配置](../packages/agents/src/config.ts)固定转接器版本并声明 CLI 最低版本。这里只传入 CLI 路径，没有探测本机 CLI 版本或安装真实转接器。接入真实程序时需提供可信的绝对启动路径并另验最低版本。批处理路径和参数拒绝百分号、换行和 NUL，用户消息只通过标准输入传递。支持由代理处理的登录和会话内表单，未开放终端登录和 URL 提问。

## 文件和恢复

[快照库](../packages/snapshots/src/index.ts)按真实工作目录隔离，使用独立的 Git 目录和工作树环境变量。Git 通过 `fast-import` 接收原始数据，`cat-file` 读取对象。避免使用项目索引和检出流程。只读取项目中的忽略规则，排除各级 Git 元数据和默认忽略目录。符号链接保存链接目标，不递归访问目标。默认单文件上限为 16 MiB。

1. `changes` 和 `diff` 使用 `taskId`、`turnId`。对比还需传入列表里的相对路径 `path`。二进制内容用 Base64，缺少某一侧表示该侧文件不存在。内容一致的删除和新增按改名配对，改名同时改内容可能显示为两项。
2. 展示 `turn.skipped` 和 `changes.skipped`。被忽略、过大、无法读取、路径不安全、硬链接或不支持的特殊文件无法撤回。Windows 无创建链接权限时也报告跳过。空目录、外部请求、安装的软件和目录外的变化不在快照范围内。
3. `undo` 先拍备份，只处理本轮差异。收到 `conflict` 后先展示 `conflicts`。用户同意覆盖后，换新命令编号，把确认过的相对路径放入 `overwrite`。仍无法安全读取或备份的路径继续报冲突。`redo` 以撤回前的备份和同一组路径恢复，包括当时明确覆盖过的手动改动。
4. 逐文件用同目录临时文件替换，写入前持久化恢复记录。若中途退出，`project.recoveryPending` 会阻止相关任务。通过 `recover` 的 `finish` 或 `rollback` 完成或回退。遇到恢复期间新增的未知文件内容时停止，保留记录。多文件操作在恢复前可能暂时显示部分结果。
5. 撤回后下一次发消息，优先使用保留轮次末尾可分叉的游标。没有合适游标时新开会话，带上保留的文字。完全退出会正常收尾。引擎本身突然被终止时可能缺少轮末快照，不能把重启时的文件猜成本轮结果。这种轮次不提供撤回。转接器单独崩溃时，引擎仍会拍轮末快照。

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

# OliverCode 桌面外壳

## 在本机生成应用

在 Mac arm64、Mac x64 或 Windows x64 上，用 Node.js 24.24.0、pnpm 10.34.10 执行以下命令。每次仅构建本机平台和架构。首次构建需要联网获取锁定的运行时、依赖与 Git，之后会复用经过核对的缓存。

```sh
pnpm install --frozen-lockfile
pnpm app:local
pnpm test:app
```

- Mac 在访达中连按 `release/OliverCode.app`。本地版本没有签名或公证流程。若系统提示开发者未知，请先确认来源并参阅 [Apple 的说明](https://support.apple.com/zh-cn/guide/mac-help/mh40616/mac)。从开发工具内运行命令时留意 `ELECTRON_RUN_AS_NODE`，该变量会令 Electron 在加载应用之前进入 Node 模式。
- Windows 双击 `release/OliverCode/OliverCode.exe`。移动时保留整个 `OliverCode` 文件夹。无需自行安装 Node.js 或 Git。
- `pnpm test:app` 会先重建再测试。再次生成前先退出上一份应用。脚本在 `release/` 里准备临时副本，检查完毕后再替换旧产物。构建过程没有上传、发布、安装或自动更新步骤。
- 初次打开为模拟模式，顶栏显示「模拟」，设置的 AI 页列出「模拟 AI」。**请选测试文件夹。点同意会真正写入或覆盖「模拟结果.txt」，使用工具时还会生成模板文件。**

### 文件布局与依赖

[本地构建脚本](../apps/desktop/local/pack.ts) 按 [Electron 的目录约定](https://www.electronjs.org/docs/latest/tutorial/application-distribution) 复用已锁定的 Electron 45.8.2（MIT）。直接复制本机运行时，改应用名、图标和版本，保留 Electron 的 LICENSE 和 Chromium 的许可证清单。Mac 同步修改四种 Helper 的名称和标识。Mac 的 `Contents/Resources/app` 和 Windows 的 `resources/app` 使用普通目录，让原生扩展、辅助进程和 Git 都能按真实文件路径启动。

- 沿用 `dist/` 中的 `main.cjs`、`preload.cjs`、`worker.mjs`、`fake.mjs`、`replace.mjs`、`probe.mjs`、内置工具和界面。node-pty 1.1.0 从终端服务解析，保留其本机原生模块和辅助程序。打包时校验产物内 `windowsPtyAgent.js` 的 SHA-256，防止缺少 [ConPTY 退出补丁](../patches/node-pty@1.1.0.patch)。升级依赖或修改补丁后需重新核对摘要。
- [转接器复制逻辑](../apps/desktop/local/adapters.ts) 将 pnpm 链接展开为普通目录。相同依赖共享一份，不同版本留在各自的依赖树里。这样移动 Windows 目录后不会再引用构建机的 junction。两种转接器保留各自版本的 ACP SDK。没有打包真实 AI 命令行程序。
- [图标生成](../apps/desktop/local/icons.ts) 使用原型 `design/v5/第一批.html` 中的两条圆弧路径。在 `release/` 生成 16 至 1024 像素的 `OliverCode.icns` 和 16 至 256 像素的 `OliverCode.ico`。构建依赖 `@resvg/resvg-js` 2.6.2（MPL-2.0）负责跨平台绘制，在 Mac arm64 上含原生模块约 3.42 MiB。`resedit` 3.1.1（MIT）生成 ICO 并写 Windows 图标和版本资源，含 `pe-library` 2.0.3（MIT）约 0.36 MiB。这些工具只在构建时使用。
- 这一版 Mac arm64 实测应用文件内容约 303 MiB，包含约 253 MiB 的 Electron、38 MiB 的转接器与依赖。文件系统分配的块会使磁盘占用略高。缓存和截图在应用包外。

### 内置 Git

[下载清单](../apps/desktop/local/git.ts) 固定 [dugite-native v2.56.1-1](https://github.com/desktop/dugite-native/releases/tag/v2.56.1-1) 中的 Git 2.56.1 和 Git for Windows 2.56.1.windows.1。选择这个发行版是因为它同时提供上述三种架构和逐文件 SHA-256。构建用系统 curl 从固定 HTTPS 地址下载。无论命中 `release/.cache` 还是首次下载，都核对 SHA-256，再由系统 tar 仅提取清单中的文件。打包前还在隔离的目录内验证 Git 版本。

| 平台 | 下载包大小 | 裁剪后含许可证 | 运行文件 |
| --- | ---: | ---: | --- |
| Mac arm64 | 60.56 MiB | 3.41 MiB | `git` |
| Mac x64 | 64.35 MiB | 3.71 MiB | `git` |
| Windows x64 | 44.85 MiB | 6.55 MiB | `git.exe`、`libiconv-2.dll`、`libintl-8.dll`、`libpcre2-8-0.dll`、`zlib1.dll` |

Git 的 [GPL v2 许可](https://github.com/git/git/blob/v2.56.1/COPYING) 随应用放在 `app/git/COPYING`，`SOURCE.txt` 记录原始发行包、摘要和源码地址。Windows 另保留发行包的 `LICENSE.txt` 和上述依赖的许可证。未带 LFS、SSH、凭据管理器或远程传输程序。

打包版只从应用内的 `git/bin` 获取可执行文件，缺失时停止启动。开发版继续使用系统 Git。[快照存储](../packages/snapshots/src/git.ts) 使用独立的对象库和空主目录。它禁用系统配置、系统属性、全局配置和终端交互，不继承凭据变量，读写操作只使用本地 Git 命令。

### 正式目录和 AI 模式

正式数据保存在 Mac 的 `~/Library/Application Support/OliverCode` 或 Windows 的 `%APPDATA%\OliverCode`。启动时先建目录，再通过原生文件系统解析长路径，随后设置 Electron 数据、会话、崩溃记录、日志和单实例锁的位置。应用包移动或重新构建不会改动该目录。打包版忽略所有 `OLIVERCODE_*` 开发开关。

打包版初次打开时，「设置 → AI → 使用我电脑上的 AI」默认关闭。`shell.info` 返回当前的 `realAI`。页面只能通过 `shell.setRealAI({ enabled })` 请求切换。[主进程](../apps/desktop/src/modes.ts) 每次从模拟切到真实都要显示系统确认框，说明会启动电脑上已安装的 Codex 或 Claude Code，使用用户自己的账号和额度。默认选中「取消」。有未完成任务时在同一个框中说明任务会停下，以后切回原模式可继续。从真实切回模拟只在有未完成任务时确认。

主进程单独读写 `ai-mode.json`。文件缺失、损坏、结构不符或带链接时都按模拟处理。`settings.set` 不接受模式字段。用户取消返回 `cancelled`，旧页面的同意、并发切换和退出期间的切换均无效。开发版不显示此开关，调用返回 `unsupported`，仍由下面的开发环境变量选择。

切换时先停止接收消息、清掉预览和旧任务通知，等待旧引擎保存进度、关闭终端并结束子进程。然后在新进程中启动另一套任务库，清空事件序号，重新加载页面。新页面提交后才恢复消息通道，已选文件、程序和临时授权随旧页面失效。切到真实时等新引擎启动成功再原子写入选择。启动失败时尝试回到模拟并通知用户。

| 资料 | 模拟 | 真实 |
| --- | --- | --- |
| 任务、快照、会话和文件夹信任 | 原有的 `engine/` | `engine-real/` |
| 已选文件夹索引 | `selected.json` | `selected-real.json` |
| AI 配置 | `setup-demo/` | `setup/` |
| 通用设置和工具箱 | 共用 `settings.json` 和 `tools/` | 同左 |

模拟时同意访问文件夹，并不代表同意把其中的内容交给真实 AI，所以另一种模式首次使用同一文件夹时要重新确认信任。任务不会跨库继续。两种模式若选择同一文件夹，磁盘上的实际文件仍然共用。工具箱的模板副本另用 `real-seeds/` 中的标记区分归属。已有副本归模拟库，避免另一套任务库启动时把还能重试的模板当作孤立文件清理。

## 开发运行和测试

在仓库根目录使用 Node.js 24.24.0、pnpm 10.34.10 和系统 Git。

```sh
pnpm install --frozen-lockfile
pnpm dev:desktop
pnpm test
pnpm test:desktop
```

仓库默认只允许 Electron 和 node-pty 准备运行所需的原生文件。如果安装时使用了 `--ignore-scripts`，需要已有对应平台的 Electron 和可运行的 node-pty 原生模块。

开发命令先构建界面和桌面端，再用 Electron 45 打开 `apps/desktop/dist`。首次使用时 Electron 的 npm 包可能要下载对应平台的可执行文件。Linux 上需要图形会话或 Xvfb。消息、启动配置和窗口位置使用仓库已锁定的 Zod 4.6.7（MIT）校验。

[构建脚本](../apps/desktop/build.ts) 输出主进程、沙箱 preload、引擎进程、模拟程序、探测线程和文件替换子进程。界面含 xterm，工具箱从仓库 `tools/` 复制。node-pty 保留当前平台的原生模块、JavaScript 加载代码和辅助程序的相对位置，macOS 的 spawn-helper 要有执行权限。保存子进程从产物的 `replace.mjs` 启动。构建目录可移到仓库外，用同一平台的 Electron 和系统 Git 启动，无需 TypeScript 源码。

[独立依赖清单](../apps/desktop/adapters/package.json) 和同目录锁文件固定 `@agentclientprotocol/codex-acp` 2.18.0、`@agentclientprotocol/claude-agent-acp` 0.120.1，均为 Apache-2.0。构建时在 `dist/adapters` 用冻结锁文件安装，禁止生命周期脚本并省略可选依赖。只安装转接器，不下载 AI 命令行程序。构建目录按当前机器的平台和架构生成。

开发数据在系统临时目录的 `olivercode-dev-<标识>` 中。默认标识由构建目录生成，同一工作区重开能接上进度。换工作区会得到另一份数据。操作系统可以清空临时目录，请勿用于正式数据。以下配置只用于开发和测试。

| 环境变量 | 用途 |
| --- | --- |
| `OLIVERCODE_DEV_PROFILE` | 覆盖标识，只接受 1 至 64 个英文字母、数字或连字符。测试每次用新的随机值 |
| `OLIVERCODE_GIT` | 指定 Git 可执行文件的绝对路径。默认在 PATH 的绝对目录里找 git 或 git.exe |
| `OLIVERCODE_ADAPTER_NODE` | 运行模拟程序和内置转接器入口的 Node 可执行文件绝对路径。默认用当前 Electron 二进制 |
| `OLIVERCODE_REAL_AI` | 只有值恰好为 `1` 才接到真实主目录和外部 AI。默认使用模拟模式 |
| `OLIVERCODE_SCREENSHOTS` | 只给 Playwright 测试使用，指定保存五张窗口截图的目录 |

### AI 来源

[启动器](../apps/desktop/start.ts) 和[主进程配置](../apps/desktop/src/config.ts) 都检查显式开关。模式、程序路径、主目录与代理配置不属于页面设置，主进程通过私有初始化消息交给引擎进程，不写到命令行。引擎一律使用应用资料目录作为主目录，只继承系统路径、临时目录、区域和必要的显示设置。

模拟模式只注册 `test`，用 `fake.mjs` 模拟授权和写入，绝不执行探测到的外部程序或下载安装脚本。**请使用测试文件夹。点允许后会在当前项目里创建或覆盖「模拟结果.txt」。** 五家 AI 的查找范围只含隔离主目录。安装配置保存在 `setup-demo`，与真实配置 `setup` 分开。工具默认的 AI 不可用时由界面选择可用项，用户仍可手选。

显式启用外部 AI 后，主进程收集实际主目录、PATH、系统程序目录和代理等必要变量。[安装服务适配](../apps/desktop/src/programs.ts) 在独立线程里运行版本检查和下载，将需要的环境交给具体操作。只有下载线程设置全局代理。引擎进程的环境保持不变。`getLaunches` 从安装服务获取启用且可用的启动配置。Codex 和 Claude 用 Electron 的 Node 模式启动锁定的转接器，其他程序使用自身的 ACP 入口。检查登录状态、登录或退出登录、探测版本、安装、启停、编辑或删除程序后重新计算工厂表。版本和启动配置不变时复用原工厂，避免丢掉刚更新的登录状态。安装完成后发起的检查要等工厂表同步。

真实模式的终端单独使用主进程环境，移除全部 `ELECTRON_*`、`OLIVERCODE_*` 后通过私有配置交给终端服务。只有终端拿到完整的用户工具环境。Mac 启动用户的登录 shell。AI 和安装服务保持变量白名单，另补充 Homebrew、npm 全局前缀及常见用户工具目录，并由安装服务过滤项目路径。查找过程不读取 shell 登录文件。模拟终端使用隔离主目录，Windows PowerShell 加 `-NoProfile`，Mac 不传登录参数。

`terminal.login` 只接受终端编号、AI 编号和窗口尺寸。模拟模式在主进程和引擎进程都返回 `simulation_only`。真实模式交给终端服务。待登录命令接入时，`createTerminals` 的 `loginCommand` 应使用 AI 的精简环境 `ai.env`，避免把普通终端的全部环境交给登录程序。

开发版不把通用 Electron 注册为系统开机启动项，未打包时返回 `login_item_unavailable`。打包版启用前先由主进程原生确认，设置系统启动项后再回读并保存设置。若保存或回读失败，尝试恢复系统原状态。

## 进程与消息

```text
React 主界面
  ↕ window.olivercode（AppClient）
沙箱 preload
  ↕ ipcRenderer.invoke / 事件
Electron 主进程 ── 原生窗口、系统菜单、对话框、通知、休眠控制
  │            └─ WebContentsView（隔离的网页预览）
  ↕ utilityProcess.postMessage / process.parentPort
单个引擎进程 ── 引擎、SQLite、快照、设置、文件、终端、工具、安装服务
  ├─ Git、文件替换子进程、原生终端和系统 shell
  ├─ 安装服务的探测和下载线程
  └─ ACP 转接器（标准输入输出）
```

1. [wire.ts](../apps/desktop/src/wire.ts) 根据合同创建客户端。仅公布合同里的方法和订阅函数。主界面拿不到 IPC、事件对象、Node、可执行文件配置或通用调用函数。
2. [bridge.ts](../apps/desktop/src/bridge.ts) 每次核对窗口、主帧和完整页面地址。请求必须命中服务自身的方法，参数通过对应 Zod 校验。ShellApi 在主进程执行。其他请求由 [host.ts](../apps/desktop/src/host.ts) 分配传输编号。原生选择器、拖入文件和系统确认授予的路径另放在私有消息里，公开请求里无法添加这部分数据。
3. [worker.ts](../apps/desktop/src/worker.ts) 校验私有信封和合同，在 [assembly.ts](../apps/desktop/src/assembly.ts) 内分发。跨进程结果和事件在发送及收到时校验。引擎回执还要与请求的 commandId 对应，查询的返回类型也要一致。错误只传短错误码。数据库中的 seq 用于恢复事件，传输编号只关联当前进程的请求。
4. 引擎崩溃时拒绝所有未完成的调用，停止防睡眠，启动新引擎。引擎从 SQLite 收尾，主进程分批补发已提交事件，并用原生对话框告知用户。事件历史已裁剪时重新加载投影。没有命令重试队列，未完成的任务等用户主动继续。恢复时在滚动的 60 秒内最多自动重启三次。再次崩溃或恢复启动失败就停止自动重启，等用户选择重试或退出。短时间再次崩溃时取消前一条恢复提示，等它关闭后再显示选择框。手动重试会重新计数。界面进程有独立的同样计数。连续崩溃达到上限后，窗口也要等用户选择重试或退出。

### 服务装配与顺序

先启动设置和工具箱，再把 `resolveSeed`、`releaseSeed`、`listSeeds` 交给 `openEngine`。清单只包含本资料目录 `tools/.oc-tools/seeds` 里实际存在的 UUID 子目录。引擎用数据库中的认领记录对账，保留仍可重试的副本，清理未认领副本。引擎打开后才接收页面请求，包括新的 `tools.prepare`。退出时停止接收消息，等待设置落盘、终端和安装操作退完，再关闭引擎，最后关工具箱，保证引擎仍可释放副本。

文件和项目终端共用引擎的项目信任判断。历史导入使用引擎的 `importConversation`，页面只能提交安装服务给出的导入编号。`autoResumeQuota` 用回调读取最新值，保留天数、文件上限和可用 AI 变化时调用 `updateSettings`。这些内部函数都没有公开 IPC 入口。

## 窗口和系统

窗口最小 1120×660。启动和显示器变化时按工作区约束位置和大小。Mac 使用系统红绿灯，Windows 使用系统标题栏按钮覆盖层以保留贴靠布局。界面从 `shell.info` 读取预留宽度和标题栏高度。同一份资料只保留一个实例。拿到锁就监听第二次启动事件并记录 `second_instance`，即使磁盘和引擎还没就绪也会等到主窗口加载完成，再还原、显示并聚焦。

托盘列出待处理和进行中的任务，可打开任务、新任务、指挥台或退出。主进程按任务事件和设置更新角标、防睡眠、系统通知与软件内提示。仅当启用了防睡眠且至少一个任务正在做或排队时才阻止应用休眠。单独等用户同意或回答时保留角标，释放防睡眠。通知操作只会打开任务。同意和删除请求只能点「查看」，任何通知都没有批准命令。退出快捷键由主进程处理，默认按住 Ctrl Q 或 ⌘ Q 900 毫秒，也支持一秒内按两次和单次退出。失焦和提前松键取消计时。

默认开启 `keepInTray`。关窗只记住窗口位置并隐藏，任务、预览、通知和防睡眠都继续按原状态工作。托盘重新打开的是同一个窗口，引擎仍在运行。关闭该选项后，关窗走退出流程。

退出时，可见且正常的界面收到 `quit_requested`。没有未完成的任务且连接正常时直接走离开检查，否则先询问是否停止任务。如果工具编辑页有未保存的草稿，再问是否放弃修改。两种确认框都有 `data-oc-quit`，preload 在同一批 DOM 变化后判断最终状态，等待用户决定期间不再计时。取消会保留草稿。没有任何需确认的内容时直接调用 `shell.quit({})`。

有草稿且窗口隐藏时，主进程先唤回窗口。可见且正常的窗口先收到带序号的就绪询问，preload 确定页面已订阅后回传序号。主进程等四秒，只有这次询问仍有效才发出 `quit_requested`。超时、隐藏、最小化、无响应或崩溃时改由系统处理，迟到的回复即使在用户取消后也无效。页面已取得确认权后，即使绘制较慢或之后失去响应，也不再弹第二个系统框。只有页面进程崩溃、原框已经消失时才由系统接手。已知仍有草稿时，不因超时而放弃草稿。

确认退出或系统关机后才停止接收调用，关闭预览，保存窗口位置，等待各服务和引擎的 close 完成及子进程退出。关机通过 Windows 的 query-session-end、session-end 和 macOS 的 powerMonitor.shutdown 接入同一流程，尽可能延缓系统关闭，不等待用户确认。系统强制结束或断电仍需依靠引擎的事务与下次启动恢复。

## 安全边界

- 主界面和预览都启用 sandbox、contextIsolation、webSecurity，关闭 Node 集成、webview、开发者工具、拖放跳转和脚本弹窗。只给主窗口装 preload。主窗口用 `olivercode://app/index.html`，协议处理器按构建时产生的文件列表查找资源，不拼接请求路径。默认会话阻止外部请求、下载、跳转和新窗口。CSP 禁止外部脚本、内联脚本、动态执行、子框架、表单提交和网络连接，允许 React 样式属性、xterm 动态插入的样式表和从同源构建资源加载的 Worker。`script-src 'self'` 保持不变。
- 原生选择器刚选取的目录由界面显示一次信任确认。应用刚创建的临时任务目录可直接信任。两者按原路径精确授权，完成信任后消耗本次授权。其他来源请求信任时，主进程先检查路径格式，原生对话框写明完整路径，用户确认后才访问未知目录并校验真实路径。已有项目仍要检查引擎的信任状态。未经选择的新 UNC 路径不能由界面直接提供，避免访问未经授权的共享。原生选择器选出的 Windows 共享路径或映射盘解析得到的 UNC 路径可用，单凭导入历史记录不能取得共享访问权。
- 附件的绝对路径来自选择器或拖入的真实磁盘文件。preload 通过 `webUtils.getPathForFile` 取得真实路径，主进程检查普通文件、实际落点和应用资料目录后登记授权。页面传入的字符串、普通对象、内存中构造的文件均不能授予路径。选择共享文件请使用系统选择器。项目内的相对路径按受信任项目根目录检查实际落点。工具导入和保存新增附件只接收选过或拖入的文件与文件夹，授权父目录不自动授予任意子路径。导出只使用用户选取的保存路径。主界面重新加载后清空这些授权。
- `shell.openFile` 接受已信任项目和用斜杠分隔的相对路径。拒绝越界、符号链接、硬链接文件、特殊设备名与数据流。普通文档和图片按白名单打开，包括 docx、xlsx、pptx、rtf、html、htm、mp3、wav 和 mp4。文本编辑使用系统固定编辑器。带宏的文档类型、脚本、可执行文件、未知类型及应用包仅在文件管理器定位。网址只接受无账号密码的 HTTP 和 HTTPS。打开文件所用的编辑器由主进程指定。
- 项目终端只在已信任的项目下创建和接收输入。系统 shell 和环境由可信端决定。项目获信任后，终端可按用户权限执行输入的命令，信任范围需要用户事先确认。
- [登录终端](adapters.md#6-登录取消和存储)独立使用软件数据目录中的临时空目录，程序和参数由安装服务决定。它不出现在项目终端列表里，输入、输出、回放和登录网址不得写入日志。
- 安装或更新 AI 程序前，主进程根据安装服务的计划显示程序名、来源地址和命令。用户自己填写的程序、启动参数和环境变量变化要经过原生确认，列出完整命令和更改的变量名，不显示变量值。系统文件选择器选过的程序路径可直接使用，新增参数和变量仍需确认。自定义程序先测试再保存时，成功探测可授权紧接着保存同一命令，参数变化或新增变量后需重新确认。读历史只能从安装服务发现的位置导入，不接受自定义路径。
- 预览用独立的内存会话，拒绝权限、设备、屏幕共享及新窗口，主框架和子框架的导航、重定向只允许 HTTP 和 HTTPS。其他资源还允许 ws、wss、data 和 blob，支持本地网页热更新和动态资源。下载先确认，再交给原生保存对话框。预览仅绘制在内容区。preload 只检查增量 DOM 变化，维护已打开的对话框集合。弹窗遮挡时隐藏原生视图并拒绝截图，普通状态提示和撤回提示在预览栏外的空间内居中，不触发隐藏。预览主动关闭、界面重载、崩溃或软件退出时释放视图。
- 设置用一个 `settings.json` 文件，串行合并并整体验证，同目录写临时文件、同步后替换。损坏时先将原件改名保留，再生成默认配置。窗口位置和已选项目索引单独保存。日志按日保留七天，记录 UTC 时间和白名单事件名。请求失败附加合同内的服务名、方法和错误码。引擎出口将格式正确的拒绝原因转为 `ServiceError`。只保留 `ServiceError` 中由 1 至 40 个小写英文字母或下划线组成的码，其他错误统一为 `operation_failed`。引擎退出记录数字退出码，例如 `engine_exit 0`。导出再次过滤。任务正文、路径、账号、程序输出和异常原文不进日志。

## 验证范围

`pnpm test` 涵盖消息、路径、设置、日志、程序授权和恢复等单元测试。版本检查和转接器工厂测试仅使用临时目录内的假程序与假 ACP 对端。

`pnpm test:desktop` 用 Playwright 启动真实 Electron，点击实际界面验证选文件夹、同意、撤回、恢复、模板、终端、文件冲突、设置、托盘、退出和崩溃恢复。临时复制的构建目录用来观测本次启动的进程、托盘菜单和浮层观察开销。文件选择结果、原生确认和外部打开动作由测试代答。关机由 Electron 事件模拟。预览使用回环地址的临时页面，核对会话隔离、权限、下载、截图、提示位置和弹框遮挡。协议边界测试单独构造界面正常操作不会产生的无效消息。

[打包版测试](../apps/desktop/e2e/packaged.ts) 直接启动应用可执行文件。每轮单独创建临时主目录，缩短 PATH 以排除系统 Git，传入无效开发参数，核对 `isPackaged`、实际资料目录和代码目录。检查首次启动、关窗唤回、单实例、退出再开、设置、任务同意和撤回、工具模板、文件保存、终端输入及退出。测试在系统接口处替换开机启动项读写和原生对话框，不改测试机的登录项。AI 模式确认只选取消。[切换测试](../apps/desktop/test/modes.test.ts) 使用假启动回调和没有注册任何 AI 的临时数据库。真实转接器只查入口与依赖解析，绝不运行。结束后删除本轮临时目录，真窗口截图保存在 `release/screenshots/`。

[CI 配置](../.github/workflows/engine.yml) 覆盖 Windows 和 macOS。系统通知实际投递、原生贴靠、真实关机、真实 AI 登录与操作仍需在对应环境另行验收。

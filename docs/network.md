# 网络代理

在「设置 → AI → 网络代理」选跟随系统、不用或自己填。手填示例为 `127.0.0.1:7890`、`http://代理主机:端口`、`https://代理主机:端口`、`socks5://代理主机:端口`。账号和密码可按 URL 规则写在主机前，用 @ 分隔，特殊字符需百分号编码。切换后点保存。点「试一下」会并行向 GitHub 和已装 AI 的官网发 HEAD，不跟随跳转，不发送账号、提示词和项目内容。结果显示响应耗时和线路。官网拒绝 HEAD 不代表登录一定失败。

## 线路

- 环境已指定的代理优先，选「不用」只关闭软件代设的代理。HTTP 与 HTTPS 对应同名变量，小写优先。HTTPS 未设时会参考 ALL_PROXY、HTTP_PROXY。合并原有 NO_PROXY 和回环、私网、链路本地、局域网名称。软件转发时也检查目标和地址，避免不认识网段语法的程序把内网请求交给上游。第三方工具自带代理、明确指定的变量、SSH、直连套接字及浏览器有各自规则，软件不能强制接管。
- 主进程只用 [Electron 的 session.resolveProxy](https://www.electronjs.org/docs/latest/api/session#sesresolveproxyurl) 查当前系统选择，无需注册表或代理软件配置。请求按协议、主机、端口查询，地址中的私密路径和查询参数不交给 PAC。直连、HTTP、HTTPS、SOCKS4、SOCKS5 按返回顺序尝试，只在明确有 DIRECT 后备时才从连接失败的代理改走直连。系统查询失败或 1.8 秒没回答时直连。不为查询代理延迟启动。应用不会改系统设置。
- 主进程只在回环地址开随机端口，使用每次启动随机生成的凭据。新连接重新选择上游，已有连接和进行中的任务不会被关闭。子进程通过 HTTP(S)_PROXY 等变量使用这个端口，解决 PAC 不能写成单个地址、部分软件不认 SOCKS 和避免把上游账号密码交给程序的问题。HTTPS 只建隧道，证书仍由原来的客户端验证。用户明文指定的代理和软件的临时端口都可能被子程序看见，勿随意分享终端环境。
- [Node 24](https://nodejs.org/docs/latest-v24.x/api/http.html#built-in-proxy-support) 的 NODE_USE_ENV_PROXY=1 在启动时启用默认代理。已启动的主进程、引擎和安装工作线程用 24.14 起提供的 setGlobalProxyFromEnv，覆盖默认 HTTP、HTTPS 和内置 fetch。参见 [Undici EnvHttpProxyAgent](https://github.com/nodejs/undici/blob/main/docs/docs/api/EnvHttpProxyAgent.md)。显式 agent:false 和自有连接并不走全局代理。外接工具的 HTTPS 在本地校验 DNS 后，直连时只连该次核验的 IP。经过上游代理时交给它原域名，因为本地解析结果可能被污染，规则代理也要按域名分流。两种情况的 Host、TLS SNI 和证书校验都用原域名，内网服务拿不出对应证书，换了解析结果也收不到请求内容。工具明确填写的本地 HTTP 仍直连。
- 桌面下载、安装、工单、在线语音、GitHub CLI、Git 的 HTTP(S) 传输、AI、登录终端、普通终端、外接命令、准备命令和定时条件共用这套选择。普通设置只写模式和随机引用。手填地址只经私密通道和系统加密存储，不能加密时只在本次内存中使用，重启后须重新填。诊断和回读只显示协议、主机和端口。
- 系统没有代理时，用户自己的终端不带代理变量。软件每 30 秒问一次系统（只查设置，不连网站），开了代理后新开的终端才带。AI 程序始终带上本机端口，中途开关代理不用重开任务。只设了 SOCKS 的 ALL_PROXY 时，HTTP_PROXY 和 HTTPS_PROXY 用本机端口补上，照顾不认 SOCKS 的程序。

## 各家程序公开说明

2026-12-28 按公开材料核对。下表的 HTTP、HTTPS、ALL、NO 分别代表 HTTP_PROXY、HTTPS_PROXY、ALL_PROXY、NO_PROXY。版本、沙箱、插件进程和服务端的实际行为需要单独确认。本次没有启动任何厂商程序。

| 程序 | 可以核实的范围 |
| --- | --- |
| [Codex](https://github.com/openai/codex/blob/main/codex-rs/http-client/src/outbound_proxy.rs) | 官方源码按请求类型读取 HTTP、HTTPS、ALL 和 NO，WebSocket 与 HTTPS 的后备顺序可能不同。未实测锁定版本对代理认证的处理。 |
| [Claude Code](https://code.claude.com/docs/en/network-config) | HTTP、HTTPS、NO，大小写均可。设置 HTTP 代理可带 Basic 凭据，不能假定原生 SOCKS 可用。 |
| [Antigravity](https://antigravity.google/docs/cli/reference/) | [应用说明](https://antigravity.google/docs/troubleshooting/)提到系统代理和 Linux 的 HTTPS、NO。[VS Code 扩展](https://antigravity.google/docs/ide/extensions/vscode/)提到 HTTP、HTTPS、NO。未找到 agy acp 保证使用这些变量的文档。 |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference) | HTTP、HTTPS 可覆盖 proxyUrl，NO 管例外。沙箱还有单独的上游选择，会参考 ALL。 |
| [OpenCode](https://opencode.ai/docs/network/) | HTTP、HTTPS、NO。另开常驻服务需要在服务端设置。 |
| [Grok](https://docs.grok.com/build/enterprise)、[Kiro](https://kiro.dev/docs/cli/installation/) | 两家 CLI 均说明支持 HTTP、HTTPS、NO。 |
| [Kimi Code](https://moonshotai.github.io/kimi-code/en/configuration/env-vars.html) | HTTP、HTTPS、ALL、NO 和小写形式，子程序对 SOCKS 的支持另算。 |
| [Pi](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/settings.md) | httpProxy 对 Pi 自管客户端应用 HTTP 和 HTTPS。 |
| [Qwen](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/settings/)、[Cursor](https://cursor.com/docs/cli/acp)、[Muse](https://meta-models.github.io/muse-code-sdk/1.5/guides/editors-acp/)、[fx](https://fx.sh/docs/using-fx/acp)、[CodeBuddy](https://www.codebuddy.cn/docs/cli/acp)、[TRAE](https://docs.trae.cn/cli_agent-client-protocol) | 未从所查接入文档核实完整变量列表。照常传入标准变量，不能以官网测试代替程序实测。 |

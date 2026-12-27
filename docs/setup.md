# AI 命令行安装和登录

核对日期为 2026-12-27。下列命令摘自厂商的安装文档，未在本机执行。最低版本指使用 ACP 接入时对厂商命令行的要求。厂商文档没有给出数字的地方标为「未查到」。

应用内可用的终端登录命令、环境传递、退出与重新检查见[转接器核对表第 6 节](adapters.md#6-登录取消和存储)。登录入口只对启用且版本可用的内置程序开放。

## Codex

[OpenAI 安装说明](https://github.com/openai/codex#installing-and-running-codex-cli)给出的 Windows 命令如下。

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"
```

macOS 和 Linux 使用以下命令。

```sh
curl -fsSL https://chatgpt.com/codex/install.sh | sh
```

[首次运行](https://developers.openai.com/codex/cli/)时启动 `codex`，选择使用 ChatGPT 登录，按提示完成授权。[codex-acp 2.18.0 的版本声明](https://github.com/agentclientprotocol/codex-acp/blob/v2.18.0/package.json)将外部 Codex 的最低版本定为 **0.166.0**。[转接器说明](https://github.com/agentclientprotocol/codex-acp/blob/v2.18.0/README.md)说明了如何用 `CODEX_PATH` 指定程序。

## Claude Code

[Anthropic 安装说明](https://code.claude.com/docs/en/setup#install-claude-code)给出的 Windows PowerShell 命令如下。

```powershell
irm https://claude.ai/install.ps1 | iex
```

macOS 和 Linux 使用以下命令。

```sh
curl -fsSL https://claude.ai/install.sh | bash
```

首次启动 `claude` 后按提示在浏览器完成本人账号认证。再次登录可在会话里输入 `/login`，见[官方快速入门](https://code.claude.com/docs/en/quickstart)。[claude-agent-acp 0.120.1 的版本声明](https://github.com/agentclientprotocol/claude-agent-acp/blob/v0.120.1/package.json)将外部 Claude Code 的最低版本定为 **2.1.327**。[转接器说明](https://github.com/agentclientprotocol/claude-agent-acp/blob/v0.120.1/README.md)使用 `CLAUDE_CODE_EXECUTABLE` 指定程序。

## Antigravity

[Google 安装说明](https://antigravity.google/docs/getting-started/?platform=windows)给出的 Windows PowerShell 命令如下。

```powershell
irm https://antigravity.google/cli/install.ps1 | iex
```

macOS 和 Linux 使用以下命令。

```sh
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

按 [Google 的 ACP 文档](https://antigravity.google/docs/ide/extensions/acp/)，本地命令为 `agy acp`。可在交互式 `agy` 会话登录，个人 Google 账号也可使用 `agy acp --login`。ACP 最低版本未查到，官方建议用 `agy acp --help` 检查已装版本是否提供该功能。

## WorkBuddy 所用的 CodeBuddy Code

[腾讯安装指南](https://www.codebuddy.cn/docs/cli/installation)给出的 Windows PowerShell 命令如下。

```powershell
irm https://www.codebuddy.cn/cli/install.ps1 | iex
```

macOS 和 Linux 使用以下命令。

```sh
curl -fsSL https://www.codebuddy.cn/cli/install.sh | bash
```

[首次启动](https://www.codebuddy.cn/docs/cli/quickstart)时运行 `codebuddy`，选择登录方式后在浏览器完成认证。[命令行参考](https://www.codebuddy.cn/docs/cli/cli-reference)给出的标准输入输出接入命令是 `codebuddy --acp`。ACP 最低版本未查到。

## Trae

[TRAE CLI 快速开始](https://docs.trae.cn/cli_get-started-with-trae-cli)给出的 Windows PowerShell 命令如下。

```powershell
irm https://trae.cn/trae-cli/install.ps1 | iex
```

macOS 和 Linux 使用以下命令。

```sh
sh -c "$(curl -fsSL https://trae.cn/trae-cli/install.sh)"
```

首次启动 `traecli` 后按引导使用个人或企业账号登录，重新登录可用 `/login`。[TRAE 的 ACP 文档](https://docs.trae.cn/cli_agent-client-protocol)给出的接入命令是 `traecli acp serve`，客户端应以初始化响应里的 `authMethods` 为准。ACP 最低版本未查到。

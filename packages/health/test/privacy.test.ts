import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { dictionaryRequest } from "../src/desktop.ts";

// Inventory the runtime source, not example addresses from tests or the mock.
// Check each destination in its owning file, so a documentation URL cannot
// silently turn into a network endpoint in a different component.
// Includes the bundled AI catalogue, example addresses and local resources.
// The Git client talks to the remote chosen by the user, not a fixed URL.
// Its network() call sites are registered separately from JavaScript fetch.
const urls: Record<string, string[]> = {
  "apps/ui/src/panels/Devices/text.ts": [
    "https://apps.apple.com/app/xcode/id497799835",
    "https://developer.apple.com/documentation/xcode/downloading-and-installing-additional-xcode-components",
    "https://developer.android.com/studio",
    "https://developer.android.com/studio/run/managing-avds",
  ],
  // The sender's contact inside a push message. Nothing requests it.
  "packages/remote-notice/src/push.ts": ["https://github.com/ninjaz0/olivercode"],
  "apps/host/src/service.ts": ["http://schemas.microsoft.com/windows/2004/02/mit/task"],
  "packages/remote/src/routes.ts": [
    `http://127.0.0.1:\${port}`,
    `https://\${name}`,
    `https://\${domain}:\${port}`,
    `http://\${address}:\${port}`,
  ],
  "packages/schedules/src/flows/hooks.ts": [
    `http://127.0.0.1:\${this.port}/hook/\${route.address}`,
  ],
  "packages/contracts/src/text-services.ts": [
    "https://api.openai.com/v1",
    "https://api.anthropic.com/v1",
    "https://openrouter.ai/api/v1",
    "http://127.0.0.1:11434/v1",
  ],
  "packages/contracts/src/network.ts": [`http://\${input}`],
  "apps/desktop/src/network/relay.ts": [
    `http://\${address}`,
    `https://\${address}`,
    `http://oc:\${token}@127.0.0.1:\${address.port}`,
  ],
  "apps/desktop/src/network/index.ts": [
    "https://chatgpt.com",
    "https://claude.ai",
    "https://antigravity.google",
    "https://github.com/features/copilot",
    "https://opencode.ai",
    "https://kiro.dev",
    "https://grok.com",
    "https://cursor.com",
    "https://pi.dev",
    "https://dev.meta.ai",
    "https://fx.sh",
    "https://qwen.ai",
    "https://kimi.com",
    "https://www.codebuddy.cn",
    "https://www.trae.cn",
    "https://github.com",
  ],
  // The local editor can prefill one of these addresses. No background refresh.
  "apps/ui/src/pages/settings/tools/catalog.ts": [
    "https://mcp.notion.com/mcp",
    "https://mcp.linear.app/mcp",
    "https://mcp.sentry.dev/mcp",
    "https://mcp.context7.com/mcp",
    "https://developers.openai.com/mcp",
  ],
  // A bare proxy address is parsed locally, without contacting it.
  "packages/connect/src/transport.ts": [`http://\${value}`],
  "packages/connect/src/read.ts": ["https://api.githubcopilot.com/mcp/"],
  "packages/connect/src/login.ts": [`http://127.0.0.1:\${addr.port}/callback`],
  // Only after the user picks an online voice service and allows it.
  "packages/speech/src/cloud.ts": [
    "https://api.openai.com/v1/audio/",
    "https://api.grok.com/v1/",
    "https://openrouter.ai/api/v1/audio/",
    "https://api.elevenlabs.io/v1/",
  ],
  "packages/speech/src/melo.ts": [
    "https://huggingface.co/csukuangfj/vits-melo-tts-zh_en",
    "https://huggingface.co/myshell-ai/MeloTTS-Chinese",
  ],
  // The user's own GitHub site: opened by a click, or read by the signed-in gh program.
  // The page of a local server the user started, opened by a click.
  "apps/ui/src/pages/task/Output.tsx": [`http://\${family`],
  "apps/ui/src/pages/git/links.ts": [`https://\${repo.host}/\${repo.owner}/\${repo.name}`],
  "apps/ui/src/pages/pr/Details.tsx": [
    `https://\${scope.repo.host}/\${scope.repo.owner}/\${scope.repo.name}/pull/\${d.number}`,
  ],
  "apps/ui/src/app/organize/copy.ts": [
    `https://\${repo.host}/\${repo.owner}/\${repo.name}/pull/\${number}`,
  ],
  "apps/ui/src/pages/pr/Settings.tsx": [`https://\${host}/login/device`],
  "apps/ui/src/pages/pr/TaskActions.tsx": [
    `https://\${scope.repo.host}/\${scope.repo.owner}/\${scope.repo.name}.git`,
  ],
  "apps/ui/src/pages/pr/text.ts": [
    "https://github.com/team/project/pull/42",
    "https://bitbucket.org",
    "https://dev.azure.com",
    "https://git.cafe",
    "https://cursor.com",
    "https://source.tanstack.com",
    "https://gitlab.com",
  ],
  "packages/forge/src/sites/origin.ts": ["https://cursor.com"],
  "packages/forge/src/sites/tanstack.ts": ["https://source.tanstack.com"],
  "packages/forge/src/sites/azure.ts": ["https://dev.azure.com"],
  "packages/forge/src/sites/bitbucket.ts": [
    "https://bitbucket.org",
    "https://api.bitbucket.org/2.0",
  ],
  "packages/forge/src/install.ts": [`https://github.com/cli/cli/releases/download/v\${release}/`],
  "packages/forge/src/local.ts": [
    `https://\${s.repo.host}/\${s.repo.owner}/\${s.repo.name}.git`,
    `https://\${repo.host}`,
    `https://\${repo.host}/`,
  ],
  "apps/ui/src/pages/issues/text.ts": ["https://站点名称.atlassian.net"],
  "apps/ui/src/pages/settings/Management.tsx": ["https://github.com/ninjaz0/olivercode"],
  "apps/ui/src/pages/settings/remote/Setup.tsx": ["https://tailscale.com/download"],
  "apps/ui/src/pages/settings/health/Licenses.tsx": [`https://www.npmjs.com/package/\${name}`],
  "apps/ui/src/panels/TerminalPanel/text.ts": ["http://localhost:5173/demo"],
  "apps/ui/src/panels/WebPanel/address.ts": [
    `http://\${value}`,
    "https://www.bing.com/search?q={q}",
    "https://www.baidu.com/s?wd={q}",
    "https://www.google.com/search?q={q}",
  ],
  "packages/agents/src/vendors/buddy.ts": [
    "https://www.codebuddy.cn/docs/cli/acp",
    "https://www.codebuddy.cn/cli/install",
  ],
  "packages/agents/src/vendors/copilot.ts": [
    "https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server",
  ],
  "packages/agents/src/vendors/cursor.ts": ["https://cursor.com/docs/cli/acp"],
  "packages/agents/src/vendors/fx.ts": ["https://fx.sh/docs/using-fx/acp"],
  "packages/agents/src/vendors/grok.ts": ["https://docs.grok.com/build/cli/headless-scripting"],
  "packages/agents/src/vendors/kimi.ts": [
    "https://moonshotai.github.io/kimi-code/en/reference/kimi-acp.html",
  ],
  "packages/agents/src/vendors/kiro.ts": ["https://kiro.dev/docs/cli/acp/"],
  "packages/agents/src/vendors/muse.ts": [
    "https://meta-models.github.io/muse-code-sdk/1.5/guides/editors-acp/",
  ],
  "packages/agents/src/vendors/opencode.ts": ["https://opencode.ai/docs/cli/acp/"],
  "packages/agents/src/vendors/pi.ts": [
    "https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md",
  ],
  "packages/agents/src/vendors/qwen.ts": [
    "https://qwenlm.github.io/qwen-code-docs/en/users/quickstart/",
  ],
  "packages/agents/src/vendors/trae.ts": [
    "https://docs.trae.cn/cli_agent-client-protocol",
    "https://trae.cn/trae-cli/install",
  ],
  "packages/engine/src/prices.ts": [
    "https://developers.openai.com/api/docs/pricing.md",
    "https://developers.openai.com/api/docs/models/gpt-5.3-codex",
    "https://platform.claude.com/docs/en/about-claude/pricing",
    "https://www.chinamoney.com.cn/chinese/ccprnoticecontent/index.html?searchDate=2026-12-25",
  ],
  "packages/git/src/access.ts": [`https://\${authority}.helper=\${command}`],
  "packages/git/src/filters.ts": ["https://git-lfs.github.com/spec/v1\\noid"],
  "packages/health/src/desktop.ts": ["https://redirector.gvt1.com/edgedl/chrome/dict/"],
  "packages/issues/src/github.ts": [`https://\${input.host}`],
  "packages/issues/src/transport.ts": [`https://\${site(input.site)}`, "https://api.linear.app"],
  "packages/setup/src/catalog.ts": [
    "https://github.com",
    "https://release-assets.githubusercontent.com",
  ],
  "packages/setup/src/install.ts": [
    "https://chatgpt.com",
    "https://releases.openai.com",
    "https://claude.ai",
    "https://downloads.claude.ai",
  ],
  "packages/setup/src/programs.ts": [
    "https://chatgpt.com/codex/install",
    "https://claude.ai/install",
    "https://antigravity.google/cli/install",
  ],
  "packages/setup/src/registry.ts": [
    "https://github.com/tao12345666333/amp-acp",
    "https://antigravity.google/docs/ide/extensions",
    "https://www.augmentcode.com/",
    "https://github.com/autohandai/code-cli/blob/main/docs/guides/ACP.md",
    "https://bob.ibm.com",
    "https://github.com/agentclientprotocol/claude-agent-acp",
    "https://cline.bot/cli",
    "https://www.codebuddy.cn/cli/",
    "https://github.com/agentclientprotocol/codex-acp",
    "https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code",
    "https://corust.ai/",
    "https://crow-ai.dev",
    "https://cursor.com/docs/cli/acp",
    "https://docs.langchain.com/oss/javascript/deepagents/overview",
    "https://docs.devin.ai/cli",
    "https://dimagent.cn/",
    "https://dirac.run",
    "https://factory.ai/product/cli",
    "https://fast-agent.ai",
    "https://geminicli.com",
    "https://github.com/features/copilot/cli/",
    "https://docs.gitlab.com/user/gitlab_duo_cli/use/#use-the-gitlab-duo-cli-in-an-acp-client",
    "https://github.com/stefandevo/glm-acp-agent",
    "https://block.github.io/goose/",
    "https://x.ai/cli",
    "https://harnlang.com",
    "https://junie.jetbrains.com",
    "https://kilo.ai/",
    "https://kimchi.dev",
    "https://moonshotai.github.io/kimi-cli/",
    "https://moonshotai.github.io/kimi-code/",
    "https://kiro.dev/docs/cli/acp/",
    "https://agent.minimax.io",
    "https://github.com/femto/minion-code",
    "https://mistral.ai/products/vibe",
    "https://dev.meta.ai/docs/muse-code",
    "https://www.compassap.ai/portfolio/nova.html",
    "https://opencode.ai",
    "https://github.com/svkozak/pi-acp",
    "https://poolside.ai",
    "https://qoder.com",
    "https://qwenlm.github.io/qwen-code-docs/en/users/overview",
    "https://github.com/getsigit/sigit",
    "https://stakpak.dev",
    "https://github.com/vinhnx/VTCode/blob/main/docs/guides/zed-acp.md",
    "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.2-5702762789470208/windows-x64/cli_windows_x64.exe",
    "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.2-5702762789470208/windows-arm/cli_windows_arm64.exe",
    "https://gitlab.com/api/v4/projects/46519181/packages/generic/duo-cli/10.11.0/duo-darwin-arm64",
    "https://gitlab.com/api/v4/projects/46519181/packages/generic/duo-cli/10.11.0/duo-darwin-x64-baseline",
    "https://gitlab.com/api/v4/projects/46519181/packages/generic/duo-cli/10.11.0/duo-linux-arm64",
    "https://gitlab.com/api/v4/projects/46519181/packages/generic/duo-cli/10.11.0/duo-linux-x64",
    "https://gitlab.com/api/v4/projects/46519181/packages/generic/duo-cli/10.11.0/duo-windows-arm64.exe",
    "https://gitlab.com/api/v4/projects/46519181/packages/generic/duo-cli/10.11.0/duo-windows-x64-baseline.exe",
    "https://github.com/getsigit/sigit/releases/download/v1.7.13/sigit-linux-arm64",
    "https://github.com/getsigit/sigit/releases/download/v1.7.13/sigit-linux-amd64",
    "https://github.com/getsigit/sigit/releases/download/v1.7.13/sigit-win-arm64.exe",
    "https://github.com/getsigit/sigit/releases/download/v1.7.13/sigit-win-amd64.exe",
    "https://gitlab.com/api/v4/projects/46519181/packages/generic/duo-cli/10.10.0/duo-darwin-arm64",
    "https://gitlab.com/api/v4/projects/46519181/packages/generic/duo-cli/10.10.0/duo-darwin-x64-baseline",
    "https://gitlab.com/api/v4/projects/46519181/packages/generic/duo-cli/10.10.0/duo-linux-arm64",
    "https://gitlab.com/api/v4/projects/46519181/packages/generic/duo-cli/10.10.0/duo-linux-x64",
    "https://gitlab.com/api/v4/projects/46519181/packages/generic/duo-cli/10.10.0/duo-windows-arm64.exe",
    "https://gitlab.com/api/v4/projects/46519181/packages/generic/duo-cli/10.10.0/duo-windows-x64-baseline.exe",
    "https://github.com/getsigit/sigit/releases/download/v1.7.12/sigit-linux-arm64",
    "https://github.com/getsigit/sigit/releases/download/v1.7.12/sigit-linux-amd64",
    "https://github.com/getsigit/sigit/releases/download/v1.7.12/sigit-win-arm64.exe",
    "https://github.com/getsigit/sigit/releases/download/v1.7.12/sigit-win-amd64.exe",
    "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/windows-x64/cli_windows_x64.exe",
    "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/windows-arm/cli_windows_arm64.exe",
  ],
  "packages/setup/src/updates.ts": [
    `https://registry.npmjs.org/\${pkg}/latest`,
    "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json",
  ],
  "packages/speech/src/model.ts": [
    "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17",
    "https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/73eca47697f980daa3d16112404174b6b950b514/",
    "https://raw.githubusercontent.com/snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/src/silero_vad/data/silero_vad_16k_op15.onnx",
    "https://modelscope.cn/models/iic/SenseVoiceSmall",
    "https://github.com/snakers4/silero-vad",
    "https://github.com/snakers4/silero-vad/blob/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/LICENSE",
    "https://github.com/QwenAudio/SenseVoice/blob/58bdc28d09728044675b405791e5188e28a0213c/MODEL_LICENSE.md",
  ],
};
const calls: Record<string, string[]> = {
  "apps/ui/src/panels/Devices/Setup.tsx": ["openUrl("],
  "packages/usage/src/balances.ts": ["fetch"],
  "packages/vaults/src/connect.ts": ["fetch"],
  "packages/remote-notice/src/index.ts": ["fetch"],
  "apps/remote-web/src/platform.ts": ["fetch"],
  "apps/remote-web/src/sw.js": ["fetch"],
  "apps/host/src/channel.ts": ["node:net"],
  "packages/remote/web/client.ts": ["fetch"],
  "packages/remote/src/computers/route.ts": ["node:http", "node:https", "node:net"],
  "packages/remote/src/listener.ts": ["node:http", "node:https", "node:net"],
  "packages/remote/src/network.ts": ["node:net"],
  "packages/schedules/src/flows/hooks.ts": ["node:http"],
  "apps/desktop/src/network/relay.ts": ["node:http", "node:net"],
  "apps/desktop/src/network/dial.ts": [
    "node:dns",
    "node:http",
    "node:https",
    "node:net",
    "node:tls",
  ],
  "apps/desktop/src/network/index.ts": ["node:http", "node:https", "node:tls"],
  "apps/desktop/src/network/routes.ts": ["node:dns", "node:net"],
  "apps/desktop/src/worker.ts": ["node:http"],
  "packages/launcher/pinned.ts": ["node:http", "node:net", "node:tls"],
  "packages/connect/src/login.ts": ["node:http"],
  "packages/connect/src/network.ts": ["node:dns", "node:http", "node:https", "node:net"],
  "apps/desktop/src/bridge.ts": [
    "openExternal(",
    "openExternal(",
    "openUrl(",
    "openExternal(",
    "openExternal(",
  ],
  "apps/desktop/src/assembly.ts": ["fetch"],
  "apps/desktop/src/main.ts": ["loadURL(", "loadURL(", "loadURL("],
  "apps/desktop/src/pages.ts": ["setSpellCheckerDictionaryDownloadURL("],
  "apps/desktop/src/preview.ts": ["loadURL(", "loadURL(", "loadURL("],
  "apps/desktop/src/probe.ts": ["node:http"],
  // Tool documents remove WebSocket before running isolated markup.
  "apps/desktop/src/tool-documents.ts": ["WebSocket"],
  "apps/desktop/src/visual.ts": ["loadURL("],
  "apps/desktop/src/windows/index.ts": ["loadURL("],
  "apps/ui/src/pages/git/RepoLinks.tsx": ["openUrl("],
  "apps/ui/src/pages/pr/Details.tsx": ["openUrl("],
  "apps/ui/src/pages/auto/flows/History.tsx": ["openUrl("],
  "apps/ui/src/pages/pr/Settings.tsx": ["openUrl("],
  "packages/forge/src/sites/connection.ts": ["fetch"],
  "packages/forge/src/install.ts": ["fetch"],
  "apps/ui/src/pages/issues/Detail.tsx": ["openUrl("],
  "apps/ui/src/pages/settings/Management.tsx": ["openUrl("],
  "apps/ui/src/pages/settings/remote/Setup.tsx": ["openUrl("],
  "apps/ui/src/pages/settings/ai/Catalog.tsx": ["openUrl("],
  "apps/ui/src/pages/settings/voice/Model.tsx": ["openUrl("],
  "apps/ui/src/pages/task/MarkdownText.tsx": ["openUrl("],
  "apps/ui/src/panels/FilesPanel/Pdf.tsx": ["fetch"],
  "apps/ui/src/panels/TerminalPanel/Console.tsx": ["openUrl("],
  "apps/ui/src/panels/WebPanel.tsx": ["openUrl("],
  "packages/git/src/projects.ts": ["network(", "network(", "network("],
  "packages/git/src/pull.ts": ["network("],
  "packages/git/src/replay.ts": ["network("],
  "packages/git/src/remote.ts": ["network(", "network(", "network(", "network("],
  "packages/mcp/src/bridge.ts": ["node:net"],
  "packages/mcp/src/index.ts": ["node:net"],
  "packages/setup/src/catalog.ts": ["fetch"],
  "packages/setup/src/install.ts": ["fetch"],
  "packages/setup/src/updates.ts": ["fetch"],
  "apps/desktop/src/speechMain.ts": ["fetch"],
  "packages/speech/src/cloud.ts": ["fetch"],
  "packages/text/src/network.ts": ["fetch"],
  "packages/speech/src/download.ts": ["fetch"],
};

test("登记运行时代码的联网地址和调用点，变更时同步核对隐私说明", () => {
  const cwd = resolve(import.meta.dirname, "../../..");
  const files = globSync(
    [
      "apps/*/src/**/*.{ts,tsx,mjs,js}",
      "packages/*/src/**/*.{ts,tsx,mjs,js}",
      "packages/launcher/*.ts",
      "packages/remote/web/*.ts",
    ],
    { cwd },
  );
  const foundUrls: Record<string, string[]> = {};
  const foundCalls: Record<string, string[]> = {};
  for (const path of files) {
    const file = path.replaceAll("\\", "/");
    if (file.includes("/mock/") || file.includes(".test.")) continue;
    const src = readFileSync(resolve(cwd, path), "utf8").replace(/^\s*\/\/.*$/gm, "");
    const names = new Set<string>();
    for (const match of src.matchAll(/(?:https?|wss?):\/\/[^"'`\s]+/gi)) names.add(match[0]);
    if (names.size) foundUrls[file] = [...names];
    const sites = src.match(
      /\b(?:fetch\b(?=\s*[(,;])|network\(|WebSocket|EventSource|sendBeacon|XMLHttpRequest|crashReporter|loadURL\(|openExternal\(|openUrl\(|setSpellCheckerDictionaryDownloadURL\(|node:(?:https?|net|dgram|tls|dns)\b)/g,
    );
    if (sites) foundCalls[file] = sites;
  }
  assert.deepEqual(foundUrls, urls);
  assert.deepEqual(foundCalls, calls);
});
test("只给浏览器内部的英语词典下载放行，网页本身不能借此联网", () => {
  const request = {
    method: "GET",
    url: "https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-1.bdic",
  };
  assert.equal(dictionaryRequest(request), true);
  assert.equal(dictionaryRequest({ ...request, webContentsId: 12 }), false);
  assert.equal(dictionaryRequest({ ...request, method: "POST" }), false);
  assert.equal(
    dictionaryRequest({ ...request, url: request.url.replace("gvt1.com", "gvt1.com.invalid") }),
    false,
  );
  assert.equal(dictionaryRequest({ ...request, url: request.url.replace("en-us", "fr") }), false);
});

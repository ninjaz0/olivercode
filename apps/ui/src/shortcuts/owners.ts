// Heuristic only. The renderer neither enumerates installed apps nor registers
// global shortcuts to probe availability. Versions and user settings differ.
const windows: Record<string, string> = {
  "Ctrl+Alt+A": "QQ、微信、企业微信",
  "Ctrl+Alt+Z": "QQ",
  "Ctrl+Alt+Q": "QQ",
  "Alt+Z": "NVIDIA",
  "Ctrl+Alt+W": "微信、企业微信",
  "Ctrl+Shift+A": "钉钉、企业微信",
  "Ctrl+Shift+D": "钉钉",
  "Ctrl+Alt+D": "钉钉",
  "Ctrl+Shift+X": "飞书",
  "Ctrl+Alt+F": "飞书",
  "Ctrl+Shift+L": "飞书",
  "Ctrl+Alt+S": "钉钉、企业微信",
  "Ctrl+Alt+E": "企业微信",
  "Ctrl+Alt+X": "企业微信",
  "Ctrl+Shift+W": "企业微信",
  "Ctrl+Space": "搜狗输入法、微软拼音",
  "Shift+Space": "搜狗输入法、微软拼音",
  "Ctrl+Shift+F": "搜狗输入法、微软拼音",
  "Ctrl+Shift+M": "微软拼音",
  "Ctrl+.": "搜狗输入法、微软拼音",
  "Ctrl+Shift+Y": "搜狗输入法",
  "Ctrl+Shift+E": "搜狗输入法",
};
const macOS: Record<string, string> = {
  "Ctrl+Meta+A": "QQ、微信、企业微信",
  "Ctrl+Meta+Z": "QQ",
  "Ctrl+Meta+W": "微信、企业微信",
  "Meta+Shift+A": "钉钉",
  "Meta+Shift+D": "钉钉",
  "Meta+Shift+X": "飞书",
  "Ctrl+Meta+F": "飞书、macOS",
  "Ctrl+Meta+E": "企业微信",
  "Ctrl+Space": "搜狗输入法、macOS",
  "Shift+Space": "搜狗输入法",
  "Ctrl+Shift+F": "搜狗输入法",
};
export function commonOwners(chord: string | null | undefined, mac: boolean) {
  return chord ? (mac ? macOS : windows)[chord] : undefined;
}

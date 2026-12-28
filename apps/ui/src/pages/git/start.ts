import { credential, type GitPreferences } from "@olivercode/contracts";

export function startOnline(
  prefs: GitPreferences,
  dir: string,
  draft: { base?: { dir: string; branch: string; remote?: boolean }; localStart?: string },
) {
  if (draft.base?.dir === dir) return !!draft.base.remote;
  return !!prefs.remoteStart && draft.localStart !== dir;
}
export function branchWord(text: string) {
  if (
    credential.test(text) ||
    /https?:\/\/|\S+@\S+|(?:token|password|secret|key)\s*[:=]/i.test(text)
  )
    return "task";
  return (
    Array.from(text.trim().split(/\r?\n/)[0] ?? "")
      .slice(0, 30)
      .join("")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "") || "task"
  );
}
export function validStem(name: string) {
  return (
    !!name &&
    name.length <= 128 &&
    /^[\p{L}\p{N}_][\p{L}\p{N}._/-]*$/u.test(name) &&
    !name.includes("..") &&
    name
      .split("/")
      .every(
        (p) =>
          !!p &&
          !p.startsWith(".") &&
          !/\.$|\.lock$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p),
      )
  );
}

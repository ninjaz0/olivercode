// Only inspect pastes in conversation fields. Do not retain clipboard contents.
const token =
  /(?:\b(?:sk-(?:proj-|ant-)?|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|AIza)[\w-]{14,}|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\bBearer\s+[\w./+=-]{16,})/i;
const assignment =
  /(?:^|\n)\s*(?:export\s+)?[\w.-]*(?:api[_-]?key|token|secret|password|passwd|密钥|密码)["']?\s*[:=]\s*["']?[^\s"']{6,}/i;
export function looksLikeSecret(value: string) {
  return (
    token.test(value) ||
    assignment.test(value) ||
    value.split(/\r?\n/).some((line) => {
      const item = line.trim();
      return /^[\w+/=-]{32,256}$/.test(item) && /[A-Za-z]/.test(item) && /\d/.test(item);
    })
  );
}

import type { GitConnection } from "@olivercode/contracts";

// GitHub 官方公钥指纹，2026-12-28 核对。仅适用于 github.com 的标准 SSH 端口。
// https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints
const published = new Set([
  "ssh-rsa SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
  "ecdsa-sha2-nistp256 SHA256:p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM",
  "ssh-ed25519 SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU",
]);

export function githubKeys(info: Pick<GitConnection, "host" | "method" | "fingerprints">) {
  if (info.method !== "ssh" || !/^github\.com(?::22)?$/i.test(info.host)) return "manual";
  // Git pins every key returned by the scan, so a single unknown key is enough to stop.
  return info.fingerprints.length && info.fingerprints.every((key) => published.has(key))
    ? "match"
    : "mismatch";
}

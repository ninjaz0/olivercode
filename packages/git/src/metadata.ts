import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { credential } from "@olivercode/contracts";
import { validPath } from "@olivercode/snapshots";
import { checkedOid, digest, fail, type Input, identity, refName, stat } from "./process.ts";
import { address } from "./remote.ts";
import { current, get, type Host, type Repo } from "./repo.ts";

export async function writingContext(r: Repo, input: Input<"writingContext">) {
  const base = input.base ? refName(input.base) : "HEAD";
  const raw = await r.git.text(r.root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`], {
    accept: [1],
  });
  if (!raw) return { titles: [] };
  const tip = checkedOid(raw);
  const titles = input.history
    ? (
        await r.git.text(r.root, [
          "log",
          "--no-notes",
          "--no-show-signature",
          "-5",
          "--format=%s",
          tip,
        ])
      )
        .split("\n")
        .filter((s) => s && !credential.test(s))
        .map((s) => s.slice(0, 200))
    : [];
  if (!input.base) return { tip, titles };
  const files = await r.git.text(r.root, [
    "ls-tree",
    "-z",
    tip,
    "--",
    ...[".github/", "", "docs/"].flatMap((dir) =>
      ["PULL_REQUEST_TEMPLATE.md", "pull_request_template.md"].map((file) => dir + file),
    ),
  ]);
  const blob = files
    .split("\0")
    .find((line) => /^100(?:644|755) blob /.test(line))
    ?.split(/[\t ]/)[2];
  if (!blob) return { tip, titles };
  const template = await r.git.text(r.root, ["cat-file", "blob", checkedOid(blob)], {
    limit: 256 * 1024,
  });
  return {
    tip,
    titles,
    template:
      template.length <= 60000 && !credential.test(template) && !template.includes("\0")
        ? template
        : undefined,
  };
}

// Resolve Git's ./ and ../ relative to the remote repository directory.
// Never run 'submodule update' or trust update commands from .gitmodules.
function resolveSource(r: Repo, url: string) {
  if (!/^\.{1,2}\//.test(url)) return url;
  const origin = get(r, "remote.origin.url") ?? fail("no_remote");
  const parts = origin.match(/^((?:https|ssh):\/\/[^/]+\/|[\w.-]+@[\w.-]+:)(.+?)\/?$/);
  if (!parts) fail("invalid_url");
  const path = (parts[2] ?? "").split("/");
  for (const p of url.split("/")) {
    if (p === "..") {
      if (!path.pop()) fail("invalid_url");
    } else if (p !== ".") path.push(p);
  }
  return parts[1] + path.join("/");
}
export async function submodules(host: Host, r: Repo) {
  if (r.readOnly !== "submodules" && r.readOnly !== "sparse") return [];
  const { head } = await current(r);
  if (!head) return [];
  const input = await r.git.text(r.root, ["cat-file", "blob", `${head}:.gitmodules`], {
    limit: 1024 * 1024,
    accept: [128],
  });
  if (!input) return [];
  const raw = await r.git.text(r.root, ["config", "--no-includes", "--file", "-", "--list", "-z"], {
    input,
  });
  const config = new Map<string, string>();
  for (const pair of raw.split("\0")) {
    const i = pair.indexOf("\n");
    if (i > 0) config.set(pair.slice(0, i), pair.slice(i + 1));
  }
  const paths = new Map<string, string>();
  for (const [key, path] of config) {
    if (!key.startsWith("submodule.") || !key.endsWith(".path")) continue;
    const url = config.get(`${key.slice(0, -4)}url`);
    if (url) paths.set(path, url);
  }
  const omitted = new Set(
    r.readOnly === "sparse"
      ? (await r.git.text(r.root, ["ls-files", "-t", "-z"]))
          .split("\0")
          .filter((x) => x.startsWith("S "))
          .map((x) => x.slice(2))
      : [],
  );
  const tree = await r.git.text(r.root, ["ls-tree", "-r", "-z", head]);
  const plans = [];
  for (const entry of tree.split("\0")) {
    const m = /^160000 commit ([a-f0-9]+)\t(.+)$/.exec(entry);
    if (!m?.[2]) continue;
    const path = m[2],
      source = paths.get(path);
    if (!source || !validPath(path, "win32") || /[\p{Cc}\p{Bidi_Control}]/u.test(path))
      fail("unsafe_path");
    if (omitted.has(path)) continue;
    const commit = checkedOid(m[1] ?? "");
    const { url } = await address(host, resolveSource(r, source));
    const dest = join(r.root, path),
      parent = dirname(dest),
      name = basename(dest);
    const parentId = await identity(parent);
    const folder = (await stat(dest)) ? await identity(dest) : undefined;
    const exists = !!folder && (await readdir(dest)).length > 0;
    const version = digest([r.stamp, head, path, url, commit, parentId, folder, exists]);
    plans.push({
      info: { planId: randomUUID(), version, path, url, commit, exists },
      parent,
      name,
      empty: folder,
    });
  }
  return plans;
}

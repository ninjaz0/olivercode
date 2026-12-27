import { existsSync } from "node:fs";
import { cp, readFile, realpath } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

const manifest = async (dir: string) =>
  JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  };

// A pnpm junction on Windows would point back into dist after moving the
// application. Copy the locked graph as ordinary directories. Share identical
// packages at the root and keep conflicts (notably the two ACP SDKs) local.
export async function copyAdapters(src: string, out: string) {
  const store = await realpath(join(src, "node_modules", ".pnpm"));
  const copied = new Map<string, string>();
  async function visit(parent: string, dest: string, modules: string) {
    const { dependencies, peerDependencies, peerDependenciesMeta } = await manifest(parent);
    for (const name of Object.keys({ ...dependencies, ...peerDependencies })) {
      const path = join(modules, name);
      if (!existsSync(path) && peerDependenciesMeta?.[name]?.optional) continue;
      const source = await realpath(path);
      if (!source.startsWith(store + sep) || relative(modules, path).startsWith(".."))
        throw new Error(`Unexpected adapter path: ${name}`);
      const top = join(out, "node_modules", name);
      if (copied.get(top) === source) continue;
      const target = copied.has(top) ? join(dest, "node_modules", name) : top;
      copied.set(target, source);
      await cp(source, target, {
        recursive: true,
        filter: (path) => !/\.(?:map|d\.[cm]?ts)$/.test(path),
      });
      const siblings = name.startsWith("@") ? dirname(dirname(source)) : dirname(source);
      await visit(source, target, siblings);
    }
  }
  await visit(src, out, join(src, "node_modules"));
}

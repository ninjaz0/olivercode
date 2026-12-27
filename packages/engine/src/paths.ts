import { dirname, join, posix, relative, win32 } from "node:path";
import { canonical, keyForRoot as pathKey } from "@olivercode/snapshots";

export { pathKey };
export function overlaps(a: string, b: string, platform: NodeJS.Platform = process.platform) {
  const api = platform === "win32" ? win32 : posix;
  const rel = api.relative(pathKey(a, platform), pathKey(b, platform));
  return (
    !api.isAbsolute(rel) &&
    (rel === "" ||
      !rel.split(api.sep).includes("..") ||
      rel.split(api.sep).every((p) => p === ".."))
  );
}

// An offline child can still have an aliased parent (including 8.3 names).
// Resolve the existing prefix without creating anything in the project.
export async function missingPath(input: string) {
  let current = input;
  while (dirname(current) !== current) {
    current = dirname(current);
    try {
      return join(await canonical(current), relative(current, input));
    } catch (error) {
      if ((error as Error).message === "invalid_root") throw error;
    }
  }
  return input;
}

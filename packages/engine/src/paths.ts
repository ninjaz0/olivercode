import { posix, win32 } from "node:path";
import { keyForRoot as pathKey } from "@olivercode/snapshots";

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

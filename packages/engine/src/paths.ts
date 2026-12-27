import { posix, win32 } from "node:path";
export function pathKey(path: string, platform: NodeJS.Platform = process.platform) {
  const windows = platform === "win32";
  const api = windows ? win32 : posix;
  let key = api.normalize(path);
  if (windows)
    key = key
      .replace(/^\\\\\?\\UNC\\/i, "\\\\")
      .replace(/^\\\\\?\\/, "")
      .toLowerCase();
  return key === api.parse(key).root ? key : key.replace(windows ? /\\+$/ : /\/+$/, "");
}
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

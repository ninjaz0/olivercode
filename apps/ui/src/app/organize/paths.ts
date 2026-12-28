// A drive root or a UNC path identifies Windows even in a browser on another OS.
export function pathKey(path: string) {
  return /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path)
    ? path.replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase()
    : path.replace(/\/+$/, "") || "/";
}

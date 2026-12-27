function windows(workDir: string) {
  return /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(workDir);
}

// Only for display and lookup. The files service still checks paths and resolves symlinks.
export function projectPath(workDir: string, path: string) {
  const win = windows(workDir);
  const normalize = (s: string) => (win ? s.replaceAll("\\", "/") : s);
  const base = `${normalize(workDir).replace(/\/+$/, "")}/`;
  let file = normalize(path);
  const key = (s: string) => (win ? s.toLowerCase() : s);
  if (workDir && path && key(file.replace(/\/+$/, "")) === key(base.slice(0, -1))) return ".";
  if (workDir && key(file).startsWith(key(base))) file = file.slice(base.length);
  file = file.replace(/^(?:\.\/)+/, "");
  if (!file || /^(?:\/|\\|[a-z]:)/i.test(file) || file.split(/[\\/]/).includes("..")) return;
  return file;
}

export function displayPath(workDir: string | undefined, path: string) {
  return workDir ? (projectPath(workDir, path) ?? path) : path;
}

export function pathKey(workDir: string, path: string) {
  const relative = displayPath(workDir, path);
  return windows(workDir) ? relative.replaceAll("\\", "/").toLowerCase() : relative;
}

// For short status labels supplied as prose. Never rewrite commands, raw inputs or messages.
export function relativeLabel(workDir: string, label: string) {
  if (!workDir || !label) return label;
  const win = windows(workDir);
  const sep = win ? "[\\\\/]" : "/";
  const base = workDir.replace(win ? /[\\/]+$/ : /\/+$/, "");
  if (!base) return label;
  const pattern = base
    .split(win ? /[\\/]/ : "/")
    .map((s) => s.replace(/[.*+?^$()|[\]\\]/g, "\\$&"))
    .join(sep);
  return label.replace(
    new RegExp(`(^|[\\s「【（(\x60'"“])${pattern}${sep}(?!\\.\\.${sep})`, win ? "gi" : "g"),
    "$1",
  );
}

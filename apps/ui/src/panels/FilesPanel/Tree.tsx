import type { Change, FileItem, Task } from "@olivercode/contracts";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button, Empty, Icon, Spinner } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import type { folderFor } from "./draft.ts";
import { t } from "./text.ts";

type Folder = ReturnType<typeof folderFor>;
type Row = FileItem & { depth: number };
type Listing = { items: FileItem[]; truncated: boolean };
const tags = { added: "A", modified: "M", deleted: "D", renamed: "R" };
function flatten(dirs: Map<string, Listing>, expanded: Set<string>, folder: Folder) {
  const rows: Row[] = [];
  const visited = new Set<string>();
  function add(path: string, depth: number) {
    for (const item of dirs.get(path)?.items ?? []) {
      rows.push({ ...item, depth });
      visited.add(item.path);
      if (item.kind === "dir" && expanded.has(item.path)) add(item.path, depth + 1);
    }
  }
  add("", 0);
  // Deleted or renamed files with an unsaved draft must stay reachable.
  for (const path of folder.drafts.keys()) {
    if (!visited.has(path)) rows.push({ path, name: path, kind: "file", ignored: false, depth: 0 });
  }
  return rows;
}
export function Tree({
  task,
  folder,
  selected,
  pick,
  revision,
  changes,
  refresh,
}: {
  task: Task;
  folder: Folder;
  selected?: string;
  pick: (path: string) => void;
  revision: number;
  changes: Map<string, Change["kind"]>;
  refresh: () => void;
}) {
  const { files } = useClient();
  const root = useRef<HTMLElement>(null);
  const projectDir = task.workDir;
  const [dirs, setDirs] = useState(new Map<string, Listing>());
  const [expanded, setExpanded] = useState(() => new Set(folder.expanded));
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [focus, setFocus] = useState(0);
  const loaded = useRef(-1);
  const rows = useMemo(() => flatten(dirs, expanded, folder), [dirs, expanded, folder]);
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => root.current,
    estimateSize: () => 28,
    overscan: 6,
  });
  const selectedIndex = useMemo(() => rows.findIndex((r) => r.path === selected), [rows, selected]);
  useEffect(() => {
    if (selectedIndex >= 0) {
      setFocus(selectedIndex);
      list.scrollToIndex(selectedIndex, { align: "auto" });
    }
  }, [selectedIndex, list]);
  useEffect(() => {
    const all = loaded.current !== revision;
    const paths = ["", ...expanded].filter((path) => all || !dirs.has(path));
    if (!paths.length) return;
    let disposed = false;
    setBusy(true);
    setError(false);
    void Promise.allSettled(
      paths.map(async (path) => [path, await files.list({ projectDir, path })] as const),
    ).then((results) => {
      if (disposed) return;
      loaded.current = revision;
      setBusy(false);
      setError(results.some((r) => r.status === "rejected"));
      setDirs((prev) => {
        const next = all ? new Map<string, Listing>() : new Map(prev);
        results.forEach((result, i) => {
          if (result.status === "fulfilled") next.set(...result.value);
          else next.set(paths[i] ?? "", { items: [], truncated: false });
        });
        return next;
      });
    });
    return () => {
      disposed = true;
    };
  }, [expanded, revision, files, projectDir, dirs]);
  function toggle(path: string) {
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    folder.expanded = next;
    setExpanded(next);
  }
  function move(index: number) {
    if (index < 0 || index >= rows.length) return;
    setFocus(index);
    list.scrollToIndex(index, { align: "auto" });
    requestAnimationFrame(() =>
      root.current
        ?.querySelector<HTMLButtonElement>(`[data-row="${index}"]`)
        ?.focus({ preventScroll: true }),
    );
  }
  function key(e: KeyboardEvent, index: number, item: Row) {
    if (e.nativeEvent.isComposing) return;
    switch (e.key) {
      case "ArrowUp":
        move(index - 1);
        break;
      case "ArrowDown":
        move(index + 1);
        break;
      case "Home":
        move(0);
        break;
      case "End":
        move(rows.length - 1);
        break;
      case "ArrowRight":
        if (item.kind === "dir" && !expanded.has(item.path)) toggle(item.path);
        else move(index + 1);
        break;
      case "ArrowLeft":
        if (expanded.has(item.path)) toggle(item.path);
        else move(rows.findIndex((r) => r.path === item.path.split("/").slice(0, -1).join("/")));
        break;
      default:
        return;
    }
    e.preventDefault();
  }
  return (
    <div className="files-tree">
      <nav className="tree" ref={root} aria-label={t.tree} aria-busy={busy}>
        <div style={{ height: list.getTotalSize(), position: "relative" }}>
          {list.getVirtualItems().map((v) => {
            const item = rows[v.index];
            if (!item) return null;
            const { path, name, kind, ignored, depth } = item;
            const dir = kind === "dir";
            const change = changes.get(path);
            return (
              <button
                key={path}
                type="button"
                data-row={v.index}
                className={cx(path === selected && "on", ignored && "k2")}
                title={ignored ? `${path} · ${t.ignored}` : path}
                style={{
                  transform: `translateY(${v.start}px)`,
                  paddingLeft: 8 + Math.min(6, depth) * 16,
                }}
                tabIndex={v.index === Math.min(focus, rows.length - 1) ? 0 : -1}
                aria-expanded={dir ? expanded.has(path) : undefined}
                aria-current={selected === path ? "true" : undefined}
                onFocus={() => setFocus(v.index)}
                onKeyDown={(e) => key(e, v.index, item)}
                onClick={() => (dir ? toggle(path) : pick(path))}
              >
                <span className={dir ? "bl" : "k3"}>
                  <Icon
                    size="s"
                    name={
                      dir
                        ? "folder"
                        : kind === "link"
                          ? "link"
                          : /\.(png|jpe?g|webp|gif)$/i.test(name)
                            ? "img"
                            : "file"
                    }
                  />
                </span>
                <bdi className="el">{name}</bdi>
                <span className="sp" />
                {folder.drafts.has(path) && <Icon name="pen" size="xs" />}
                {change && <span className={`tag ${tags[change]}`}>{t.changes[change]}</span>}
              </button>
            );
          })}
        </div>
        {busy && (
          <span className="f">
            <Spinner />
            {t.loading}
          </span>
        )}
        {error && (
          <Empty>
            {t.listError}
            <Button size="sm" onClick={refresh}>
              {t.retry}
            </Button>
          </Empty>
        )}
        {!busy && !error && !rows.length && <Empty>{t.empty}</Empty>}
        {[...dirs.values()].some((x) => x.truncated) && <Empty>{t.limited}</Empty>}
      </nav>
    </div>
  );
}

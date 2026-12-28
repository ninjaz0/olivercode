import type { Attachment, Change, FileContent, Task } from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { useSettings } from "../app/settings.tsx";
import { words as composerText } from "../composer/text.ts";
import { Button, Empty, Icon, IconButton, Spinner } from "../kit/basic.tsx";
import { cx } from "../kit/cx.ts";
import { type Anchor, anchorOf, Popover, useToast } from "../kit/overlay.tsx";
import { Content } from "./FilesPanel/Content.tsx";
import { Draft, folderFor } from "./FilesPanel/draft.ts";
import { Editor } from "./FilesPanel/Editor.tsx";
import { Tree } from "./FilesPanel/Tree.tsx";
import { t } from "./FilesPanel/text.ts";
import "./FilesPanel/style.css";

export interface FilesPanelProps {
  task: Task;
  path?: string;
  onAttach?: (attachment: Attachment, size?: number) => void | boolean | Promise<void>;
}
export function FilesPanel(props: FilesPanelProps) {
  return (
    <Files key={JSON.stringify([props.task.taskId, props.task.workDir, props.path])} {...props} />
  );
}

function Files({ task, path, onAttach }: FilesPanelProps) {
  const { files, shell, engine } = useClient();
  const { settings } = useSettings();
  const projectDir = task.workDir;
  const [folder] = useState(() => {
    const value = folderFor(files, projectDir, task.taskId);
    if (path) {
      value.selected = path;
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) value.expanded.add(parts.slice(0, i).join("/"));
    }
    return value;
  });
  const [selected, setSelected] = useState(folder.selected);
  const [tree, setTree] = useState(!selected);
  const [revision, setRevision] = useState(0);
  const [contentRevision, setContentRevision] = useState(0);
  const [manual, setManual] = useState(false);
  const [changes, setChanges] = useState(new Map<string, Change["kind"]>());
  const [doc, setDoc] = useState<{ path: string; item?: FileContent }>();
  const [draft, setDraft] = useState(() => (selected ? folder.drafts.get(selected) : undefined));
  const [menu, setMenu] = useState<Anchor>();
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const refresh = useCallback(() => {
    setRevision((r) => r + 1);
    setContentRevision((r) => r + 1);
  }, []);
  useEffect(() => {
    let disposed = false;
    const off = files.subscribe((e) => {
      if (e.projectDir !== projectDir) return;
      if (e.watchFailed) setManual(true);
      setRevision((r) => r + 1);
      if (
        !e.paths.length ||
        e.paths.some((p) => selectedRef.current === p || selectedRef.current?.startsWith(`${p}/`))
      )
        setContentRevision((r) => r + 1);
    });
    const watching = files.watch({ projectDir });
    void watching.catch(() => {
      if (!disposed) setManual(true);
    });
    return () => {
      disposed = true;
      off();
      void watching.then(() => files.unwatch({ projectDir })).catch(() => {});
    };
  }, [files, projectDir]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-query changes when the task advances
  useEffect(() => {
    let disposed = false;
    void engine
      .request({ type: "task_changes", taskId: task.taskId })
      .then((r) => {
        if (!disposed && r.type === "task_changes")
          setChanges(new Map(r.changes.map((c) => [c.path, c.kind])));
      })
      .catch(() => {
        if (!disposed && !window.olivercode && projectDir.endsWith("咖啡店网站"))
          setChanges(new Map(Object.entries(t.demoChanges)));
      });
    return () => {
      disposed = true;
    };
  }, [engine, task.taskId, task.updatedAt, projectDir]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: manual refresh and watcher events invalidate the same path
  useEffect(() => {
    if (!selected || draft) return;
    let disposed = false;
    void files.read({ projectDir, path: selected }).then(
      (item) => {
        if (!disposed) setDoc({ path: selected, item });
      },
      () => {
        if (!disposed) setDoc({ path: selected });
      },
    );
    return () => {
      disposed = true;
    };
  }, [files, projectDir, selected, draft, contentRevision]);
  function pick(next: string) {
    folder.selected = next;
    setSelected(next);
    setDraft(folder.drafts.get(next));
    setTree(false);
  }
  function done() {
    if (!selected) return;
    folder.drafts.delete(selected);
    if (folder.selected === selected) {
      setDraft(undefined);
      setDoc(undefined);
      refresh();
    }
  }
  const item = doc?.path === selected ? doc?.item : undefined;
  async function edit() {
    if (!selected || busy) return;
    if (draft) {
      setBusy(true);
      if (await draft.save()) {
        toast(t.saved);
        done();
      }
      setBusy(false);
    } else if (item?.kind === "text" && !item.truncated) {
      const next = new Draft(files, projectDir, selected, item);
      folder.drafts.set(selected, next);
      setDraft(next);
    }
  }
  const windows = projectDir.includes("\\");
  const absolute = selected
    ? projectDir.replace(/[\\/]$/, "") +
      (windows ? "\\" : "/") +
      (windows ? selected.replaceAll("/", "\\") : selected)
    : projectDir;
  async function open(how: "default" | "folder" | "editor" | "copy") {
    if (!selected || busy) return;
    setMenu(undefined);
    setBusy(true);
    try {
      if (how === "copy") {
        await navigator.clipboard.writeText(absolute);
        toast(t.copied);
      } else await shell.openFile({ projectDir, path: selected, with: how });
    } catch {
      toast(how === "copy" ? t.copyError : t.openError);
    } finally {
      setBusy(false);
    }
  }
  async function attach() {
    if (!selected || !onAttach || busy) return;
    setBusy(true);
    try {
      if (draft && !(await draft.save())) {
        toast(t.resolveFirst);
        return;
      }
      // A selection can outlive deletion, loss of trust or replacement by a link.
      const current = await files.read({ projectDir, path: selected });
      if (current.kind === "missing") {
        toast(t.missing);
        return;
      }
      if (current.size > 50 * 1024 * 1024) {
        toast(composerText.bigFile);
        return;
      }
      if ((await onAttach({ type: "file", path: selected }, current.size)) === false) return;
      toast(t.attached);
    } catch {
      toast(t.attachError);
    } finally {
      setBusy(false);
    }
  }
  const prefs = { font: "var(--code-family)", wrap: settings.wrapCode };
  return (
    <div className={cx("files-panel", tree && "show-tree")} data-size={settings.textSize}>
      <Tree {...{ task, folder, selected, pick, revision, changes, refresh }} />
      <div className="files-main">
        <div className="tl">
          <IconButton
            className="files-show"
            icon="folder"
            size="sm"
            label={tree ? t.collapseTree : t.openTree}
            onClick={() => setTree(!tree)}
          />
          {selected && (
            <bdi className="m t12 el k2" title={absolute}>
              {absolute}
            </bdi>
          )}
          <span className="sp" />
          <IconButton icon="reload" size="sm" label={t.refresh} onClick={refresh} />
          {selected && (
            <>
              {onAttach && (
                <Button
                  size="sm"
                  disabled={busy || (!draft && (!item || item.kind === "missing"))}
                  onClick={() => void attach()}
                >
                  <Icon name="at" size="xs" />
                  {t.attach}
                </Button>
              )}
              {(draft || (item?.kind === "text" && !item.truncated)) && (
                <IconButton
                  icon="pen"
                  size="sm"
                  label={draft ? t.finish : t.edit}
                  aria-pressed={!!draft}
                  disabled={busy}
                  onClick={() => void edit()}
                />
              )}
              <IconButton
                icon="ext"
                size="sm"
                label={t.open}
                disabled={busy}
                onClick={(e) => setMenu(anchorOf(e.currentTarget))}
              />
            </>
          )}
        </div>
        {manual && (
          <div role="status" className="files-message">
            {t.watchError}
          </div>
        )}
        {!selected ? (
          <Empty>{t.choose}</Empty>
        ) : draft ? (
          <Editor key={selected} draft={draft} close={done} {...prefs} />
        ) : doc?.path !== selected ? (
          <Empty>
            <Spinner />
            {t.loading}
          </Empty>
        ) : item ? (
          <Content
            key={selected}
            path={selected}
            item={item}
            added={changes.get(selected) === "added"}
            {...prefs}
          />
        ) : (
          <Empty>
            {t.readError}
            <Button onClick={refresh}>{t.retry}</Button>
          </Empty>
        )}
      </div>
      {menu && (
        <Popover
          label={t.open}
          anchor={menu}
          width={196}
          align="end"
          onClose={() => setMenu(undefined)}
        >
          {(
            [
              ["editor", "term", t.editor],
              ["folder", "folder", windows ? t.explorer : t.finder],
              ["default", "ext", t.defaultApp],
              ["copy", "copy", t.copy],
            ] as const
          ).map(([how, icon, label]) => (
            <button key={how} type="button" className="mi" onClick={() => void open(how)}>
              <Icon name={icon} />
              {label}
            </button>
          ))}
        </Popover>
      )}
    </div>
  );
}

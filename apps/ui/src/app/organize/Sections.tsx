import type { Organizer, Task } from "@olivercode/contracts";
import { type DragEvent, useEffect, useMemo, useRef, useState } from "react";
import { Button, Icon, IconButton, Segmented } from "../../kit/basic.tsx";
import { type Anchor, anchorOf, Popover, useToast } from "../../kit/overlay.tsx";
import { useKeys } from "../../shortcuts/useKeys.ts";
import { useClient } from "../client.tsx";
import { command } from "../commands.ts";
import { Dialog } from "../Dialog.tsx";
import { type Heading, type ListItem, pathKey, toggle } from "../list.ts";
import type { useOrdering } from "../Ordering.tsx";
import { go } from "../route.ts";
import { useSettings } from "../settings.tsx";
import { composing, MenuItems, useOperation, useSave } from "../shared.tsx";
import { useApp, useStore } from "../store.ts";
import type { OfferUndo, useTaskMenu } from "../TaskMenu.tsx";
import { text } from "../text.ts";
import { type Badge, defaults, nextOrder } from "./model.ts";
import { o } from "./text.ts";
import "./style.css";

function idOf(row: Heading) {
  return row.path ? `folder-${pathKey(row.path)}` : `group-${row.groupId}`;
}
function Mark({ value, icon }: { value?: Badge; icon: "folder" | "list" }) {
  if (value?.image) return <img width={18} height={18} src={value.image} alt="" />;
  if (value?.text) return <bdi className="oc-emblem el">{value.text}</bdi>;
  return <Icon name={value?.icon ?? icon} size="s" />;
}
async function thumbnail(file: File) {
  if (file.size > 5 * 1024 * 1024 || !/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error();
  const image = await createImageBitmap(file, { resizeWidth: 48, resizeHeight: 48 });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 48;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error();
    ctx.drawImage(image, 0, 0, 48, 48);
    return canvas.toDataURL("image/png");
  } finally {
    image.close();
  }
}

function Edit({
  row,
  close,
  offerUndo,
}: {
  row: Heading;
  close: () => void;
  offerUndo: OfferUndo;
}) {
  const { settings, update } = useSettings(),
    prefs = settings.organizer ?? defaults;
  const key = idOf(row),
    original = prefs.badges[key];
  const [name, setName] = useState(row.title);
  const [value, setValue] = useState<Badge>(original ?? {});
  const folders = row.paths ?? [];
  const [folder, setFolder] = useState(folders[0] ?? row.path ?? "");
  const chosen = `folder-${pathKey(folder)}`;
  const [overrides, setOverrides] = useState<Record<string, Badge["grouping"]>>({});
  const grouping =
    chosen === key
      ? value.grouping
      : Object.hasOwn(overrides, chosen)
        ? overrides[chosen]
        : prefs.badges[chosen]?.grouping;
  const { busy, run } = useOperation(),
    { engine } = useClient(),
    store = useStore();
  const save = () =>
    void run(async () => {
      const groupId = row.groupId;
      const renamed = groupId && name.trim() !== row.title;
      const badge = async (restore: boolean) => {
        const current = (await storeSettings.get({})).organizer ?? defaults;
        const badges = { ...current.badges };
        const b = restore ? original : value;
        if (b) badges[key] = b;
        else delete badges[key];
        for (const [id, next] of Object.entries(overrides)) {
          const grouping = restore ? prefs.badges[id]?.grouping : next;
          if (grouping || badges[id]) badges[id] = { ...badges[id], grouping };
        }
        await update({ organizer: { ...current, badges } });
      };
      if (renamed && store.get().groups.get(groupId)?.name !== row.title)
        throw new Error("changed");
      await badge(false);
      try {
        if (renamed) await command(engine, { type: "save_group", groupId, name: name.trim() });
      } catch (error) {
        await badge(true);
        throw error;
      }
      close();
      offerUndo(text.renamed, async () => {
        if (renamed) {
          if (store.get().groups.get(groupId)?.name !== name.trim()) throw new Error("changed");
          await command(engine, { type: "save_group", groupId, name: row.title });
        }
        await badge(true);
      });
    });
  const storeSettings = useClient().settings;
  return (
    <Dialog
      busy={busy}
      title={row.path ? o.editProject : o.editGroup}
      onClose={close}
      confirm={o.save}
      disabled={!name.trim()}
      onConfirm={save}
    >
      <div className="oc-layout">
        {row.path ? (
          <bdi className="el k2" title={row.path}>
            {row.path}
          </bdi>
        ) : (
          <input
            className="fld"
            aria-label={o.groupName}
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
          />
        )}
        <div className="f oc-badges">
          {(Object.keys(o.icons) as (keyof typeof o.icons)[]).map((icon) => (
            <IconButton
              key={icon}
              icon={icon}
              label={o.icons[icon]}
              aria-pressed={icon === (value.icon ?? row.icon) && !value.image && !value.text}
              onClick={() => setValue({ ...value, icon, image: undefined, text: undefined })}
            />
          ))}
        </div>
        <div className="f">
          <Mark value={value} icon={row.icon ?? "list"} />
          <input
            className="fld"
            placeholder={o.initials}
            aria-label={o.initials}
            value={value.text ?? ""}
            maxLength={8}
            onChange={(e) =>
              setValue({ ...value, text: e.target.value || undefined, image: undefined })
            }
          />
          <label className="btn oc-pick-image">
            {o.image}
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file)
                  void run(
                    async () =>
                      setValue({ ...value, image: await thumbnail(file), text: undefined }),
                    o.invalidImage,
                  );
              }}
            />
          </label>
        </div>
        <Segmented
          wide
          size="sm"
          label={o.tint}
          value={value.tint ?? "none"}
          options={(Object.keys(o.colors) as (keyof typeof o.colors)[]).map((key) => ({
            value: key,
            label: o.colors[key],
          }))}
          onChange={(tint) => setValue({ ...value, tint })}
        />
        {row.path && folders.length > 1 && (
          <select
            className="fld"
            aria-label={o.folder}
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          >
            {folders.map((path) => (
              <option key={path} value={path}>
                {path}
              </option>
            ))}
          </select>
        )}
        {row.path && (
          <Segmented
            wide
            size="sm"
            label={o.grouping}
            value={grouping ?? "inherit"}
            options={
              [
                { value: "inherit", label: o.inherit },
                { value: "folder", label: o.folder },
                { value: "repository", label: o.repository },
              ] as const
            }
            onChange={(v) => {
              const grouping = v === "inherit" ? undefined : v;
              if (chosen === key) setValue({ ...value, grouping });
              else setOverrides({ ...overrides, [chosen]: grouping });
            }}
          />
        )}
        <Button
          size="sm"
          onClick={() => {
            setValue({});
            if (row.path && chosen !== key) setOverrides({ ...overrides, [chosen]: undefined });
          }}
        >
          {o.reset}
        </Button>
      </div>
    </Dialog>
  );
}

// Resolve only trusted folders, one local status at a time. The reported root
// is a grouping key only. It never confers access to a parent directory.
export function useRoots(enabled: boolean, prefs: Organizer) {
  const projects = useApp((s) => s.projects),
    { git } = useClient();
  const [roots, set] = useState(new Map<string, string>());
  const signature = useMemo(
    () =>
      JSON.stringify(
        [...projects.values()]
          .filter(
            (p) =>
              enabled &&
              p.trusted &&
              !p.missing &&
              (prefs.badges[`folder-${pathKey(p.projectDir)}`]?.grouping ?? prefs.grouping) ===
                "repository",
          )
          .map((p) => p.projectDir),
      ),
    [enabled, projects, prefs],
  );
  useEffect(() => {
    let closed = false;
    const next = new Map<string, string>();
    void (async () => {
      for (const workDir of JSON.parse(signature) as string[]) {
        if (closed) return;
        try {
          const status = await git.status({ workDir });
          if (status.kind !== "folder") next.set(pathKey(workDir), status.root);
        } catch {
          /* Keep the exact folder on failure. */
        }
      }
      if (!closed) set(next);
    })();
    return () => {
      closed = true;
    };
  }, [signature, git]);
  return roots;
}

type Menu = ReturnType<typeof useTaskMenu>;
type Ordering = ReturnType<typeof useOrdering>;
export function useSections(
  rows: ListItem[],
  menu: Menu,
  ordering: Ordering,
  offerUndo: OfferUndo,
) {
  const { settings } = useSettings(),
    prefs = settings.organizer ?? defaults,
    save = useSave(),
    keys = useKeys(),
    toast = useToast();
  const client = useClient();
  const tasks = useApp((s) => s.tasks);
  const [target, open] = useState<{ row: Heading; anchor: Anchor; edit?: boolean }>();
  const drag = useRef<{ path?: string; task?: string }>(undefined);
  const projects = rows.flatMap((r) =>
    !("taskId" in r) && r.path && !r.section ? [pathKey(r.path)] : [],
  );
  const move = (from: string, to: string, after: boolean) => {
    const order = nextOrder(projects, from, to, after);
    if (order === projects) return;
    const all = [...order, ...prefs.order.filter((k) => !order.includes(k))];
    void save({ organizer: { ...prefs, order: all }, folderOrder: "manual" }).then((ok) => {
      if (ok)
        offerUndo(text.sort, async () => {
          const latest = await client.settings.get({});
          const active = latest.organizer ?? defaults;
          if (JSON.stringify(active.order) !== JSON.stringify(all)) throw new Error("changed");
          await save({
            organizer: { ...active, order: prefs.order },
            folderOrder: settings.folderOrder,
          });
        });
    });
  };
  function nudge(row: Heading, up: boolean) {
    if (!row.path) return ordering.nudge(row, up);
    const key = pathKey(row.path);
    const other = projects[projects.indexOf(key) + (up ? -1 : 1)];
    if (other) move(key, other, !up);
    else toast(o.changed);
  }
  function projectTarget(path: string) {
    const before = (e: DragEvent) =>
      e.clientY < e.currentTarget.getBoundingClientRect().top + e.currentTarget.clientHeight / 2;
    return {
      onDragOver(e: DragEvent<HTMLButtonElement>) {
        const source = drag.current;
        if (!source || source.path === path) return;
        if (source.task && pathKey(tasks.get(source.task)?.projectDir ?? "") === pathKey(path))
          return;
        e.preventDefault();
        e.currentTarget.dataset.drop = source.task ? "group" : before(e) ? "before" : "after";
      },
      onDragLeave(e: DragEvent<HTMLButtonElement>) {
        delete e.currentTarget.dataset.drop;
      },
      onDrop(e: DragEvent<HTMLButtonElement>) {
        delete e.currentTarget.dataset.drop;
        const source = drag.current;
        drag.current = undefined;
        if (!source) return;
        e.preventDefault();
        if (source.path) move(pathKey(source.path), pathKey(path), !before(e));
        if (
          source.task &&
          tasks.get(source.task)?.box === "active" &&
          pathKey(tasks.get(source.task)?.projectDir ?? "") !== pathKey(path)
        )
          menu.open("move", [source.task], anchorOf(e.currentTarget), false, path);
      },
    };
  }
  function projectDrag(t: Task): ReturnType<Ordering["bindings"]> {
    if (t.box !== "active") return;
    return {
      draggable: true,
      title: o.projectMenu,
      "aria-keyshortcuts": undefined,
      onDragStart(e) {
        drag.current = { task: t.taskId };
        e.dataTransfer.setData("application/x-oc-project", "task");
      },
      onDragEnd() {
        drag.current = undefined;
      },
      onKeyDown() {},
      ...projectTarget(t.projectDir),
    };
  }
  const render = (row: Heading) => {
    const mark = prefs.badges[idOf(row)];
    const actions = row.path ? o.projectMenu : o.groupMenu;
    const binding = row.section
      ? undefined
      : row.path
        ? {
            ...projectTarget(row.path),
            draggable: true,
            onDragStart(e: DragEvent) {
              drag.current = { path: row.path };
              e.dataTransfer.setData("application/x-oc-project", "project");
            },
            onDragEnd() {
              drag.current = undefined;
            },
          }
        : ordering.bindings(row);
    const more = (el: HTMLElement) => open({ row, anchor: anchorOf(el) });
    return (
      <div className="oc-section f" data-tint={mark?.tint}>
        <button
          type="button"
          className="gh"
          {...binding}
          aria-expanded={!row.collapsed}
          onKeyDown={(e) => {
            if (composing(e.nativeEvent)) return;
            if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
              e.preventDefault();
              more(e.currentTarget);
            } else if (
              !row.section &&
              (keys.match(e.nativeEvent, "orderUp") || keys.match(e.nativeEvent, "orderDown"))
            ) {
              e.preventDefault();
              if (!e.repeat) nudge(row, keys.match(e.nativeEvent, "orderUp"));
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            more(e.currentTarget);
          }}
          onClick={() =>
            void save({
              organizer: { ...prefs, collapsed: [...toggle(new Set(prefs.collapsed), row.key)] },
            })
          }
        >
          <span className="ar">
            <Icon name="cr" size="xs" />
          </span>
          <Mark value={mark} icon={row.icon ?? "list"} />
          <span title={row.path ?? row.title} className="el">
            {row.title}
          </span>
          <span className="sp" />
          {!!row.urgent && row.collapsed && (
            <span
              role="img"
              className="am n"
              aria-label={o.armed(row.urgent)}
              title={o.armed(row.urgent)}
            >
              ! {row.urgent}
            </span>
          )}
          <span className="n">{row.length}</span>
        </button>
        <IconButton
          size="sm"
          icon="more"
          label={`${actions} · ${row.title}`}
          onClick={(e) => more(e.currentTarget)}
        />
      </div>
    );
  };
  const close = () => open(undefined);
  function layer() {
    if (!target) return;
    const { row, anchor, edit } = target;
    if (edit) return <Edit row={row} close={close} offerUndo={offerUndo} />;
    const list = row.members ?? [];
    const ids = list.map((t) => t.taskId);
    const pinned = list.filter((t) => t.pinned).map((t) => t.taskId);
    const loose = list.filter((t) => !t.pinned).map((t) => t.taskId);
    const source = row.paths ?? [];
    const projectIds = row.path
      ? [...tasks.values()]
          .filter(
            (t) =>
              !t.sideOf &&
              !t.delegate &&
              source.some((p) => pathKey(p) === pathKey(t.projectDir)) &&
              (row.section === "archived" ? t.box === "archived" : t.box !== "archived"),
          )
          .map((t) => t.taskId)
      : [];
    const item = (label: string, fn: () => void, n?: number) =>
      n === 0 ? null : (
        <button
          type="button"
          className="mi"
          disabled={menu.busy}
          onClick={() => {
            close();
            fn();
          }}
        >
          {n ? o.count(label, n) : label}
        </button>
      );
    const start = () =>
      go({
        page: "new",
        groupId: row.groupId ?? undefined,
        projectDir: list[0]?.projectDir ?? source[0],
      });
    return (
      <Popover
        label={row.path ? o.projectMenu : o.groupMenu}
        anchor={anchor}
        onClose={close}
        width={236}
      >
        <MenuItems label={row.title}>
          <div className="lab el">{row.title}</div>
          {(row.path || row.groupId) && item(row.path ? o.projectDraft : o.groupDraft, start)}
          {(row.path || row.groupId) &&
            item(row.path ? o.editProject : o.editGroup, () => open({ ...target, edit: true }))}
          {!row.section && (row.groupId || row.path) && (
            <>
              {item(o.up, () => nudge(row, true))}
              {item(o.down, () => nudge(row, false))}
            </>
          )}
          {!!ids.length && <div className="sep" />}
          {!row.section && (
            <>
              {item(text.pinned, () => menu.mark(loose, "pin", true), loose.length)}
              {item(text.unpin, () => menu.mark(pinned, "pin", false), pinned.length)}
              {item(text.settle, () => menu.move(ids, { box: "settled" }), ids.length)}
              {item(text.remind, () => menu.open("later", ids, anchor), ids.length)}
            </>
          )}
          {row.section &&
            row.section !== "archived" &&
            item(
              row.section === "snoozed" ? o.wake : o.reopen,
              () => menu.move(ids, { box: "active" }),
              ids.length,
            )}
          {row.path &&
            item(
              row.section === "archived" ? o.unarchive : o.archive,
              () =>
                menu.move(projectIds, { box: row.section === "archived" ? "active" : "archived" }),
              projectIds.length,
            )}
        </MenuItems>
      </Popover>
    );
  }
  return { render, projectDrag, layer: layer() };
}

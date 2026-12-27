import {
  type AppClient,
  type BlankValues,
  blankNames,
  type Tool,
  toolFolderName,
} from "@olivercode/contracts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { currentRoute, go, type Route, useRoute } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { Button, Empty, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import { type Anchor, anchorOf, Popover, Sheet, useToast } from "../../kit/overlay.tsx";
import { demoPickers, pickers } from "./actions.ts";
import { Badge, options, symbols, useOperation } from "./common.tsx";
import { ImportDialog } from "./ImportDialog.tsx";
import { type Draft, draftError, draftOf, saveInput } from "./model.ts";
import { taskForRoute } from "./openAsTool.ts";
import { ToolActions } from "./ToolActions.tsx";
import { ToolEditor } from "./ToolEditor.tsx";
import { ToolForm } from "./ToolForm.tsx";
import { demoText, filters, t } from "./text.ts";
import "./tools.css";

export { openAsTool } from "./openAsTool.ts";

type Category = keyof typeof filters;
const glyphs = { all: "c2", pinned: "pin", ...symbols, mine: "spark" } as const;
function inGroup(tool: Tool, filter: Category) {
  return (
    filter === "all" ||
    (filter === "pinned" && tool.pinned) ||
    (filter === "mine" && tool.source !== "builtin") ||
    tool.manifest.category === filter
  );
}
function Card({
  tool,
  active,
  open,
  pin,
  busy,
}: {
  tool: Tool;
  active: boolean;
  open: () => void;
  pin: () => void;
  busy: boolean;
}) {
  const { manifest: m, files, uses, pinned } = tool;
  return (
    <div className={cx("tcd", active && "on")}>
      <div className="f tools-title">
        <Badge manifest={m} />
        <button
          type="button"
          className="tools-select"
          aria-pressed={active}
          title={m.name}
          onClick={open}
        >
          <b className="el">{m.name}</b>
        </button>
        <span className="sp" />
        <IconButton
          icon="pin"
          size="sm"
          className={pinned ? "bl" : ""}
          disabled={busy}
          label={pinned ? t.unpin : t.pin}
          aria-pressed={pinned}
          onClick={pin}
        />
      </div>
      <span className="k2 d2">{m.description}</span>
      <span className="f k3 t12 n tools-counts">
        {m.prompts.length > 1 && <span>{t.steps(m.prompts.length)}</span>}
        <span>{t.count(blankNames(m.prompts).length)}</span>
        {!!files.length && <span>{t.fileCount(files.length)}</span>}
        <span className="sp" />
        <span>{t.used(uses)}</span>
      </span>
    </div>
  );
}

function useCatalog() {
  const { tools } = useClient();
  const [items, setItems] = useState<Tool[]>();
  const [error, setError] = useState(false);
  const [revision, reload] = useState(0);
  const latest = useRef(0);
  useEffect(() => {
    latest.current = revision;
    setError(false);
    const unsubscribe = tools.subscribe((e) => {
      setItems((old) => {
        if (!old) return old;
        if (e.type === "removed") return old.filter((x) => x.toolId !== e.toolId);
        const index = old.findIndex((x) => x.toolId === e.tool.toolId);
        return index === -1 ? [e.tool, ...old] : old.with(index, e.tool);
      });
    });
    void tools.list({}).then(
      (result) => {
        if (latest.current === revision) setItems(result.tools);
      },
      () => {
        if (latest.current === revision) setError(true);
      },
    );
    return () => {
      latest.current = -1;
      unsubscribe();
    };
  }, [tools, revision]);
  return { items, error, retry: () => reload(revision + 1) };
}

type Session = {
  forms: Map<string, BlankValues>;
  selected?: string;
  folder?: string;
  draft?: Draft;
  route?: Route;
  seenDemo?: boolean;
};
const sessions = new WeakMap<AppClient, Session>();
function sessionFor(client: AppClient, folder?: string) {
  const previous = sessions.get(client);
  if (previous) return previous;
  const session: Session = { forms: new Map(), folder };
  sessions.set(client, session);
  return session;
}

// The router currently has no navigation blocker. Keep the draft available when a global
// shortcut or header action unmounts the page and the user declines to leave.
function useLeaveGuard(session: Session, route: Route, draft?: Draft) {
  useLayoutEffect(() => {
    session.draft = draft;
  }, [session, draft]);
  useLayoutEffect(() => {
    const unload = (e: BeforeUnloadEvent) => {
      if (session.draft?.dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", unload);
    return () => {
      window.removeEventListener("beforeunload", unload);
      if (currentRoute().page === "tools") return;
      if (session.draft?.dirty && !window.confirm(t.confirmLeave)) go(route);
      else session.draft = undefined;
    };
  }, [session, route]);
}

export default function ToolsPage() {
  const route = useRoute();
  const client = useClient();
  const { settings } = useSettings();
  const session = sessionFor(client, settings.newTask.projectDir);
  const { items, error, retry } = useCatalog();
  const toast = useToast();
  const { busy, run } = useOperation();
  const [selected, setSelected] = useState(session.selected);
  const [filter, setFilter] = useState<Category>("all");
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState(session.folder);
  const [forms, setForms] = useState(session.forms);
  const [draft, setDraft] = useState<Draft | undefined>(session.draft);
  const [menu, setMenu] = useState<Anchor>();
  const [dialog, setDialog] = useState<"import" | "demo" | "remove" | "export">();
  const [leave, setLeave] = useState<() => void>();
  const [expanded, setExpanded] = useState<string>();
  const [narrow, setNarrow] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLElement>(null);
  useLeaveGuard(session, route, draft);
  const select = useCallback(
    (id?: string) => {
      setSelected(id);
      session.selected = id;
      setMenu(undefined);
      setExpanded(undefined);
    },
    [session],
  );
  function form(id: string, values: BlankValues) {
    const next = new Map(forms).set(id, values);
    session.forms = next;
    setForms(next);
  }
  function leaveEditor(action: () => void) {
    if (busy) return;
    const next = () => {
      setDraft(undefined);
      setLeave(undefined);
      setNarrow(false);
      action();
    };
    if (draft?.dirty) setLeave(() => next);
    else next();
  }
  useLayoutEffect(() => {
    if (!items || route.page !== "tools" || session.route === route) return;
    const previous = session.route;
    const task = taskForRoute(route);
    if (draft?.dirty && (task || route.toolId) && previous && !window.confirm(t.confirmLeave)) {
      go(previous);
      return;
    }
    session.route = route;
    if (task) setDraft(draftOf(undefined, task));
    if (route.toolId) {
      setFilter("all");
      setQuery("");
      select(route.toolId);
      setDraft(undefined);
    }
    if (!session.seenDemo && demoPickers.has(client.tools)) {
      session.seenDemo = true;
      const scene = new URLSearchParams(location.search).get("scene");
      const first = items[0];
      if (scene === "toolnew") setDraft(draftOf());
      if (scene === "tooled" && first) setDraft(draftOf(first));
      if (scene === "timp" || scene === "timp2") setDialog(scene === "timp" ? "import" : "demo");
      if (scene === "toolp") {
        const id = "builtin:t9";
        select(id);
        setExpanded(id);
        const next = new Map(session.forms).set(id, demoText.example);
        session.forms = next;
        setForms(next);
      }
    }
  }, [route, items, client, session, select, draft?.dirty]);
  const editing = !!draft;
  useEffect(() => {
    if (editing) editor.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [editing]);
  useEffect(() => {
    if (!narrow) return;
    search.current?.focus();
    const hideSide = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) setNarrow(false);
    };
    window.addEventListener("keydown", hideSide);
    return () => window.removeEventListener("keydown", hideSide);
  }, [narrow]);
  const visible = (items ?? []).filter(
    (tool) =>
      inGroup(tool, filter) &&
      (tool.manifest.name + tool.manifest.description)
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const current = visible.find((x) => x.toolId === selected) ?? visible[0];
  function showTool(tool: Tool) {
    setDraft(undefined);
    setDialog(undefined);
    setNarrow(false);
    select(tool.toolId);
    setQuery("");
    setFilter("all");
    grid.current?.scrollTo(0, 0);
  }
  function save() {
    if (!draft) return;
    const error = draftError(draft);
    if (error) {
      toast(error);
      return;
    }
    void run(async () => {
      const tool = await client.tools.save(saveInput(draft));
      showTool(tool);
      toast(draft.source === "builtin" ? t.saveCopy : t.saved);
    });
  }
  function remove(tool: Tool) {
    setDialog(undefined);
    void run(async () => {
      const undo = await client.tools.remove({ toolId: tool.toolId });
      select();
      toast({
        text: t.removed,
        action: {
          label: t.undo,
          run: () =>
            run(async () => {
              const restored = await client.tools.restore(undo);
              showTool(restored);
              toast(t.restored);
            }),
        },
      });
    });
  }
  function share(tool: Tool) {
    void run(async () => {
      const name = `${toolFolderName(tool.manifest.name)}.octool`;
      const { path } = await pickers(client).pickSave({ name, extension: "octool" });
      if (!path) return;
      await client.tools.export({ toolId: tool.toolId, target: path });
      setDialog(undefined);
      toast(t.exported);
    });
  }
  const scale = { small: 0.93, normal: 1, large: 1.1 }[settings.textSize];
  return (
    <>
      <aside
        className={cx("side pn tools-scope tools-side", narrow && "tools-open")}
        aria-label={t.category}
        style={{ fontSize: 13 * scale }}
      >
        <div className="st1">
          <Button
            kind="primary"
            disabled={busy}
            onClick={() => leaveEditor(() => setDraft(draftOf()))}
          >
            <Icon name="plus" size="s" />
            {t.new}
          </Button>
          {narrow && <IconButton icon="x" label={t.close} onClick={() => setNarrow(false)} />}
        </div>
        <label className="srch">
          <Icon name="search" size="s" />
          <input
            ref={search}
            aria-label={t.search}
            placeholder={t.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) leaveEditor(() => select());
            }}
          />
        </label>
        <div className="lst">
          {options(filters).map(({ value, label }) => (
            <button
              key={value}
              type="button"
              className={cx("nav", filter === value && !draft && "on")}
              aria-pressed={filter === value && !draft}
              onClick={() =>
                leaveEditor(() => {
                  setFilter(value);
                  select();
                  grid.current?.scrollTo(0, 0);
                })
              }
            >
              <Icon name={glyphs[value]} />
              {label}
              <span className="sp" />
              <span className="k3 n t12">
                {items?.filter((tool) => inGroup(tool, value)).length ?? 0}
              </span>
            </button>
          ))}
        </div>
        <div className="tools-import">
          <Button disabled={busy} onClick={() => leaveEditor(() => setDialog("import"))}>
            <Icon name="ext" size="s" />
            {t.import}
          </Button>
        </div>
      </aside>
      <main className="mid pn tools-scope tools-main" ref={editor} style={{ fontSize: 13 * scale }}>
        <IconButton
          icon="side"
          label={t.category}
          className="tools-collapse"
          size="sm"
          aria-expanded={narrow}
          onClick={() => setNarrow(!narrow)}
        />
        {draft ? (
          <ToolEditor
            key={draft.editId}
            draft={draft}
            change={setDraft}
            back={() => leaveEditor(() => {})}
            save={save}
            busy={busy}
          />
        ) : (
          <>
            <div className="ph">
              <b>{filters[filter]}</b>
              <span className="k3 n">{visible.length}</span>
              <span className="sp" />
              <span className="k3 t12">{t.hint}</span>
            </div>
            <div className="pb tools-cards" ref={grid}>
              {error ? (
                <Empty>
                  <p role="alert">{t.loadError}</p>
                  <Button onClick={retry}>{t.retry}</Button>
                </Empty>
              ) : !items ? (
                <Empty>
                  <Spinner /> {t.loading}
                </Empty>
              ) : visible.length ? (
                <div className="tgd">
                  {visible.map((tool) => (
                    <Card
                      key={tool.toolId}
                      tool={tool}
                      active={current?.toolId === tool.toolId}
                      busy={busy}
                      open={() => {
                        select(tool.toolId);
                        setNarrow(false);
                      }}
                      pin={() =>
                        run(async () => {
                          await client.tools.pin({ toolId: tool.toolId, pinned: !tool.pinned });
                        })
                      }
                    />
                  ))}
                </div>
              ) : (
                <Empty>{t.nothing}</Empty>
              )}
            </div>
          </>
        )}
      </main>
      <aside className="right pn tools-scope tools-right" style={{ fontSize: 13 * scale }}>
        {draft ? (
          <>
            <div className="ph">
              <b>{t.preview}</b>
            </div>
            <div className="pb tools-form">
              <ToolForm
                key={draft.editId}
                preview
                toolId={draft.toolId}
                manifest={draft.manifest}
                files={draft.files}
                additions={draft.additions.map((a) => a.path)}
                values={draft.values}
                change={(values) => setDraft({ ...draft, values })}
              />
            </div>
          </>
        ) : current ? (
          <>
            <div className="ph">
              <Badge manifest={current.manifest} />
              <b className="el" title={current.manifest.name}>
                {current.manifest.name}
              </b>
              <span className="sp" />
              <IconButton
                icon="more"
                size="sm"
                label={t.more}
                disabled={busy}
                onClick={(e) => setMenu(anchorOf(e.currentTarget))}
              />
            </div>
            <div className="pb tools-form" key={current.toolId}>
              <p className="k2">{current.manifest.description}</p>
              <ToolForm
                toolId={current.toolId}
                manifest={current.manifest}
                files={current.files}
                expanded={expanded === current.toolId}
                values={forms.get(current.toolId) ?? {}}
                change={(values) => form(current.toolId, values)}
              />
            </div>
            <ToolActions
              key={`actions-${current.toolId}`}
              tool={current}
              values={forms.get(current.toolId) ?? {}}
              folder={folder}
              choose={(path) => {
                setFolder(path);
                session.folder = path;
              }}
            />
          </>
        ) : (
          <Empty>{t.choose}</Empty>
        )}
      </aside>
      {menu && current && (
        <Popover
          label={t.more}
          anchor={menu}
          width={190}
          align="end"
          onClose={() => setMenu(undefined)}
        >
          <button
            type="button"
            className="mi"
            onClick={() => {
              setMenu(undefined);
              setDraft(draftOf(current));
            }}
          >
            <Icon name="pen" />
            {t.edit}
          </button>
          <button
            type="button"
            className="mi"
            onClick={() => {
              setMenu(undefined);
              void run(async () => {
                showTool(await client.tools.copy({ toolId: current.toolId }));
                toast(t.copied);
              });
            }}
          >
            <Icon name="copy" />
            {t.copy}
          </button>
          <div className="sep" />
          <button
            type="button"
            className="mi"
            onClick={() => {
              setMenu(undefined);
              setDialog("export");
            }}
          >
            <Icon name="ext" />
            {t.export}
          </button>
          {current.source !== "builtin" && (
            <button
              type="button"
              className="mi rd"
              onClick={() => {
                setMenu(undefined);
                setDialog("remove");
              }}
            >
              <Icon name="trash" />
              {t.remove}
            </button>
          )}
        </Popover>
      )}
      {leave && (
        <Sheet label={t.confirmLeave} className="tools-sheet" onClose={() => setLeave(undefined)}>
          <h3>{t.confirmLeave}</h3>
          <div className="bs">
            <Button onClick={() => setLeave(undefined)}>{t.continueEditing}</Button>
            <Button kind="danger" onClick={leave}>
              {t.discard}
            </Button>
          </div>
        </Sheet>
      )}
      {(dialog === "import" || dialog === "demo") && (
        <ImportDialog
          demo={dialog === "demo"}
          close={() => setDialog(undefined)}
          installed={(tool) => {
            showTool(tool);
            toast(t.installed);
          }}
        />
      )}
      {current && dialog === "remove" && (
        <Sheet label={t.remove} className="tools-sheet" onClose={() => setDialog(undefined)}>
          <h3>{t.removePrompt(current.manifest.name)}</h3>
          <div className="bs">
            <Button onClick={() => setDialog(undefined)}>{t.cancel}</Button>
            <Button kind="danger" onClick={() => remove(current)}>
              {t.remove}
            </Button>
          </div>
        </Sheet>
      )}
      {current && dialog === "export" && (
        <Sheet
          label={t.share}
          className="tools-sheet"
          onClose={() => {
            if (!busy) setDialog(undefined);
          }}
        >
          <h3>{current.manifest.name}</h3>
          <p>{t.shareHint}</p>
          <div className="bs">
            <Button disabled={busy} onClick={() => setDialog(undefined)}>
              {t.cancel}
            </Button>
            <Button kind="primary" disabled={busy} onClick={() => share(current)}>
              {busy ? <Spinner /> : null}
              {t.export}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}

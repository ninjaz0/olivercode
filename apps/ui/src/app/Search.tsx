import { type AppClient, parseTaskUrl, type SearchHit, type Tool } from "@olivercode/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { showBoard } from "../computers/Board.tsx";
import { address } from "../computers/Conversation.tsx";
import { useComputers } from "../computers/state.tsx";
import { badge, w as pc } from "../computers/text.ts";
import { Icon, Key, Spinner } from "../kit/basic.tsx";
import { type IconName, icons } from "../kit/icons.ts";
import { Sheet, useToast } from "../kit/overlay.tsx";
import { useLinks } from "../pages/pr/shared.tsx";
import { t as pulls } from "../pages/pr/text.ts";
import { h } from "../pages/task/Helpers/text.ts";
import { useKeys } from "../shortcuts/useKeys.ts";
import { useClient } from "./client.tsx";
import { failure } from "./commands.ts";
import { folderName, folders, pathKey } from "./list.ts";
import { currentRoute, go } from "./route.ts";
import { agentIcon, agentName, composing, useSave } from "./shared.tsx";
import type { ShortcutId } from "./shortcuts.ts";
import { type AppState, useApp, useStore } from "./store.ts";
import { text } from "./text.ts";

export function toolIcon(tool: Tool): IconName {
  const icon = tool.manifest.icon;
  return Object.hasOwn(icons, icon) ? (icon as IconName) : "spark";
}
type FileHit = { taskId?: string; projectDir: string; path: string };
async function findFiles(
  client: AppClient,
  state: AppState,
  query: string,
  cancelled: () => boolean,
) {
  const hits: FileHit[] = [];
  const tasks = new Map<string, string>();
  for (const t of state.tasks.values())
    if (t.box !== "archived" && t.workspace.kind === "folder")
      tasks.set(pathKey(t.projectDir), t.taskId);
  const route = currentRoute();
  const current = route.page === "task" ? state.tasks.get(route.taskId) : undefined;
  if (current) tasks.set(pathKey(current.workDir), current.taskId);
  const dirs = folders(state).filter((d) => d.trusted);
  if (
    current?.workspace.kind === "copy" &&
    current.workspace.state === "ready" &&
    dirs.some((d) => pathKey(d.path) === pathKey(current.projectDir))
  )
    dirs.unshift({ path: current.workDir, trusted: true, pinned: false, at: current.updatedAt });
  if (current)
    dirs.sort((a, b) => Number(b.path === current.workDir) - Number(a.path === current.workDir));
  let failed = false;
  // Bound disk reads even with hundreds of projects. Only explicit trust grants file search.
  for (let i = 0; i < dirs.length && hits.length < 6 && !cancelled(); i += 3) {
    const result = await Promise.allSettled(
      dirs.slice(i, i + 3).map(async ({ path: projectDir }) => {
        const r = await client.files.find({ projectDir, query, limit: 6 });
        return r.paths.map((path) => ({
          projectDir,
          path,
          taskId: tasks.get(pathKey(projectDir)),
        }));
      }),
    );
    for (const r of result)
      if (r.status === "fulfilled") hits.push(...r.value);
      else failed = true;
  }
  return { hits: hits.slice(0, 6), failed };
}
interface Remote {
  query: string;
  hits: SearchHit[];
  tools: Tool[];
  files: FileHit[];
  pending: number;
  errors: string[];
}
const includes = (value: string, q: string) => value.toLowerCase().includes(q.toLowerCase());
function useResults(query: string, attempt: number) {
  const client = useClient();
  const store = useStore();
  const [data, setData] = useState<Remote>();
  useEffect(() => {
    if (!query) {
      setData(undefined);
      return;
    }
    let cancelled = false;
    const result: Remote = { query, hits: [], tools: [], files: [], pending: 3, errors: [] };
    setData({ ...result });
    function publish(error?: string) {
      if (cancelled) return;
      if (error) result.errors = [...result.errors, error];
      result.pending--;
      setData({ ...result });
    }
    const timer = setTimeout(
      () => {
        void client.engine.request({ type: "search", text: query, limit: 32 }).then(
          (r) => {
            if (r.type !== "search") return publish(text.conversation);
            result.hits = r.hits;
            publish();
          },
          () => publish(text.conversation),
        );
        void client.tools.list({}).then(
          ({ tools }) => {
            result.tools = tools
              .filter((t) => includes(t.manifest.name + t.manifest.description, query))
              .slice(0, 4);
            publish();
          },
          () => publish(text.tool),
        );
        void findFiles(client, store.get(), query, () => cancelled).then(
          (r) => {
            result.files = r.hits;
            publish(r.failed ? text.file : undefined);
          },
          () => publish(text.file),
        );
      },
      attempt ? 0 : 120,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, store, query, attempt]);
  return data?.query === query ? data : undefined;
}

type Result = {
  section: string;
  key: string;
  icon: IconName;
  title: string;
  hint?: string;
  keys?: ShortcutId;
  run: () => void;
};
export function Search({
  dark,
  close,
  onImport,
}: {
  dark: boolean;
  close: () => void;
  onImport: () => void;
}) {
  const [value, setValue] = useState("");
  const keys = useKeys();
  const [attempt, retry] = useState(0);
  const [active, setActive] = useState<string>();
  const raw = value.trim();
  const exact = raw.match(/^(?:"(.+)"|“(.+)”)$/);
  const query = exact?.[1] ?? exact?.[2] ?? raw;
  const links = useLinks();
  const jump = parseTaskUrl(query);
  const remote = useResults(jump ? "" : query, attempt);
  const tasks = useApp((s) => s.tasks);
  const client = useClient();
  const toast = useToast();
  const save = useSave();
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const rows: Result[] = [];
  const seen = new Set<string>();
  function context(id: string) {
    const task = tasks.get(id);
    if (!task) return "";
    return [
      task.workspace.kind === "copy" && task.workspace.branch,
      ...links
        .filter((l) => l.taskId === id)
        .map((l) => [`#${l.number}`, l.branch, l.title].filter(Boolean).join(" ")),
      task.delegate && h.help,
      task.planReady && text.planReady,
      task.batchId && text.batchHint(task.batchId),
      task.batchId && agentName(task.agentId),
    ]
      .filter(Boolean)
      .join(" · ");
  }
  function taskRow(id: string) {
    const task = tasks.get(id);
    if (!task || seen.has(id) || seen.size >= (query ? 8 : 5)) return;
    seen.add(id);
    rows.push({
      section: text.task,
      key: `task-${id}`,
      title: task.title || text.untitled,
      icon: agentIcon(task.agentId),
      hint: [context(id), folderName(task.projectDir)].filter(Boolean).join(" · "),
      run: () => go({ page: "task", taskId: id }),
    });
  }
  const peers = useComputers();
  for (const p of peers.computers) {
    for (const t of p.tasks
      .filter((t) => query && [p.name, t.title, t.projectName].some((s) => s && includes(s, query)))
      .slice(0, 5)) {
      const key = address(p, t);
      rows.push({
        section: pc.all,
        key,
        title: t.title,
        icon: "pc",
        hint: badge(p),
        run: () => showBoard(key, query),
      });
    }
  }
  if (jump) taskRow(jump);
  if (tasks.has(query)) taskRow(query);
  for (const t of [...tasks.values()].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (
      (query || t.box === "active") &&
      (/^#\d+$/.test(query)
        ? links.some((l) => l.taskId === t.taskId && l.number === Number(query.slice(1)))
        : [t.title, t.projectDir, context(t.taskId)].some((x) => includes(x, query)))
    )
      taskRow(t.taskId);
    if (seen.size >= (query ? 8 : 5)) break;
  }
  for (const hit of remote?.hits ?? [])
    if (!hit.entryId && !exact && !/^#\d+$/.test(query)) taskRow(hit.taskId);
  for (const { taskId, entryId, title, snippet } of remote?.hits
    .filter((h) => h.entryId && tasks.has(h.taskId) && (!exact || includes(h.snippet ?? "", query)))
    .slice(0, 8) ?? []) {
    rows.push({
      section: text.conversation,
      key: JSON.stringify([taskId, entryId]),
      icon: "msg",
      title: snippet || title,
      hint: [context(taskId), title].filter(Boolean).join(" · "),
      run: () => go({ page: "task", taskId, entryId }),
    });
  }
  for (const tool of remote?.tools ?? [])
    rows.push({
      section: text.tool,
      key: `tool-${tool.toolId}`,
      icon: toolIcon(tool),
      title: tool.manifest.name,
      hint: text.category[tool.manifest.category],
      run: () => go({ page: "tools", toolId: tool.toolId }),
    });
  for (const { taskId, path, projectDir } of remote?.files ?? [])
    rows.push({
      section: text.file,
      key: `file-${JSON.stringify([projectDir, path])}`,
      icon: "file",
      title: path,
      hint: folderName(projectDir),
      run: () => {
        if (taskId) go({ page: "task", taskId, panel: "files", path });
        else
          void client.shell
            .openFile({ projectDir, path, with: "folder" })
            .catch((e) => toast(failure(e, text.noAccess)));
      },
    });
  function action(title: string, icon: IconName, run: () => void, keys?: ShortcutId) {
    if (includes(title, query))
      rows.push({ section: text.operation, key: title, icon, title, keys, run });
  }
  action(text.newTask, "plus", () => go({ page: "new" }), "new");
  action(text.openBoard, "c2", () => go({ page: "board" }), "board");
  action(text.tools, "spark", () => go({ page: "tools" }), "tools");
  action(text.import, "ext", onImport);
  action(pulls.title, "merge", () => go({ page: "pr" }));
  action(text.issues, "issue", () => go({ page: "issues" }));
  action(text.settings, "gear", () => go({ page: "settings" }), "settings");
  action(
    dark ? text.light : text.dark,
    "look",
    () => void save({ theme: dark ? "light" : "dark" }),
    "cycle",
  );
  const index = Math.max(
    0,
    rows.findIndex((r) => r.key === active),
  );
  const activeId = rows[index] ? `${listId}-${index}` : undefined;
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);
  function choose(item?: Result) {
    if (!item) return;
    close();
    item.run();
  }
  return (
    <Sheet label={text.search} width={600} onClose={close} className="pal oc-search">
      <label>
        <Icon name="search" />
        <input
          value={value}
          placeholder={text.searchPlaceholder}
          aria-label={text.search}
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={activeId}
          onChange={(e) => {
            setValue(e.target.value);
            setActive(undefined);
            retry(0);
            if (list.current) list.current.scrollTop = 0;
          }}
          onKeyDown={(e) => {
            if (composing(e.nativeEvent)) return;
            if (e.key === "Tab" && !remote?.errors.length) {
              e.preventDefault();
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              choose(rows[index]);
              return;
            }
            if (!["ArrowUp", "ArrowDown"].includes(e.key) || !rows.length) return;
            e.preventDefault();
            setActive(
              rows[(index + (e.key === "ArrowUp" ? -1 : 1) + rows.length) % rows.length]?.key,
            );
          }}
        />
        {query && !jump && (!remote || remote.pending > 0) && <Spinner />}
        <Key>Esc</Key>
      </label>
      <div className="res" id={listId} ref={list} role="listbox" aria-label={text.search}>
        {rows.map((row, i) => (
          <div key={row.key} role="presentation">
            {row.section !== rows[i - 1]?.section && <div className="lab">{row.section}</div>}
            <button
              role="option"
              aria-selected={i === index}
              type="button"
              tabIndex={-1}
              id={`${listId}-${i}`}
              className={i === index ? "mi hot" : "mi"}
              onMouseMove={() => setActive(row.key)}
              onClick={() => choose(row)}
            >
              <Icon name={row.icon} />
              <span className="el">{row.title}</span>
              {row.hint && (
                <span className="v">
                  <span className="el">{row.hint}</span>
                </span>
              )}
              {row.keys && !!keys.map[row.keys] && (
                <span className="v">
                  <Key>{keys.keys(row.keys).join(" ")}</Key>
                </span>
              )}
            </button>
          </div>
        ))}
      </div>
      {!rows.length && !remote?.errors.length && (
        <div className="none">{jump || remote?.pending === 0 ? text.nothing : text.loading}</div>
      )}
      {!!remote?.errors.length && (
        <button type="button" className="mi rd" onClick={() => retry((n) => n + 1)}>
          <Icon name="reload" />
          {text.incomplete(remote.errors.join("、"))}
        </button>
      )}
    </Sheet>
  );
}

import { Fragment, useEffect, useRef, useState } from "react";
import type { RemoteTask } from "../../../packages/contracts/src/remote.ts";
import {
  Button,
  Done,
  Failed,
  Icon,
  IconButton,
  LineCount,
  Segmented,
  Spinner,
  Waiting,
} from "../../ui/src/kit/basic.tsx";
import { phone, usePhone } from "./phone.ts";
import { remoteUUID } from "./platform.ts";
import { reviews, states, words as w } from "./text.ts";

function when(time: number) {
  const mins = Math.floor((Date.now() - time) / 60000);
  if (mins < 1) return w.now;
  if (mins < 60) return `${mins} ${w.min}`;
  return new Date(time).toLocaleString(
    "zh-CN",
    mins > 1440 ? { month: "numeric", day: "numeric" } : { hour: "2-digit", minute: "2-digit" },
  );
}
export function group(t: RemoteTask) {
  if (
    t.desktopOnly ||
    t.planReady ||
    [
      "awaiting_approval",
      "awaiting_answer",
      "login_required",
      "failed",
      "quota_exhausted",
      "interrupted",
    ].includes(t.state)
  )
    return w.wait;
  return ["running", "queued"].includes(t.state) ? w.running : w.completed;
}
function Status({ t }: { t: RemoteTask }) {
  const section = group(t);
  const failed = ["failed", "interrupted"].includes(t.state);
  const progress = t.progress;
  const label = t.desktopOnly
    ? w.login
    : t.planReady
      ? w.ready
      : section === w.wait
        ? t.pending
        : section === w.running
          ? progress?.label
          : t.summary
            ? `${t.summary.files} ${w.files}`
            : undefined;
  return (
    <span className="s">
      {failed ? (
        <Failed />
      ) : section === w.wait ? (
        <Waiting />
      ) : section === w.running ? (
        <Spinner />
      ) : (
        <Done />
      )}
      <span className={`el ${section === w.wait ? "am" : ""}`}>
        {label || states[t.state] || w.unknown}
      </span>
      <span className="sp" />
      {section === w.running && progress && (
        <span>
          {progress.current}/{progress.total}
        </span>
      )}
      {section === w.completed && t.summary && (
        <LineCount added={t.summary.additions} removed={t.summary.deletions} />
      )}
    </span>
  );
}
export function ActionMenu({
  task: t,
  neighbors = [],
  close,
}: {
  task: RemoteTask;
  neighbors?: RemoteTask[];
  close: () => void;
}) {
  const { cache, online, busy, pending } = usePhone();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const i = neighbors.findIndex((a) => a.taskId === t.taskId);
  const before = neighbors[i - 1],
    after = neighbors[i + 1];
  const base = { taskId: t.taskId, turnId: t.turnId };
  const box = (box: "settled" | "snoozed" | "active", wakeAt?: number) => {
    void phone.write({
      type: "set_box",
      ...base,
      commandId: remoteUUID(),
      box,
      wakeAt,
      expectedRevision: t.sidebarRevision,
    });
    ref.current?.close();
  };
  const move = (to: RemoteTask, side: "before" | "after") => {
    void phone.write({ type: "move", ...base, commandId: remoteUUID(), anchor: to.taskId, side });
    ref.current?.close();
  };
  const mayMove = online && !cache?.grant.taskIds && phone.has("move");
  return (
    <dialog ref={ref} onClose={close} className="actionSheet" aria-label={w.more}>
      <b>{t.title}</b>
      <fieldset disabled={busy || !!pending}>
        {phone.has("set_box") &&
          (t.box === "snoozed" || t.box === "settled" ? (
            <Button onClick={() => box("active")}>
              <Icon name="undo" />
              {w.restore}
            </Button>
          ) : (
            <>
              <Button onClick={() => box("settled")}>
                <Icon name="box" />
                {w.settle}
              </Button>
              <Button onClick={() => box("snoozed", Date.now() + 3600000)}>
                <Icon name="clock" />
                {w.later} · {w.hour}
              </Button>
              <Button onClick={() => box("snoozed", Date.now() + 86400000)}>
                <Icon name="clock" />
                {w.later} · {w.tomorrow}
              </Button>
            </>
          ))}
        {mayMove && before && before.groupId === t.groupId && (
          <Button onClick={() => move(before, "before")}>{w.up}</Button>
        )}
        {mayMove && after && after.groupId === t.groupId && (
          <Button onClick={() => move(after, "after")}>{w.down}</Button>
        )}
        {online &&
          phone.has("stop") &&
          ["running", "queued", "awaiting_approval", "awaiting_answer"].includes(t.state) && (
            <Button
              kind="danger"
              onClick={() => {
                void phone.write({ type: "stop", ...base, commandId: remoteUUID() });
                ref.current?.close();
              }}
            >
              <Icon name="stop" />
              {w.stop}
            </Button>
          )}
      </fieldset>
      <Button onClick={() => ref.current?.close()}>{w.cancel}</Button>
    </dialog>
  );
}
type Filters = { pc: string; project: string; box: string; known?: string[] };
function restore(): Filters {
  try {
    return (
      JSON.parse(localStorage.getItem("oc-filter") ?? "null") ?? {
        pc: "",
        project: "",
        box: "active",
      }
    );
  } catch {
    return { pc: "", project: "", box: "active" };
  }
}
export function Tasks({ merge = false }: { merge?: boolean }) {
  const { cache, drafts, route, online, syncing } = usePhone();
  const [filter, change] = useState(restore);
  const [search, show] = useState(!!filter.pc || !!filter.project || filter.box !== "active");
  const [query, find] = useState("");
  const [menu, set] = useState<string>();
  const [pull, drag] = useState(false);
  const [numbers, lock] = useState<string[]>([]);
  const start = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const tasks = cache?.list?.tasks ?? [];
  const computers = new Map(
    tasks.map((t) => [t.source?.hostId ?? "", t.source?.name ?? cache?.host.name]),
  );
  const projects = new Map(tasks.map((t) => [t.projectId, t.projectName]));
  const edit = (patch: Partial<Filters>) => {
    const next = { ...filter, ...patch, known: [...computers.keys()] };
    change(next);
    localStorage.setItem("oc-filter", JSON.stringify(next));
  };
  const discovered =
    filter.known && [...computers.keys()].some((id) => !filter.known?.includes(id));
  const pc = !discovered && computers.has(filter.pc) ? filter.pc : "";
  const project = !discovered && projects.has(filter.project) ? filter.project : "";
  const sorted = tasks
    .filter((t) => {
      if (merge) return !!t.reviewUrl || !!t.reviews?.length;
      if (t.box === "archived" || (t.box ?? "active") !== filter.box) return false;
      if ((pc && pc !== t.source?.hostId) || (project && project !== t.projectId)) return false;
      return [
        t.title,
        t.projectName,
        t.groupName,
        t.source?.name,
        t.pending,
        drafts.get(t.taskId)?.text,
      ].some((s) => s?.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
    })
    .sort(
      (a, b) =>
        (a.manualOrder ?? Infinity) - (b.manualOrder ?? Infinity) || b.updatedAt - a.updatedAt,
    );
  const groups = new Map<string, RemoteTask[]>();
  for (const task of sorted) {
    const id = task.groupId && task.groupName ? `group:${task.groupId}` : `task:${task.taskId}`;
    const group = groups.get(id) ?? [];
    group.push(task);
    groups.set(id, group);
  }
  const selected = [...groups.values()].flat();
  const more = phone.can("compose") && phone.has("set_box");
  const create =
    phone.can("compose") && !cache?.grant.taskIds && phone.has("projects") && phone.has("create");
  useEffect(() => {
    function release() {
      lock([]);
    }
    function up(e: KeyboardEvent) {
      if (e.key === "Control" || e.key === "Meta") release();
    }
    function key(e: KeyboardEvent) {
      if (e.isComposing || (!e.metaKey && !e.ctrlKey) || document.querySelector("dialog[open]"))
        return;
      const ordered = () =>
        [w.wait, w.running, w.completed]
          .flatMap((g) => selected.filter((t) => group(t) === g))
          .slice(0, 9)
          .map((t) => t.taskId);
      // Freeze the visible assignments until the modifier is released. New
      // updates may reorder rows without changing the intended destination.
      if (!e.repeat && (e.key === "Control" || e.key === "Meta")) lock(ordered());
      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (route.page !== "tasks") phone.navigate({ page: "tasks" });
        show(true);
        requestAnimationFrame(() => input.current?.focus());
      }
      if (e.key.toLowerCase() === "n" && create) {
        e.preventDefault();
        phone.navigate({ page: "new" });
      }
      if (/^[1-9]$/.test(e.key)) {
        const id = (numbers.length ? numbers : ordered())[Number(e.key) - 1];
        const t = selected.find((t) => t.taskId === id);
        if (t) {
          e.preventDefault();
          phone.navigate({ page: "detail", taskId: t.taskId });
        }
      }
    }
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", release);
    };
  }, [selected, create, numbers, route.page]);
  return (
    <>
      <header className="toolbar">
        <h1>{merge ? w.merge : w.tasks}</h1>
        {computers.size > 1 && (
          <button type="button" className="tag X" onClick={() => show(true)}>
            {computers.size} 台电脑
          </button>
        )}
        {!merge && (
          <IconButton
            label={w.search}
            icon="search"
            onClick={() => {
              show(!search);
              if (search) {
                find("");
                edit({ pc: "", project: "", box: "active" });
              }
            }}
          />
        )}
        <IconButton label={w.refresh} icon="reload" onClick={phone.refresh} />
        {create && !merge && (
          <IconButton
            label={w.new}
            icon="plus"
            className="newTask"
            onClick={() => phone.navigate({ page: "new" })}
          />
        )}
      </header>
      {search && !merge && (
        <div className="filters">
          <input
            type="search"
            aria-label={w.query}
            ref={input}
            value={query}
            placeholder={w.query}
            onChange={(e) => find(e.target.value)}
          />
          <div className="toolbar">
            {computers.size > 1 && (
              <select
                value={pc}
                aria-label={w.computer}
                onChange={(e) => edit({ pc: e.target.value })}
              >
                <option value="">{w.allPC}</option>
                {[...computers].map(([id, n]) => (
                  <option key={id} value={id}>
                    {n}
                  </option>
                ))}
              </select>
            )}
            {projects.size > 0 && (
              <select
                value={project}
                aria-label={w.project}
                onChange={(e) => edit({ project: e.target.value })}
              >
                <option value="">{w.allProjects}</option>
                {[...projects].map(
                  ([id, n]) =>
                    id && (
                      <option key={id} value={id}>
                        {n}
                      </option>
                    ),
                )}
              </select>
            )}
          </div>
          <Segmented
            wide
            label={w.filter}
            value={filter.box}
            onChange={(box) => edit({ box })}
            options={[
              { value: "active", label: w.active },
              { value: "snoozed", label: w.later },
              { value: "settled", label: w.settled },
            ]}
          />
        </div>
      )}
      <div
        className="scroll rows"
        onTouchStart={(e) => {
          start.current = e.currentTarget.scrollTop <= 0 ? (e.touches[0]?.clientY ?? 0) : 0;
        }}
        onTouchMove={(e) => {
          drag(start.current > 0 && (e.touches[0]?.clientY ?? 0) - start.current > 68);
        }}
        onTouchEnd={() => {
          if (pull) phone.refresh();
          drag(false);
        }}
        onTouchCancel={() => drag(false)}
      >
        {pull && <p>{w.refresh}</p>}
        {!cache?.list && syncing && <Spinner />}
        {!selected.length && !syncing && (
          <p className="empty">{!tasks.length ? w.none : w.notFound}</p>
        )}
        {[w.wait, w.running, w.completed].map((g) => {
          const items = selected.filter((t) => group(t) === g);
          if (!items.length) return null;
          return (
            <section key={g}>
              <h2 className="gh">{g}</h2>
              {items.map((t, i) => {
                const d = drafts.get(t.taskId);
                const grouped =
                  t.groupId && t.groupName ? groups.get(`group:${t.groupId}`) : undefined;
                const showProject = grouped?.some((peer) => peer.projectName !== t.projectName);
                return (
                  <Fragment key={t.taskId}>
                    {grouped && items[i - 1]?.groupId !== t.groupId && (
                      <h3 className="groupTitle">{t.groupName}</h3>
                    )}
                    <div className="taskLine">
                      <button
                        type="button"
                        className={`row${route.taskId === t.taskId ? " selected" : ""}`}
                        onClick={() => phone.navigate({ page: "detail", taskId: t.taskId })}
                      >
                        <span className="av">
                          {numbers.includes(t.taskId) ? (
                            numbers.indexOf(t.taskId) + 1
                          ) : (
                            <Icon
                              name={
                                t.agentId.startsWith("codex")
                                  ? "codex"
                                  : t.agentId === "claude"
                                    ? "claude"
                                    : t.agentId === "test"
                                      ? "term"
                                      : "spark"
                              }
                            />
                          )}
                        </span>
                        <b className="el">{t.title || w.tasks}</b>
                        <small>{when(t.updatedAt)}</small>
                        <Status t={t} />
                        {merge &&
                          t.reviews?.map((pr) => (
                            <small className="source" key={`${pr.repo}/${pr.number}`}>
                              {pr.repo} #{pr.number} {pr.title}
                              <br />
                              {reviews[pr.state]} · {reviews[pr.checks]}
                            </small>
                          ))}
                        {(showProject ||
                          computers.size > 1 ||
                          (merge && !!t.reviewUrl) ||
                          (d && (d.text || d.photos.length > 0))) && (
                          <small className="source el">
                            {[
                              computers.size > 1 && t.source?.name,
                              showProject && t.projectName,
                              merge && t.reviewUrl,
                              d && (d.text || d.photos.length > 0) && w.draft,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </small>
                        )}
                      </button>
                      {more && (
                        <IconButton
                          label={`${w.more} · ${t.title}`}
                          icon="more"
                          onClick={() => set(t.taskId)}
                        />
                      )}
                      {menu === t.taskId && (
                        <ActionMenu task={t} neighbors={items} close={() => set(undefined)} />
                      )}
                    </div>
                  </Fragment>
                );
              })}
            </section>
          );
        })}
        {online && cache?.last && (
          <p className="last">
            {w.last} {new Date(cache.last).toLocaleTimeString("zh-CN")}
          </p>
        )}
      </div>
    </>
  );
}

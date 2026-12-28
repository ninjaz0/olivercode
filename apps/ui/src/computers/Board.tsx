import type { Computer, RemoteTask } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../app/client.tsx";
import { folderName } from "../app/list.ts";
import { go } from "../app/route.ts";
import { useApp } from "../app/store.ts";
import { Button, Icon, IconButton, Segmented } from "../kit/basic.tsx";
import { Sheet } from "../kit/overlay.tsx";
import { Select } from "../pages/settings/Controls.tsx";
import { Connections } from "./Connections.tsx";
import { address, Conversation, drafts } from "./Conversation.tsx";
import { DispatchButton } from "./Dispatch.tsx";
import { useComputers } from "./state.tsx";
import { badge, last, states, w } from "./text.ts";

type Filter = "all" | "waiting" | "busy" | "draft";
type Row = { peer?: Computer; task: RemoteTask; key: string };
const waiting = (t: RemoteTask) =>
  t.state.startsWith("awaiting_") || t.state === "login_required" || !!t.planReady;
const event = "oc-computer-board";
export function showBoard(key = "", query = "") {
  window.dispatchEvent(new CustomEvent(event, { detail: { key, query } }));
}
export function BoardHost() {
  const { controller, computers } = useComputers();
  const { shell } = useClient();
  const [open, set] = useState<{ key: string; query: string }>();
  const [manage, settings] = useState(false);
  useEffect(() => {
    const show = (e: Event) => set((e as CustomEvent).detail);
    window.addEventListener(event, show);
    const off = controller
      ? shell.subscribe((e) => {
          if (e.type === "quit_requested") void shell.quit({});
        })
      : undefined;
    return () => {
      off?.();
      window.removeEventListener(event, show);
    };
  }, [controller, shell]);
  useEffect(() => {
    for (const k of drafts.keys())
      if (!computers.some((p) => p.grant && p.tasks.some((t) => address(p, t) === k)))
        drafts.delete(k);
  }, [computers]);
  if (controller)
    return (
      <main className="pc-controller">
        <div className="pc-bar">
          <b>{w.controller}</b>
          <span className="sp" />
          <Button onClick={() => settings(true)}>{w.manage}</Button>
        </div>
        <Board close={() => {}} initial={open} />
        {(manage || !computers.length) && (
          <Sheet
            width={660}
            label={w.manage}
            onClose={() => settings(false)}
            className="remote-host pc-sheet"
          >
            <Connections name={w.nameHint} />
            {!!computers.length && (
              <div className="bs">
                <Button onClick={() => settings(false)}>{w.close}</Button>
              </div>
            )}
          </Sheet>
        )}
      </main>
    );
  return (
    open && (
      <Sheet className="pc-sheet pc-hub" width={960} label={w.all} onClose={() => set(undefined)}>
        <Board close={() => set(undefined)} initial={open} />
      </Sheet>
    )
  );
}
export function BoardLink() {
  const { computers } = useComputers();
  if (!computers.length) return null;
  const count = computers.reduce((n, p) => n + p.tasks.filter(waiting).length, 0);
  return (
    <button className="pk pc-link" type="button" onClick={() => showBoard()}>
      <Icon name="pc" />
      {w.all}
      <span className="sp" />
      <small>
        {count
          ? `${count} ${w.waiting}`
          : `${computers.filter((p) => p.status === "online").length} / ${computers.length}`}
      </small>
    </button>
  );
}
function Board({
  close,
  initial,
}: {
  close: () => void;
  initial?: { key: string; query: string };
}) {
  const { computers: peers, controller } = useComputers();
  const { computers, engine } = useClient();
  const tasks = useApp((s) => s.tasks),
    groups = useApp((s) => s.groups);
  const [host, pick] = useState(""),
    [filter, tab] = useState<Filter>("all"),
    [group, groupBy] = useState(""),
    [query, search] = useState(initial?.query ?? "");
  const [selected, select] = useState<string | undefined>(initial?.key || undefined);
  useEffect(() => {
    if (initial) {
      if (initial.key) {
        pick("");
        groupBy("");
        tab("all");
      }
      select(initial.key || undefined);
      search(initial.query);
    }
  }, [initial]);
  const [hits, found] = useState<Set<string>>(new Set()),
    [partial, warn] = useState(false);
  const all: Row[] = peers.flatMap((peer) =>
    peer.tasks.map((task) => ({ peer, task, key: address(peer, task) })),
  );
  if (!controller)
    for (const task of tasks.values()) {
      if (task.delegate || task.sideOf || task.box === "archived") continue;
      all.push({
        key: `local/${task.taskId}`,
        task: {
          ...task,
          projectName: folderName(task.projectDir),
          groupName: task.groupId ? groups.get(task.groupId)?.name : undefined,
          planReady: !!task.planReady,
        },
      });
    }
  const text = query.toLowerCase().trim();
  useEffect(() => {
    found(new Set());
    warn(false);
    if (!text) return;
    let stale = false;
    const timer = setTimeout(() => {
      const add = (ids: string[]) => {
        if (!stale) found((old) => new Set([...old, ...ids]));
      };
      const fail = () => {
        if (!stale) warn(true);
      };
      if (!controller)
        void engine.request({ type: "search", text, limit: 200 }).then((r) => {
          if (r.type === "search") add(r.hits.map((h) => `local/${h.taskId}`));
        }, fail);
      for (const p of peers)
        if (
          (!host || host === p.hostId) &&
          p.status === "online" &&
          p.grant?.permissions.includes("details") &&
          p.features.includes("search")
        ) {
          void computers.visit({ hostId: p.hostId, call: { type: "search", text } }).then((r) => {
            if (r.type === "search") {
              const ids = new Set(r.taskIds);
              add(p.tasks.filter((t) => ids.has(t.taskId)).map((t) => address(p, t)));
            } else fail();
          }, fail);
        }
    }, 320);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [text, host, peers, computers, engine, controller]);
  const rows = all
    .filter(
      ({ peer: p, task: t, key }) =>
        (!host || host === (p?.hostId ?? "local")) &&
        (!group || group === (t.groupName || w.ungroup)) &&
        (filter === "all" ||
          (filter === "waiting" && waiting(t)) ||
          (filter === "busy" && ["running", "queued"].includes(t.state)) ||
          (filter === "draft" && drafts.has(key))) &&
        (!text ||
          hits.has(key) ||
          [
            t.title,
            t.projectName,
            t.groupName,
            p?.name,
            t.pending,
            t.progress?.label,
            drafts.get(key),
          ].some((s) => s?.toLowerCase().includes(text))),
    )
    .sort((a, b) => b.task.updatedAt - a.task.updatedAt);
  const focus = selected ? rows.find((r) => r.key === selected) : rows.find((r) => r.peer);
  const hosts = [
    { value: "", label: w.allHosts },
    ...(controller ? [] : [{ value: "local", label: w.local }]),
    ...peers.map((p) => ({ value: p.hostId, label: badge(p), hint: last(p) })),
  ];
  const names = Array.from(new Set(all.map((r) => r.task.groupName || w.ungroup)));
  return (
    <div className="pc-board">
      <div className="pc-bar">
        <h3>{w.all}</h3>
        <Select
          label={w.host}
          value={hosts.find((h) => h.value === host)?.label ?? w.allHosts}
          options={hosts}
          onChange={(v) => {
            select(undefined);
            pick(v);
          }}
        />
        {names.length > 1 && (
          <Select
            label={w.group}
            value={group || w.allGroups}
            options={["", ...names].map((value) => ({ value, label: value || w.allGroups }))}
            onChange={(v) => {
              select(undefined);
              groupBy(v);
            }}
          />
        )}
        <span className="sp" />
        <DispatchButton board />
        {!controller && <IconButton label={w.close} icon="x" onClick={close} />}
      </div>
      <div className="pc-grid">
        <section className="pc-list">
          <input
            aria-label={w.search}
            placeholder={w.search}
            value={query}
            onChange={(e) => {
              select(undefined);
              search(e.currentTarget.value);
            }}
          />
          <Segmented
            label={w.all}
            wide
            size="sm"
            value={filter}
            onChange={(v) => {
              select(undefined);
              tab(v);
            }}
            options={[
              { value: "all", label: w.everything },
              { value: "waiting", label: w.waiting },
              { value: "busy", label: w.running },
              { value: "draft", label: w.draft },
            ]}
          />
          {partial && <p>{w.noSearch}</p>}
          <div className="pc-scroll">
            {rows.map(({ peer: p, task: t, key }) => (
              <button
                type="button"
                className="pk pc-item"
                aria-pressed={focus?.key === key}
                key={key}
                onClick={() => {
                  if (p) select(key);
                  else {
                    close();
                    go({ page: "task", taskId: t.taskId });
                  }
                }}
              >
                <small>
                  <bdi>{p ? badge(p) : w.local}</bdi> · <bdi>{t.projectName}</bdi>
                </small>
                <bdi className="el">{t.title}</bdi>
                <small className={waiting(t) ? "pc-wait" : ""}>
                  {p && p.status !== "online"
                    ? last(p)
                    : t.planReady
                      ? w.waiting
                      : (t.progress?.label ?? states[t.state] ?? w.details)}
                </small>
              </button>
            ))}
            {!rows.length && <p>{all.length ? w.empty : w.missing}</p>}
          </div>
        </section>
        {focus?.peer ? (
          <Conversation
            p={focus.peer}
            t={focus.task}
            key={`${focus.key}/${focus.peer.grant?.revision}`}
          />
        ) : (
          <div className="pc-blank">{w.emptyDetail}</div>
        )}
      </div>
    </div>
  );
}

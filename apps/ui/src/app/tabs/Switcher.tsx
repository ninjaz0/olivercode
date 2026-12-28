import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import { folderName, folders } from "../list.ts";
import { o } from "../organize/text.ts";
import { go, useRoute } from "../route.ts";
import { composing } from "../shared.tsx";
import { statusOf } from "../status.ts";
import { useApp } from "../store.ts";
import { text } from "../text.ts";
import { alongside, recentIds } from "./companion.ts";

export type SwitchMode = "projectSearch" | "recentTasks" | "alongside";
export function Switcher({ close, mode }: { mode: SwitchMode; close: () => void }) {
  const tasks = useApp((s) => s.tasks),
    projects = useApp((s) => s.projects);
  const route = useRoute();
  const [query, setQuery] = useState("");
  const [selected, select] = useState(0);
  const listId = useId();
  const search = useRef<HTMLInputElement>(null);
  const term = query.trim().toLowerCase();
  const matches = (value: string) => value.toLowerCase().includes(term);
  const rows =
    mode === "projectSearch"
      ? folders({ tasks, projects })
          .filter((v) => matches(v.path))
          .map(({ path }) => ({
            key: path,
            title: folderName(path),
            detail: path,
            run: () => go({ page: "new", projectDir: path }),
          }))
      : [...new Set([...recentIds(), ...(mode === "alongside" ? tasks.keys() : [])])].flatMap(
          (id) => {
            const t = tasks.get(id);
            if (
              !t ||
              t.delegate ||
              t.sideOf ||
              (mode === "alongside" && route.page === "task" && route.taskId === id) ||
              !matches(t.title + t.projectDir)
            )
              return [];
            return [
              {
                key: id,
                title: t.title || text.untitled,
                detail: `${folderName(t.projectDir)} · ${statusOf(t).text}`,
                run: () =>
                  mode === "alongside" ? alongside(id) : go({ page: "task", taskId: id }),
              },
            ];
          },
        );
  const shown = rows.slice(0, 60);
  const index = Math.max(0, Math.min(selected, shown.length - 1));
  const id = `${listId}-${index}`;
  const rowId = mode === "recentTasks" ? shown[index]?.key : undefined;
  const snippet = useApp((s) => {
    const last = rowId
      ? s.details
          .get(rowId)
          ?.entries.findLast((e) => e.kind === "message" && !e.background && e.text.trim())
      : undefined;
    return last?.kind === "message" ? last.text.slice(0, 160) : undefined;
  });
  useEffect(() => {
    search.current?.focus();
  }, []);
  useEffect(() => {
    document.getElementById(id)?.scrollIntoView({ block: "nearest" });
  }, [id]);
  function pick(i: number) {
    const row = shown[i];
    if (row) {
      close();
      row.run();
    }
  }
  return (
    <Sheet label={o[mode]} width={560} onClose={close} className="pal oc-search">
      <label>
        <Icon name="search" />
        <input
          ref={search}
          aria-label={o[mode]}
          placeholder={o[mode]}
          value={query}
          aria-controls={listId}
          role="combobox"
          aria-expanded="true"
          aria-activedescendant={shown.length ? id : undefined}
          onChange={(e) => {
            setQuery(e.target.value);
            select(0);
          }}
          onKeyDown={(e) => {
            if (composing(e.nativeEvent) || !shown.length) return;
            if (e.key === "Enter") pick(index);
            else if (e.key === "ArrowDown" || e.key === "ArrowUp")
              select((index + shown.length + (e.key === "ArrowDown" ? 1 : -1)) % shown.length);
            else return;
            e.preventDefault();
          }}
        />
      </label>
      <div className="res" role="listbox" aria-label={o[mode]} id={listId}>
        {shown.map((row, i) => (
          <button
            key={row.key}
            id={`${listId}-${i}`}
            type="button"
            role="option"
            aria-selected={i === index}
            className={i === index ? "mi hot" : "mi"}
            onMouseMove={() => select(i)}
            onClick={() => pick(i)}
          >
            <Icon name={mode === "projectSearch" ? "folder" : "msg"} />
            <bdi className="el">{row.title}</bdi>
            <span className="v el">{row.detail}</span>
          </button>
        ))}
        {!rows.length && <div className="none">{text.nothing}</div>}
      </div>
      {snippet && (
        <div className="lab el" aria-live="polite">
          {snippet}
        </div>
      )}
    </Sheet>
  );
}

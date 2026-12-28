import type { EnginePort, Entry, Response } from "@olivercode/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { locate, type Row } from "./timeline.ts";

type Matches = Extract<Response, { type: "find" }>["matches"];
export function occurrenceAt(matches: Matches, index: number) {
  for (const { entryId, count } of matches) {
    if (index < count) return { entryId, occurrence: index };
    index -= count;
  }
}
export function visibleMatch(matches: Matches, index: number, rows: Row[], entries: Entry[]) {
  const active = occurrenceAt(matches, index);
  if (!active) return {};
  const row = locate(rows, entries, active.entryId);
  if (row < 0) return { target: active.entryId };
  // The visible row can include several streamed entries. Count only earlier
  // hits in this same row. The last page may start halfway through a reply.
  let occurrence = active.occurrence;
  for (let i = matches.findIndex((m) => m.entryId === active.entryId) - 1; i >= 0; i--) {
    const prior = matches[i];
    if (!prior || locate(rows, entries, prior.entryId) !== row) break;
    occurrence += prior.count;
  }
  return { match: { row, occurrence } };
}
function localMatches(rows: Row[], query: string) {
  const needle = query.toLowerCase();
  if (!needle) return [];
  const matches: Matches = [];
  for (const row of rows) {
    const text = row.text.toLowerCase();
    let count = 0;
    for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) count++;
    if (count) matches.push({ entryId: row.key, count });
  }
  return matches;
}
export function useFind(
  engine: EnginePort,
  taskId: string,
  query: string | undefined,
  index: number,
  paged: boolean,
  rows: Row[],
  entries: Entry[],
  stamp: number,
) {
  const [remote, setRemote] = useState<{ query: string; matches?: Matches }>();
  const [search, setSearch] = useState<{ text: string }>();
  const term = search?.text;
  const tail = entries.at(-1)?.entryId;
  const last = useRef({ tail, stamp });
  const throttle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (last.current.tail === tail && last.current.stamp === stamp) return;
    last.current = { tail, stamp };
    if (!query || !paged) return;
    throttle.current ??= setTimeout(() => {
      throttle.current = undefined;
      setSearch((s) => s && { ...s });
    }, 450);
  }, [tail, stamp, paged, query]);
  useEffect(
    () => () => {
      clearTimeout(throttle.current);
      throttle.current = undefined;
    },
    [],
  );
  useEffect(() => {
    if (!query) {
      setSearch(undefined);
      return;
    }
    const timer = setTimeout(() => setSearch({ text: query }), 100);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    if (!paged || !search || search.text !== query) return;
    let active = true;
    const request = () =>
      engine.request({ type: "find", taskId, text: search.text }).then(
        (r) => {
          if (active && r.type === "find") setRemote({ query: search.text, matches: r.matches });
        },
        () => {
          if (active) setRemote({ query: search.text });
        },
      );
    // Throttle a busy conversation without postponing the first search until streaming ends.
    void request();
    return () => {
      active = false;
    };
  }, [engine, taskId, search, query, paged]);
  const matches = useMemo(
    () =>
      !term || term !== query
        ? []
        : paged && remote?.query === term && remote.matches
          ? remote.matches
          : localMatches(rows, term),
    [query, term, rows, remote, paged],
  );
  const total = matches.reduce((n, m) => n + m.count, 0);
  return { total, ...(total ? visibleMatch(matches, index % total, rows, entries) : {}) };
}

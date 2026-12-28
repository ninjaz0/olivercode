import type { Conversation, EnginePort, Entry, Query, Turn } from "@olivercode/contracts";
import { useCallback, useMemo, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useApp } from "../../app/store.ts";
import type { Row } from "./timeline.ts";

type Direction = NonNullable<
  NonNullable<Extract<Query, { type: "conversation" }>["page"]>["direction"]
>;
export interface Anchor {
  id: string;
  offset: number;
}
type Segment = Pick<Conversation, "entries" | "turns" | "page">;
const positions = new WeakMap<EnginePort, Map<string, Anchor>>();
const empty: Segment = { entries: [], turns: [] };
export function visibleAnchor(view: HTMLElement | null, rows: Row[]): Anchor | undefined {
  if (!view) return;
  const { top, bottom } = view.getBoundingClientRect();
  for (const node of view.querySelectorAll<HTMLElement>("[data-row]")) {
    const box = node.getBoundingClientRect();
    if (box.top >= bottom) break;
    const row = rows[Number(node.dataset.row)];
    if (row && row.kind !== "end" && box.bottom > top + 18)
      return { id: row.key, offset: box.top - top };
  }
}
function unique<T>(list: T[], key: (value: T) => string) {
  return [...new Map(list.map((v) => [key(v), v])).values()];
}
export function mergePage(base: Segment, added: Segment, before: boolean): Segment {
  const pair = before ? [added, base] : [base, added];
  const all = unique(
    pair.flatMap((s) => s.entries),
    (e) => e.entryId,
  );
  const entries = before ? all.slice(0, 180) : all.slice(-180);
  const ids = new Set(entries.map((e) => e.turnId));
  const turns = unique(
    pair.flatMap((s) => s.turns),
    (t) => t.turnId,
  ).filter((t) => ids.has(t.turnId));
  return {
    entries,
    turns,
    page: {
      older: !!pair[0]?.page?.older || (!before && entries.length < all.length),
      newer: !!pair[1]?.page?.newer || (before && entries.length < all.length),
    },
  };
}
export function useHistory(taskId: string) {
  const { engine } = useClient();
  const detail = useApp((s) => s.details.get(taskId));
  const latest = useMemo(() => {
    if (!detail) return empty;
    const pins = detail.page?.pinned;
    return pins?.length
      ? {
          ...detail,
          entries: detail.entries.filter((e) => !pins.some((p) => p.entryId === e.entryId)),
        }
      : detail;
  }, [detail]);
  const [segment, setSegment] = useState<Segment>();
  const [destination, setDestination] = useState<Anchor>();
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const seq = useRef(0);
  const saved = useMemo(() => {
    const map = positions.get(engine) ?? new Map<string, Anchor>();
    positions.set(engine, map);
    return map;
  }, [engine]);
  // The task owns this hook. Only explicit navigation supersedes a request.
  // StrictMode replays effects while a restored position may still be loading.
  const cancel = useCallback(() => {
    seq.current++;
    busy.current = false;
    setDestination(undefined);
  }, []);
  const reset = useCallback(() => {
    seq.current++;
    busy.current = false;
    setSegment(undefined);
    setDestination(undefined);
    setFailed(false);
    saved.delete(taskId);
  }, [taskId, saved]);
  const view = segment ?? latest;
  const load = useCallback(
    async (direction: Direction, cursor?: string, anchor?: Anchor) => {
      const extend = direction === "before" || direction === "after";
      if (extend && busy.current) return;
      const token = ++seq.current;
      busy.current = true;
      setFailed(false);
      try {
        const r = await engine.request({
          type: "conversation",
          taskId,
          page: { direction, cursor, limit: 60 },
        });
        if (token !== seq.current || r.type !== "conversation" || r.task.taskId !== taskId) return;
        if (extend) {
          const combined = mergePage(view, r, direction === "before");
          setSegment(combined);
          setDestination(anchor && { ...anchor });
        } else if (r.page?.target) {
          setSegment(r);
          setDestination({ id: r.page.target, offset: anchor?.offset ?? 16 });
        }
      } catch {
        if (token === seq.current) setFailed(true);
      } finally {
        if (token === seq.current) busy.current = false;
      }
      return token === seq.current;
    },
    [engine, taskId, view],
  );
  const display = useMemo(() => {
    if (!segment) return latest;
    const current = new Map<string, Entry>(latest.entries.map((e) => [e.entryId, e]));
    const turns = new Map<string, Turn>(latest.turns.map((t) => [t.turnId, t]));
    const entries = segment.entries.map((e) => current.get(e.entryId) ?? e);
    const last = entries.at(-1);
    const at = last ? latest.entries.findIndex((e) => e.entryId === last.entryId) : -1;
    // A jump may overlap the first row of the latest page. Honor its own
    // window until the reader pages forward to the live end.
    const live = at >= 0 && !segment.page?.newer;
    if (live) entries.push(...latest.entries.slice(at + 1));
    const merged = unique(
      [...segment.turns.map((t) => turns.get(t.turnId) ?? t), ...(live ? latest.turns : [])],
      (t) => t.turnId,
    );
    return {
      entries,
      turns: merged,
      page: { ...segment.page, older: !!segment.page?.older, newer: !live },
    };
  }, [segment, latest]);
  return {
    ...display,
    cancel,
    paged: !!latest.page?.older,
    progress: !display.page?.newer ? detail?.progress : undefined,
    saved,
    load,
    reset,
    destination,
    failed,
    busy,
    detached: !!segment,
  };
}

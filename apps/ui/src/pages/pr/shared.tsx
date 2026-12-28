import type {
  AppClient,
  ForgeDetail,
  ForgeLink,
  ForgePull,
  ForgeRepo,
  ForgeScope,
} from "@olivercode/contracts";
import { type ReactNode, useRef, useState, useSyncExternalStore } from "react";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import {
  Button,
  Done,
  Empty,
  Failed,
  Icon,
  IconButton,
  Spinner,
  Waiting,
} from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import { checks, problem, states, t } from "./text.ts";
import "./pr.css";

export const repository = (r: ForgeRepo) => [r.site?.origin ?? r.host, r.owner, r.name].join("/");
export const same = (a: ForgeScope, b: ForgeScope) =>
  a.repo.site?.id === b.repo.site?.id &&
  a.account === b.account &&
  repository(a.repo).toLowerCase() === repository(b.repo).toLowerCase();
export const rev = ({ number, base, head }: ForgePull) => ({ number, base, head });
export const short = (s: string) => s.slice(0, 8);
export const part = (s: ForgeScope) => ({ repo: s.repo, account: s.account });
export function useAction() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>();
  const current = useRef(false);
  return {
    busy,
    error,
    setError,
    run: async (fn: () => Promise<unknown>) => {
      if (current.current) return;
      current.current = true;
      setBusy(true);
      setError(undefined);
      try {
        await fn();
      } catch (e) {
        setError(e);
      } finally {
        current.current = false;
        setBusy(false);
      }
    },
  };
}
export function Pending({ error, retry }: { error?: unknown; retry?: () => void }) {
  return (
    <Empty>
      {error ? (
        <>
          <span role="alert">{problem(error)}</span>
          {retry && (
            <Button size="sm" onClick={retry}>
              {t.reload}
            </Button>
          )}
        </>
      ) : (
        <span role="status">
          <Spinner /> {t.loading}
        </span>
      )}
    </Empty>
  );
}
export function Dialog({
  label,
  close,
  children,
  width = 490,
  busy = false,
  error,
}: {
  label: string;
  close: () => void;
  children: ReactNode;
  width?: number;
  busy?: boolean;
  error?: unknown;
}) {
  return (
    <Sheet
      label={label}
      width={width}
      onClose={() => {
        if (!busy) close();
      }}
      className="pr-dialog"
    >
      <div className="f">
        <h3 className="sp">{label}</h3>
        <IconButton label={t.close} icon="x" disabled={busy} onClick={close} />
      </div>
      {children}
      {busy && (
        <p role="status">
          <Spinner /> {t.wait}
        </p>
      )}
      {error != null && (
        <div className="rd" role="alert">
          {problem(error)}
        </div>
      )}
    </Sheet>
  );
}
export function Check({ state, compact }: { state: ForgePull["checks"]; compact?: boolean }) {
  return (
    <span className="f pr-check" title={checks[state]}>
      {state === "passed" ? (
        <Done />
      ) : state === "failed" ? (
        <Failed />
      ) : state === "running" ? (
        <Spinner />
      ) : (
        <Waiting />
      )}
      {!compact && <span>{checks[state]}</span>}
    </span>
  );
}
export function Badge({ p }: { p: ForgePull }) {
  const label =
    p.state !== "open"
      ? states[p.state]
      : p.draft
        ? t.draft
        : p.ready
          ? "可以合并了"
          : p.awaitingReview || p.review === "required" || p.requested
            ? "还需要别人看"
            : p.review === "approved"
              ? t.approved
              : undefined;
  return label ? (
    <span className={p.state === "merged" ? "tag P" : p.review === "approved" ? "tag A" : "tag"}>
      {label}
    </span>
  ) : null;
}
export function date(at: number) {
  const days = Math.floor((Date.now() - at) / 86400000);
  return days > 1
    ? days + t.day
    : days === 1
      ? t.yesterday
      : Date.now() - at < 60000
        ? t.now
        : new Date(at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}
function createCache(f: AppClient["forge"]) {
  const subscribers = new Set<() => void>();
  let links: ForgeLink[] = [],
    revision = 0,
    off: (() => void) | undefined;
  function refresh() {
    const token = ++revision;
    void f
      .links({})
      .then((r) => {
        if (token !== revision) return;
        links = r.links;
        for (const fn of subscribers) fn();
      })
      .catch(() => {});
  }
  return {
    read: () => links,
    subscribe(fn: () => void) {
      subscribers.add(fn);
      if (!off) {
        off = f.subscribe((e) => {
          if (e.type === "links") refresh();
        });
        refresh();
      }
      return () => {
        subscribers.delete(fn);
        if (!subscribers.size) {
          off?.();
          off = undefined;
          revision++;
        }
      };
    },
  };
}
const caches = new WeakMap<AppClient["forge"], ReturnType<typeof createCache>>();
export function useLinks() {
  const { forge } = useClient();
  const cache = caches.get(forge) ?? createCache(forge);
  caches.set(forge, cache);
  return useSyncExternalStore(cache.subscribe, cache.read);
}
export function TaskLink({ id, small }: { id: string; small?: boolean }) {
  const l = useLinks().find((x) => x.taskId === id);
  if (!l) return null;
  const title = `${t.title} #${l.number} · ${states[l.state]} · ${checks[l.checks]}`;
  const tag = (
    <span
      className={`pr-tag f ${l.state === "merged" ? "pu" : l.checks === "failed" ? "rd" : "k2"}`}
      title={title}
    >
      <Icon name="merge" size="s" />
      {l.reviewTask && "审查 "}#{l.number}
      {!small && <Check state={l.checks} compact />}
      {small && l.checks === "failed" && "!"}
    </span>
  );
  return small ? (
    tag
  ) : (
    <button
      type="button"
      aria-label={title}
      onClick={() => go({ page: "task", taskId: id, panel: "pr" })}
    >
      {tag}
    </button>
  );
}
export function taskPage(id: string) {
  go({ page: "task", taskId: id });
}
export function openPull(l: Pick<ForgeLink, "repo" | "number" | "taskId">) {
  go({ page: "pr", taskId: l.taskId, repo: l.repo, number: l.number });
}
export type Context = { scope: ForgeScope; d: ForgeDetail; taskId?: string };

import {
  type RemoteReply,
  remoteImageCount,
  remoteImageLimit,
  remoteImageTypes,
  ServiceError,
} from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../app/client.tsx";
import { draftFor, linkText } from "../composer/draft.ts";
import { Button, Segmented, Spinner, Toggle } from "../kit/basic.tsx";
import { hasLayer, Sheet } from "../kit/overlay.tsx";
import { Select } from "../pages/settings/Controls.tsx";
import { useKeys } from "../shortcuts/useKeys.ts";
import { showBoard } from "./Board.tsx";
import { blocked, choose, issues, type Option, upload } from "./dispatch.ts";
import { dispatchEventName, useComputers, useOperation } from "./state.tsx";
import { badge, w } from "./text.ts";

const id = (o: Option) => `${o.peer.hostId}/${o.project.projectId}`;
const d = {
  title: "派到别的电脑",
  auto: "自动",
  manual: "指定电脑",
  match: "按这个项目的内容匹配",
  agent: "用哪个 AI",
  copy: "单独开一份",
  send: "派到",
  hint: "想让它做什么？",
  none: "没有合适的电脑",
  failed: "没有派出，请检查对方的项目、登录和权限。",
  parts: "仅带文字和图片，本机路径和文件不发送。",
  paste: "可粘贴图片",
  photo: "图片",
  invalid: "可带 8 张图片，单张不超过 10 MB。",
  check: "重新检查",
  loading: "正在核对项目、登录和负载…",
  confirm: "在对方按次询问权限",
  ready: "空闲",
  failedRead: "项目列表暂时不可用，请重试。",
};
export function DispatchButton({ groupId, board = false }: { groupId?: string; board?: boolean }) {
  const { computers } = useComputers();
  const [open, set] = useState<string>();
  const keys = useKeys();
  useEffect(() => {
    if (board || !computers.length) return;
    const show = (e: Event) => set((e as CustomEvent<string>).detail);
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat || hasLayer()) return;
      if (keys.match(e, "selectComputer") || keys.match(e, "nextComputer")) {
        e.preventDefault();
        set(
          keys.match(e, "nextComputer") ? (computers.find((p) => !blocked(p))?.hostId ?? "") : "",
        );
      }
    };
    window.addEventListener(dispatchEventName, show);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener(dispatchEventName, show);
      window.removeEventListener("keydown", key);
    };
  }, [board, computers, keys]);
  if (!computers.length) return null;
  return (
    <>
      <Button size="sm" onClick={() => set("")}>
        {d.title}
      </Button>
      {open !== undefined && (
        <Dispatch preferred={open} board={board} groupId={groupId} close={() => set(undefined)} />
      )}
    </>
  );
}
function Dispatch({
  preferred,
  groupId,
  board,
  close,
}: {
  groupId?: string;
  board: boolean;
  preferred: string;
  close: () => void;
}) {
  const keys = useKeys();
  const client = useClient(),
    { computers } = client;
  const { computers: peers, automatic } = useComputers();
  const [draft] = useState(() =>
    board ? undefined : draftFor(client, undefined, false, groupId).get(),
  );
  const [text, write] = useState(draft ? linkText(draft) : "");
  const [photos, setPhotos] = useState(
    () =>
      draft?.parts.flatMap((p) =>
        "file" in p && p.file.type === "image" ? [{ ...p.file, id: p.id }] : [],
      ) ?? [],
  );
  const [mode, setMode] = useState(automatic && !preferred ? "auto" : "manual"),
    auto = mode === "auto";
  const [copy, separate] = useState(false),
    [key, pick] = useState(""),
    [agent, select] = useState("");
  const [options, put] = useState<Option[]>([]),
    [loading, wait] = useState(true);
  const [results, show] = useState<ReturnType<typeof choose>>(),
    [failed, warn] = useState(new Set<string>());
  const { busy, error, run, report } = useOperation();
  const [hosts, setHosts] = useState(peers);
  const retry = () => {
    put([]);
    show(undefined);
    setHosts([...peers]);
  };
  useEffect(() => {
    let stale = false;
    wait(true);
    const errors = new Set<string>();
    void Promise.all(
      hosts.map(async (peer) => {
        if (blocked(peer)) return [];
        try {
          const r = await computers.visit({ hostId: peer.hostId, call: { type: "projects" } });
          if (r.type === "projects") return r.projects.map((project) => ({ peer, project }));
        } catch {}
        errors.add(peer.hostId);
        return [];
      }),
    ).then((items) => {
      if (!stale) {
        put(items.flat());
        warn(errors);
        wait(false);
      }
    });
    return () => {
      stale = true;
    };
  }, [computers, hosts]);
  const anchor = key
    ? options.find((o) => id(o) === key)
    : preferred
      ? options.find((o) => o.peer.hostId === preferred)
      : options[0];
  useEffect(() => {
    const cycle = (e: KeyboardEvent) => {
      if (busy || e.defaultPrevented || e.isComposing || !keys.match(e, "nextComputer")) return;
      e.preventDefault();
      const online = Array.from(new Set(options.map((o) => o.peer.hostId)));
      const next = online[(online.indexOf(anchor?.peer.hostId ?? "") + 1) % online.length];
      const target =
        options.find((o) => o.peer.hostId === next && o.project.name === anchor?.project.name) ??
        options.find((o) => o.peer.hostId === next);
      if (target) {
        setMode("manual");
        pick(id(target));
        show(undefined);
      }
    };
    window.addEventListener("keydown", cycle);
    return () => window.removeEventListener("keydown", cycle);
  }, [anchor, options, keys, busy]);
  const ai = anchor?.project.agents.find((a) => a.agentId === agent) ?? anchor?.project.agents[0];
  useEffect(() => {
    show(undefined);
    if (!auto || !anchor || !ai) return;
    let stale = false;
    const checks = new Map<Option, Extract<RemoteReply, { type: "capacity" }>>();
    void Promise.all(
      options
        .filter(
          (o) =>
            o.project.name === anchor.project.name && (o.peer.weight !== "manual" || o === anchor),
        )
        .map(async (o) => {
          try {
            const r = await computers.visit({
              hostId: o.peer.hostId,
              call: { type: "capacity", projectId: o.project.projectId, agentId: ai.agentId },
            });
            if (r.type === "capacity") checks.set(o, r);
          } catch {}
        }),
    ).then(() => {
      if (!stale) show(choose(hosts, options, anchor, ai.agentId, checks));
    });
    return () => {
      stale = true;
    };
  }, [auto, anchor, ai, hosts, options, computers]);
  const best = results?.find((r) => !r.why),
    target = auto ? best?.target : anchor;
  const live =
    target &&
    peers.find(
      (p) => p.hostId === target.peer.hostId && p.grant?.deviceId === target.peer.grant?.deviceId,
    );
  const label = (o: Option) =>
    `${o.project.name} · ${badge(o.peer)} / ${o.project.projectId.slice(0, 4)}`;
  const checking = loading || (auto && !!anchor && !results);
  const send = () =>
    run(async () => {
      if (!target || !ai || !live || blocked(live) || (auto && !best?.version)) return;
      if (photos.length > remoteImageCount) throw new ServiceError("invalid_image");
      const { hostId, grant } = live;
      const images = await upload(computers, hostId, photos);
      const r = await computers.visit({
        hostId,
        call: {
          type: "create",
          commandId: crypto.randomUUID(),
          projectId: target.project.projectId,
          agentId: ai.agentId,
          permission: "ask",
          match: auto ? best?.version : undefined,
          copy,
          text,
          images,
        },
      });
      if (r.type === "error") throw new ServiceError(r.code);
      if (r.type !== "receipt" || !r.taskId || !["accepted", "done"].includes(r.status))
        throw new Error(d.failed);
      await computers.refresh({ hostId }).catch(() => {});
      close();
      showBoard(JSON.stringify([hostId, grant?.deviceId, r.taskId]));
    }, d.failed);
  return (
    <Sheet
      label={d.title}
      width={520}
      className="remote-sheet pc-sheet"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <h3>{d.title}</h3>
      <div className="remote-form">
        {automatic && (
          <Segmented
            wide
            label={w.host}
            options={[
              { value: "auto", label: d.auto },
              { value: "manual", label: d.manual },
            ]}
            value={mode}
            onChange={(v) => {
              show(undefined);
              setMode(v);
            }}
          />
        )}
        {!!options.length && (
          <div className="remote-field">
            {auto ? d.match : w.project}
            <Select
              label={w.project}
              value={anchor ? label(anchor) : "选择项目"}
              options={options.map((o) => ({ value: id(o), label: label(o) }))}
              onChange={(v) => {
                show(undefined);
                pick(v);
              }}
            />
          </div>
        )}
        {ai && (
          <div className="remote-field">
            {d.agent}
            <Select
              label={d.agent}
              value={ai.name}
              options={
                anchor?.project.agents.map((a) => ({ value: a.agentId, label: a.name })) ?? []
              }
              onChange={(v) => {
                show(undefined);
                select(v);
              }}
            />
          </div>
        )}
        {checking ? (
          <p>
            <Spinner /> {d.loading}
          </p>
        ) : (
          <>
            {(!target || !live || blocked(live)) && <b>{d.none}</b>}
            {hosts.map((p) => {
              const state = results?.find((r) => r.peer === p);
              const reason = failed.has(p.hostId)
                ? d.failedRead
                : (blocked(p) ??
                  state?.why ??
                  (state
                    ? issues.ready
                    : options.some((o) => o.peer === p)
                      ? undefined
                      : issues.project));
              return (
                reason && (
                  <small key={p.hostId} className="pc-bar">
                    {badge(p)}
                    <span className="sp" />
                    {reason}
                  </small>
                )
              );
            })}
          </>
        )}
        <div className="remote-field">
          {d.copy}
          <Toggle label={d.copy} checked={copy} onChange={separate} />
        </div>
        <textarea
          placeholder={`${d.hint} · ${d.paste}`}
          value={text}
          onChange={(e) => write(e.target.value)}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files);
            if (!files.length) return;
            e.preventDefault();
            if (
              files.length + photos.length > remoteImageCount ||
              files.some(
                (f) => !remoteImageTypes.safeParse(f.type).success || f.size > remoteImageLimit,
              )
            )
              return report(d.invalid);
            run(async () => {
              const add = await Promise.all(
                files.map(async (f) => ({
                  id: crypto.randomUUID(),
                  type: "image" as const,
                  mimeType: f.type,
                  data: await new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
                    reader.onerror = reject;
                    reader.readAsDataURL(f);
                  }),
                })),
              );
              setPhotos((old) => [...old, ...add]);
            });
          }}
        />
        {!!draft?.parts.length && <small>{d.parts}</small>}
        {!!photos.length && (
          <div className="pc-bar">
            {photos.map((p, i) => (
              <Button key={p.id} size="sm" onClick={() => setPhotos(photos.filter((q) => q !== p))}>
                {d.photo} {i + 1} ×
              </Button>
            ))}
          </div>
        )}
        <small>{d.confirm}</small>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="bs">
        <Button disabled={busy || checking} onClick={retry}>
          {d.check}
        </Button>
        <Button disabled={busy} onClick={close}>
          {w.cancel}
        </Button>
        <Button
          disabled={busy || checking || !live || !!blocked(live) || !ai || !text.trim()}
          kind="primary"
          onClick={send}
        >
          {busy && <Spinner />}
          {d.send} {target ? badge(target.peer) : w.remote}
        </Button>
      </div>
    </Sheet>
  );
}

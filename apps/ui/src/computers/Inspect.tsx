import type { Computer, RemoteReply } from "@olivercode/contracts";
import { useEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { Button, Icon, Segmented, Spinner } from "../kit/basic.tsx";
import { Sheet, useToast } from "../kit/overlay.tsx";
import { useOperation } from "./state.tsx";
import { badge, last, w } from "./text.ts";

const d = {
  open: "远端查看",
  preview: "网页画面",
  terminal: "终端",
  files: "文件",
  read: "仅查看这个任务的终端输出",
  none: "这个任务还没有终端记录。",
  unavailable: "画面暂时不可用，请在对方电脑打开该任务的网页。",
  permission: "只显示获准的任务。可在对方电脑配对时逐个允许网页画面。",
  back: "上一级",
  download: "下载",
  saved: "已保存到本机",
  failed: "无法下载，请检查文件是否变化、包含密钥或已被移除。",
  empty: "这里没有可显示的文件。",
  partial: "列表过长，部分文件未显示。",
};
type Tab = "terminal" | "files" | "preview";
type Result = Extract<RemoteReply, { type: Tab }>;
export function Inspect({ p, taskId }: { p: Computer; taskId: string }) {
  const [tab, choose] = useState<Tab>();
  const { computers } = useClient(),
    toast = useToast();
  const [path, change] = useState(""),
    [result, set] = useState<Result>(),
    [failed, warn] = useState(false);
  const { busy, error, run } = useOperation();
  const panel = useRef<HTMLDivElement>(null);
  const { hostId } = p,
    online = p.status === "online",
    details = p.grant?.permissions.includes("details");
  const options = (["files", "terminal", "preview"] as const)
    .filter(
      (t) =>
        p.features.includes(t) &&
        (t === "terminal"
          ? p.grant?.permissions.includes("terminal")
          : details && (t !== "preview" || p.grant?.screens?.includes(taskId))),
    )
    .map((value) => ({ value, label: d[value] }));
  const allowed = options.some((o) => o.value === tab);
  useEffect(() => {
    if (!tab || !online || !allowed) return;
    let stale = false,
      timer: number | undefined;
    const read = async () => {
      try {
        const r = await computers.visit({
          hostId,
          call: tab === "files" ? { type: tab, taskId, path } : { type: tab, taskId },
        });
        if (stale) return;
        if (r.type !== tab) throw new Error();
        const el = panel.current,
          follow = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        set(r);
        warn(false);
        if (follow && tab === "terminal" && el)
          requestAnimationFrame(() => {
            el.scrollTop = el.scrollHeight;
          });
      } catch {
        if (!stale) warn(true);
      }
      if (!stale && tab !== "files")
        timer = window.setTimeout(() => void read(), tab === "terminal" ? 1500 : 1000);
    };
    void read();
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [tab, path, hostId, taskId, online, allowed, computers]);
  const show = (tab?: Tab, next = "") => {
    set(undefined);
    warn(false);
    change(next);
    choose(tab);
  };
  if (!options.length) return null;
  return (
    <>
      <Button size="sm" onClick={() => show(options[0]?.value)}>
        {d.open}
      </Button>
      {tab && allowed && (
        <Sheet label={d.open} width={670} onClose={() => show()} className="pc-sheet remote-sheet">
          <h3>
            {badge(p)} · {last(p)}
          </h3>
          <Segmented label={d.open} wide options={options} value={tab} onChange={(v) => show(v)} />
          <div className="pc-inspect" ref={panel}>
            {!result && !failed && online && <Spinner />}
            {result?.type === "terminal" && (
              <>
                <small>{d.read}</small>
                {!result.terminals.length && <p>{d.none}</p>}
                {result.terminals.map((t) => (
                  <section key={t.title}>
                    <b>{t.title}</b>
                    {t.running && <small> · {w.running}</small>}
                    <pre>
                      {t.data
                        .split("\u001b")
                        .map((line, index) =>
                          index ? line.replace(/^\[[0-9;?]*[a-z]/i, "") : line,
                        )
                        .join("")}
                    </pre>
                  </section>
                ))}
              </>
            )}
            {result?.type === "preview" && online && !failed && (
              <img src={`data:image/jpeg;base64,${result.data}`} alt={d.preview} />
            )}
            {result?.type === "files" && (
              <>
                {path && (
                  <Button
                    size="sm"
                    onClick={() => show("files", path.split("/").slice(0, -1).join("/"))}
                  >
                    {d.back} · {path}
                  </Button>
                )}
                {!result.items.length && <p>{d.empty}</p>}
                {result.items.map((i) => (
                  <div className="pc-bar" key={i.path}>
                    <Icon name={i.kind === "dir" ? "folder" : "file"} />
                    <bdi className="el pc-flex">{i.name}</bdi>
                    {i.kind === "dir" ? (
                      <Button size="sm" onClick={() => show("files", i.path)}>
                        {w.details}
                      </Button>
                    ) : (
                      p.grant?.permissions.includes("download") &&
                      p.features.includes("download") && (
                        <Button
                          size="sm"
                          disabled={busy || !online}
                          onClick={() =>
                            run(async () => {
                              const { saved } = await computers.download({
                                hostId,
                                taskId,
                                path: i.path,
                              });
                              if (saved) toast(d.saved);
                            }, d.failed)
                          }
                        >
                          {busy ? <Spinner /> : d.download}
                        </Button>
                      )
                    )}
                  </div>
                ))}
                {result.truncated && <p>{d.partial}</p>}
              </>
            )}
            {(!online || failed) && (
              <p role="alert">
                {!online ? w.offline : tab === "preview" ? d.unavailable : w.failed}
              </p>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
          <div className="bs">
            {!p.grant?.screens?.includes(taskId) && (
              <small className="pc-flex">{d.permission}</small>
            )}
            <Button onClick={() => show()}>{w.close}</Button>
          </div>
        </Sheet>
      )}
    </>
  );
}

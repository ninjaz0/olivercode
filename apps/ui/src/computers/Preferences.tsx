import type { Computer, RemoteReply } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../app/client.tsx";
import { Button, Segmented, Spinner } from "../kit/basic.tsx";
import { Sheet } from "../kit/overlay.tsx";
import { useComputers, useOperation } from "./state.tsx";
import { badge, w } from "./text.ts";

type Theme = Extract<RemoteReply, { type: "preferences" }>["theme"];
const themes = { system: "跟随系统", light: "浅色", dark: "深色" };
const d = {
  title: "批量设置",
  apply: "统一外观",
  skip: "未授权或无法连接",
  failed: "未修改，请刷新核对",
  done: "已修改",
  changed: "电脑状态有变化，请刷新后重试。",
  refresh: "刷新",
  theme: "外观",
};
type Row = { p: Computer; theme?: Theme; status?: string };
export function Preferences() {
  const { computers: peers } = useComputers(),
    { computers } = useClient();
  const [all, open] = useState<Computer[]>(),
    [rows, show] = useState<Row[]>([]),
    [wanted, set] = useState(new Set<string>()),
    [theme, pick] = useState<Theme>("system");
  const { run, busy, error } = useOperation();
  useEffect(() => {
    if (!all) return;
    let stale = false;
    show([]);
    void Promise.all(
      all.map(async (p): Promise<Row> => {
        if (
          p.features.includes("preferences") &&
          p.grant?.permissions.includes("preferences") &&
          !p.grant.taskIds
        ) {
          try {
            const r = await computers.visit({ hostId: p.hostId, call: { type: "preferences" } });
            if (r.type === "preferences") return { p, theme: r.theme };
          } catch {}
        }
        return { p };
      }),
    ).then((results) => {
      if (!stale) {
        show(results);
        set(new Set(results.filter((r) => r.theme).map((r) => r.p.hostId)));
      }
    });
    return () => {
      stale = true;
    };
  }, [all, computers]);
  const update = () =>
    run(async () => {
      for (const row of rows) {
        const { p, theme: expected } = row;
        if (!expected || !wanted.has(p.hostId) || expected === theme) continue;
        let ok = false;
        try {
          const r = await computers.visit({
            hostId: p.hostId,
            call: { type: "preferences", change: { theme, expected } },
          });
          ok = r.type === "preferences" && r.theme === theme;
        } catch {}
        show((old) =>
          old.map((x) =>
            x.p === p ? { p, theme: ok ? theme : undefined, status: ok ? d.done : d.failed } : x,
          ),
        );
      }
    }, d.changed);
  const online = peers.filter((p) => p.status === "online");
  const count = rows.filter((r) => wanted.has(r.p.hostId) && r.theme && r.theme !== theme).length;
  return (
    <>
      <Button size="sm" disabled={!online.length} onClick={() => open(online)}>
        {d.title}
      </Button>
      {all && (
        <Sheet
          className="remote-sheet pc-sheet"
          label={d.title}
          width={460}
          onClose={() => {
            if (!busy) open(undefined);
          }}
        >
          <h3>
            {d.title} · {d.theme}
          </h3>
          <div className="remote-form">
            {all.length && !rows.length ? <Spinner /> : null}
            {[...(Object.keys(themes) as Theme[]), undefined].map((key) => {
              const list = rows.filter((r) => r.theme === key);
              return (
                !!list.length && (
                  <div key={key ?? "skip"}>
                    <b>
                      {key ? themes[key] : d.skip} · {list.length}
                    </b>
                    <div className="gp pc-files">
                      {list.map(({ p, status }) => (
                        <label key={p.hostId} className="pc-bar">
                          <input
                            type="checkbox"
                            disabled={!key || busy}
                            checked={!!key && wanted.has(p.hostId)}
                            onChange={(e) => {
                              const next = new Set(wanted);
                              if (e.target.checked) next.add(p.hostId);
                              else next.delete(p.hostId);
                              set(next);
                            }}
                          />
                          <bdi>{badge(p)}</bdi>
                          <span className="sp" />
                          <small>{status}</small>
                        </label>
                      ))}
                    </div>
                  </div>
                )
              );
            })}
            <Segmented
              wide
              value={theme}
              label={d.theme}
              options={(Object.keys(themes) as Theme[]).map((value) => ({
                value,
                label: themes[value],
              }))}
              onChange={pick}
            />
          </div>
          {error && <p role="alert">{error}</p>}
          <div className="bs">
            <Button disabled={busy || !online.length} onClick={() => open(online)}>
              {d.refresh}
            </Button>
            <Button disabled={busy} onClick={() => open(undefined)}>
              {w.close}
            </Button>
            <Button kind="primary" disabled={busy || !count} onClick={update}>
              {d.apply} · {count}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}

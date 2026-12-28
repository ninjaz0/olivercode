import type { ForgePull, ForgeScope } from "@olivercode/contracts";
import { useEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button } from "../../kit/basic.tsx";
import { Dialog, rev, useAction } from "./shared.tsx";
import { outcomes, problem } from "./text.ts";

export function useCloseRange(list: ForgePull[], scope: ForgeScope, refresh: () => void) {
  const anchor = useRef<number>(undefined);
  const [selected, set] = useState<ForgePull[]>([]);
  const [confirm, show] = useState(false);
  useEffect(() => {
    const end = () => {
      anchor.current = undefined;
    };
    const cancel = (e: KeyboardEvent) => {
      if (!confirm && e.key === "Escape") {
        end();
        set([]);
      }
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("blur", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", cancel);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("blur", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", cancel);
    };
  }, [confirm]);
  function extend(p: ForgePull) {
    const i = list.findIndex((x) => x.number === anchor.current),
      j = list.indexOf(p);
    if (i < 0 || j < 0) return;
    set(list.slice(Math.min(i, j), Math.max(i, j) + 1).filter((x) => x.state === "open"));
  }
  return {
    start(p: ForgePull) {
      anchor.current = p.number;
      extend(p);
    },
    extend,
    selected: (p: ForgePull) => selected.some((x) => x.number === p.number),
    clear: () => set([]),
    controls: !!selected.length && (
      <div className="pr-row">
        <Button size="sm" onClick={() => set([])}>
          取消选择
        </Button>
        <Button kind="danger" size="sm" onClick={() => show(true)}>
          关闭所选 {selected.length} 项
        </Button>
        {confirm && (
          <BatchClose
            pulls={selected}
            scope={scope}
            close={() => {
              set([]);
              show(false);
              refresh();
            }}
          />
        )}
      </div>
    ),
  };
}
function BatchClose({
  pulls,
  scope,
  close,
}: {
  pulls: ForgePull[];
  scope: ForgeScope;
  close: () => void;
}) {
  const { forge } = useClient();
  const { run, busy, error } = useAction();
  const [results, report] = useState<string[]>([]);
  const stop = useRef(false);
  function submit() {
    void run(async () => {
      const rows = [];
      for (const p of pulls) {
        if (stop.current) break;
        try {
          const plan = await forge.plan({ ...scope, action: { kind: "close", ...rev(p) } });
          if (stop.current) break;
          const r = await forge.execute({
            planId: plan.planId,
            version: plan.version,
            actionId: crypto.randomUUID(),
          });
          rows.push(outcomes[r.outcome]);
          report([...rows]);
          if (r.outcome === "unknown") break;
        } catch (e) {
          rows.push(problem(e));
          report([...rows]);
          break;
        }
      }
    });
  }
  return (
    <Dialog close={close} label="批量关闭合并请求" error={error} busy={busy}>
      <p>
        {scope.repo.owner}/{scope.repo.name} · @{scope.account}
      </p>
      {pulls.map((p, i) => (
        <div key={p.number} className="pr-row">
          <span className="sp el">
            #{p.number} {p.title}
          </span>
          <span className="m">{p.head.slice(0, 8)}</span>
          <span>{results[i] ?? "未执行"}</span>
        </div>
      ))}
      <div className="bs">
        {busy ? (
          <Button
            onClick={() => {
              stop.current = true;
            }}
          >
            完成当前项后停止
          </Button>
        ) : (
          <>
            <Button onClick={close}>{results.length ? "完成" : "取消"}</Button>
            {!results.length && (
              <Button kind="danger" onClick={submit}>
                确认关闭 {pulls.length} 项
              </Button>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

import type { ForgePull, ForgeScope } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button } from "../../kit/basic.tsx";
import { Dialog, rev, same, useLinks } from "./shared.tsx";
import { problem, t } from "./text.ts";

type Entry = { pull: ForgePull; taskId: string };
export function Guides({
  scope,
  pulls,
  refresh,
}: {
  scope: ForgeScope;
  pulls: ForgePull[];
  refresh: () => void;
}) {
  const links = useLinks();
  const [batch, open] = useState<Entry[]>();
  const choices = pulls.flatMap((pull) => {
    const link = links.find(
      (l) => same(l, scope) && l.number === pull.number && l.head === pull.head,
    );
    return link ? [{ pull, taskId: link.taskId }] : [];
  });
  return (
    <>
      {choices.length > 1 && (
        <Button size="sm" onClick={() => open(choices)}>
          {t.guides}
        </Button>
      )}
      {batch && (
        <Batch
          entries={batch}
          scope={scope}
          close={() => {
            open(undefined);
            refresh();
          }}
        />
      )}
    </>
  );
}
function Batch({
  entries,
  scope,
  close,
}: {
  entries: Entry[];
  scope: ForgeScope;
  close: () => void;
}) {
  const { forge } = useClient();
  const [selected, pick] = useState<number[]>([]);
  const [results, report] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  async function start() {
    setBusy(true);
    for (const n of selected) {
      const entry = entries.find((e) => e.pull.number === n);
      if (!entry) continue;
      let text: string;
      try {
        const result = await forge.assist({
          ...scope,
          ...rev(entry.pull),
          taskId: entry.taskId,
          kind: "guide",
        });
        text = result.source === "model" ? t.guideReady : t.guideSkipped;
      } catch (e) {
        text = problem(e);
      }
      report((r) => ({ ...r, [n]: text }));
    }
    setBusy(false);
  }
  const done = !!Object.keys(results).length;
  return (
    <Dialog label={t.guides} busy={busy} close={close}>
      <p className="k2">{t.guideBatch}</p>
      <div className="gp">
        {entries.map(({ pull: p }) => (
          <label className="sr" key={p.number}>
            <input
              type="checkbox"
              disabled={busy || done}
              checked={selected.includes(p.number)}
              onChange={(e) =>
                pick(
                  e.target.checked
                    ? [...selected, p.number]
                    : selected.filter((n) => n !== p.number),
                )
              }
            />
            <span className="sp el">
              #{p.number} · {p.title}
            </span>
            <small>{results[p.number]}</small>
          </label>
        ))}
      </div>
      {!done && (
        <Button kind="primary" disabled={busy || !selected.length} onClick={() => void start()}>
          {t.guideStart} · {selected.length}
        </Button>
      )}
    </Dialog>
  );
}

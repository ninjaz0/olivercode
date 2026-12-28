import type { ImportItem } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button, Empty, Icon } from "../../../kit/basic.tsx";
import { Sheet, useToast } from "../../../kit/overlay.tsx";
import { ErrorLine, iconOf, Loading } from "./controls.tsx";
import { copy, problem } from "./text.ts";

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const { setup } = useClient();
  const toast = useToast();
  const [items, setItems] = useState<ImportItem[]>();
  const [checked, setChecked] = useState(new Set<string>());
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);

  useEffect(() => {
    let alive = true;
    if (attempt > 0) setItems(undefined);
    setError("");
    // StrictMode may unmount immediately. Only a visible, user-opened sheet scans.
    queueMicrotask(() => {
      if (!alive) return;
      void setup.importScan({}).then(
        ({ items }) => {
          if (!alive) return;
          setItems(items);
          setChecked(new Set(items.filter((i) => i.suggested).map((i) => i.importId)));
        },
        (e) => {
          if (alive) setError(problem(e, copy.failedScan));
        },
      );
    });
    return () => {
      alive = false;
    };
  }, [setup, attempt]);
  async function run() {
    if (running || !checked.size) return;
    setRunning(true);
    setError("");
    try {
      const { imported, skipped } = await setup.importRun({ importIds: [...checked] });
      toast(copy.imported(imported, skipped));
      onClose();
    } catch (e) {
      setError(problem(e, copy.failedImport));
    } finally {
      setRunning(false);
    }
  }
  return (
    <Sheet
      label={copy.importTitle}
      width={480}
      onClose={() => {
        if (!running) onClose();
      }}
      className="ai-sheet"
    >
      <h3>{copy.importTitle}</h3>
      <div className="ai-rows ai-import">
        {!items && !error && <Loading>{copy.scanning}</Loading>}
        {items?.length === 0 && <Empty>{copy.noHistory}</Empty>}
        {items?.map(({ importId: id, projectDir, agentId, conversations }) => {
          const name = projectDir.split(/[/\\]/).filter(Boolean).at(-1) ?? projectDir;
          const label = `${agentId === "codex" ? "Codex" : agentId === "pi" ? "Pi" : "Claude Code"} ${projectDir}`;
          return (
            <label className="pk" key={id} title={label}>
              <input
                type="checkbox"
                checked={checked.has(id)}
                disabled={running}
                aria-label={label}
                onChange={() => {
                  setChecked((before) => {
                    const next = new Set(before);
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                    return next;
                  });
                }}
              />
              <span className={checked.has(id) ? "cb y" : "cb"}>
                <Icon name="check" />
              </span>
              <Icon name={iconOf(agentId)} />
              <b className="el">{name}</b>
              <span className="sp" />
              <span className="k3 n t12">{copy.conversations(conversations)}</span>
            </label>
          );
        })}
      </div>
      <ErrorLine message={error} retry={() => setAttempt((n) => n + 1)} />
      <div className="bs">
        <Button size="lg" disabled={running} onClick={onClose}>
          {copy.cancel}
        </Button>
        <Button
          size="lg"
          kind="primary"
          disabled={running || !items || !checked.size}
          onClick={() => void run()}
        >
          {running ? copy.importing : copy.import}
        </Button>
      </div>
    </Sheet>
  );
}
export default ImportDialog;

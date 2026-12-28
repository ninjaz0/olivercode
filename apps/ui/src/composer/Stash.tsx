import { useState } from "react";
import { Button, IconButton } from "../kit/basic.tsx";
import { Sheet } from "../kit/overlay.tsx";
import type { Content, DraftStore } from "./draft.ts";
import { words } from "./text.ts";

export function Stash({ draft, close }: { draft: DraftStore; close: () => void }) {
  const [confirm, setConfirm] = useState<Content>();
  const { stack } = draft.get();
  return (
    <Sheet label={words.stackTitle} onClose={close}>
      <div className="f">
        <h3>{words.stackTitle}</h3>
        <span className="sp" />
        <span className="n k3">{stack.length} / 100</span>
      </div>
      <div className="oc-stashes">
        {stack
          .map((row, index) => ({ row, order: index + 1 }))
          .reverse()
          .map(({ row, order }) => {
            const label = row.text.trim().slice(0, 200) || row.parts[0]?.label || words.restore;
            return (
              <div className="f" key={order}>
                <button
                  type="button"
                  className="mi"
                  onClick={() => {
                    close();
                    draft.restore(row);
                  }}
                >
                  <span className="k3 n">{order}</span>
                  <span className="el">
                    <bdi>{label}</bdi>
                    {!!row.parts.length && (
                      <small className="k3">{words.stackedFiles(row.parts.length)}</small>
                    )}
                  </span>
                </button>
                {confirm === row ? (
                  <Button
                    size="sm"
                    kind="danger"
                    onClick={() => {
                      draft.removeStash(row);
                      setConfirm(undefined);
                      if (stack.length === 1) close();
                    }}
                  >
                    {words.removeConfirm}
                  </Button>
                ) : (
                  <IconButton
                    icon="x"
                    size="sm"
                    label={`${words.removeDraft} ${order}`}
                    onClick={() => setConfirm(row)}
                  />
                )}
              </div>
            );
          })}
      </div>
      <div className="bs">
        <Button onClick={close}>{words.cancel}</Button>
      </div>
    </Sheet>
  );
}

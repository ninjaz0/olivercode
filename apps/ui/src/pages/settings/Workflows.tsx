import type { SnoozePresets } from "@olivercode/contracts";
import { useCallback, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Dialog } from "../../app/Dialog.tsx";
import { useOperation } from "../../app/shared.tsx";
import { apply, flow as f, query, type Result } from "../../app/workflows.ts";
import { Button, IconButton } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { group, item } from "./Controls.tsx";
import { usePreferences, useRead } from "./useAction.ts";

function Settlement() {
  const { engine } = useClient();
  const {
    settings: { autoSettleDays: days },
    save,
    saving,
  } = usePreferences();
  const { result, retry } = useRead(
    useCallback(() => query(engine, { type: "settlement_batches" }), [engine]),
  );
  const { busy, run } = useOperation();
  const toast = useToast();
  const [input, setInput] = useState("");
  const [preview, setPreview] = useState<Result<"settlement_preview">>();
  const locked = busy || saving;
  const value = Number(input);
  const valid = Number.isInteger(value) && value >= 1 && value <= 3650;
  const close = () => {
    setPreview(undefined);
    setInput("");
  };
  const [open, setOpen] = useState(false);
  const exit = () => {
    close();
    setOpen(false);
  };
  const submit = () =>
    void run(async () => {
      if (!preview) {
        if (!valid) return;
        const p = await query(engine, { type: "settlement_preview", days: value });
        if (p.days === value) setPreview(p);
        return;
      }
      if (!(await save({ autoSettleDays: preview.days }))) return;
      try {
        const r = await apply(engine, { type: "confirm_settlement", previewId: preview.previewId });
        toast(f.settled(r.affected?.length ?? 0));
        exit();
      } finally {
        setPreview(undefined);
        void retry();
      }
    });
  return (
    <>
      <div className="sr">
        <span>
          {f.settle}
          <small>{f.settleHint}</small>
        </span>
        <span className="v">
          <Button
            size="sm"
            aria-label={f.settle}
            onClick={() => {
              setInput(String(days || 30));
              setOpen(true);
            }}
          >
            {!days ? f.off : result && result.confirmedDays !== days ? f.pending : f.after(days)}
          </Button>
        </span>
      </div>
      {result === null && (
        <div className="sr">
          {f.failed}
          <Button size="sm" onClick={() => void retry()}>
            {f.retry}
          </Button>
        </div>
      )}
      {!!result?.batches.length && (
        <div className="oc-settled-batches">
          <div className="sr">
            <b>{f.batches}</b>
          </div>
          {result.batches.map((batch) => (
            <div className="sr" key={batch.batchId}>
              <span>
                {f.count(batch.taskIds.length)}
                <small className="n">{new Date(batch.at).toLocaleString("zh-CN")}</small>
              </span>
              <span className="v">
                <Button
                  size="sm"
                  disabled={locked}
                  onClick={() =>
                    void run(async () => {
                      const r = await apply(engine, {
                        type: "undo_settlement",
                        batchId: batch.batchId,
                      });
                      toast(f.restored(r.affected?.length ?? 0));
                      await retry();
                    })
                  }
                >
                  {f.undo}
                </Button>
              </span>
            </div>
          ))}
        </div>
      )}
      {open && (
        <Dialog
          title={preview ? f.preview : f.settle}
          busy={locked}
          onClose={exit}
          disabled={!valid}
          confirm={preview ? f.settleConfirm : f.preview}
          onConfirm={submit}
          body={preview ? f.previewHint(preview.candidates.length, preview.days) : f.settleHint}
        >
          {preview ? (
            <>
              <div className="oc-flow-list">
                {preview.candidates.map((c) => (
                  <div className="oc-flow-line" key={c.taskId}>
                    <span>{c.title}</span>
                    <small className="k2 n">
                      {new Date(c.lastActivityAt).toLocaleString("zh-CN")}
                    </small>
                  </div>
                ))}
              </div>
              <Button size="sm" disabled={locked} onClick={() => setPreview(undefined)}>
                {f.back}
              </Button>
            </>
          ) : (
            <>
              <label className="oc-flow-field">
                {f.dayLabel}
                <input
                  className="fld n"
                  type="number"
                  min={1}
                  max={3650}
                  value={input}
                  disabled={locked}
                  onChange={(e) => setInput(e.target.value)}
                />
              </label>
              {!!days && (
                <Button
                  size="sm"
                  disabled={locked}
                  onClick={() =>
                    void run(async () => {
                      if (await save({ autoSettleDays: 0 })) {
                        exit();
                        await retry();
                      }
                    })
                  }
                >
                  {f.disable}
                </Button>
              )}
            </>
          )}
        </Dialog>
      )}
    </>
  );
}

type Preset = SnoozePresets[number];
function Presets() {
  const {
    settings: { snoozePresets: rows },
    save,
    saving,
  } = usePreferences();
  const [edit, setEdit] = useState<Preset>();
  const [days, setDays] = useState("0");
  function open(row?: Preset) {
    setDays(String(row?.days ?? 0));
    setEdit(row ?? { presetId: crypto.randomUUID(), time: "09:00", days: 0, label: "" });
  }
  const next = edit && { ...edit, label: edit.label.trim(), days: Number(days) };
  const valid =
    next &&
    !!days &&
    !!next.label &&
    !!next.time &&
    Number.isInteger(next.days) &&
    next.days >= 0 &&
    next.days <= 30;
  async function update(rows: SnoozePresets) {
    if (await save({ snoozePresets: rows })) setEdit(undefined);
  }
  return (
    <>
      <div className="sr">
        <span>
          {f.presets}
          <small>{f.presetHint}</small>
        </span>
        <span className="v">
          {rows.length < 20 && (
            <Button size="sm" onClick={() => open()}>
              {f.presetNew}
            </Button>
          )}
        </span>
      </div>
      {rows.map((row) => (
        <div className="sr" key={row.presetId}>
          <span className="el">{row.label}</span>
          <span className="v f">
            <Button size="sm" onClick={() => open(row)}>
              {f.when(row.days)} · {row.time}
            </Button>
            <IconButton
              icon="x"
              label={f.dropPreset(row.label)}
              disabled={saving}
              onClick={() => void update(rows.filter((r) => r !== row))}
            />
          </span>
        </div>
      ))}
      {edit && (
        <Dialog
          title={f.presets}
          busy={saving}
          onClose={() => setEdit(undefined)}
          body={f.presetHint}
          disabled={!valid}
          confirm={f.save}
          onConfirm={() => {
            if (!valid || !next) return;
            const updated = rows.filter((r) => r.presetId !== next.presetId);
            const at = rows.findIndex((r) => r.presetId === next.presetId);
            updated.splice(at < 0 ? updated.length : at, 0, next);
            void update(updated);
          }}
        >
          <label className="oc-flow-field">
            {f.presetName}
            <input
              className="fld"
              maxLength={80}
              value={edit.label}
              placeholder={f.presetExample}
              onChange={(e) => setEdit({ ...edit, label: e.target.value })}
            />
          </label>
          <label className="oc-flow-field">
            {f.days}
            <input
              className="fld n"
              type="number"
              min={0}
              max={30}
              value={days}
              onChange={(e) => setDays(e.target.value)}
            />
          </label>
          <label className="oc-flow-field">
            {f.wakeTime}
            <input
              className="fld n"
              type="time"
              value={edit.time}
              onChange={(e) => setEdit({ ...edit, time: e.target.value })}
            />
          </label>
          {days === "0" && <small className="k2">{f.nextTime}</small>}
        </Dialog>
      )}
    </>
  );
}

export function taskPreferences() {
  return [
    group("", item(f.settle, <Settlement />, f.settleHint, f.undo)),
    group("", item(f.presets, <Presets />, f.presetHint, f.presetNew)),
  ];
}

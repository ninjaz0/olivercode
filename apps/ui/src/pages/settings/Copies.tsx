import type { AppSettings, Task } from "@olivercode/contracts";
import { useCallback, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { command } from "../../app/commands.ts";
import { useStore } from "../../app/store.ts";
import { Button } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { copyError } from "../task/copies.ts";
import { visible } from "../task/schema.ts";
import { choice, group, row, toggle } from "./Controls.tsx";
import { bytes, shorter } from "./catalog.ts";
import { copyList } from "./copyList.ts";
import type { Ask } from "./Preferences.tsx";
import { shared, copySettings as w, words } from "./text.ts";
import { useAction, type usePreferences, useRead } from "./useAction.ts";

type Copies = AppSettings["copies"];
export function useCopyGroups(
  { settings: { copies }, save }: ReturnType<typeof usePreferences>,
  ask: Ask,
  tasks: ReadonlyMap<string, Task>,
  active: boolean,
) {
  const { engine, shell } = useClient();
  const store = useStore();
  const toast = useToast();
  const { busy, run } = useAction(engine, w.failed);
  const [notice, setNotice] = useState("");
  const { result, retry } = useRead(
    useCallback(async () => {
      const r = await engine.request({ type: "copies" });
      if (r.type !== "copies") throw new Error("invalid_response");
      return r.copies;
    }, [engine]),
    active,
  );
  const { eligible, busy: working, unsaved, total, unknown } = copyList(result ?? [], tasks);
  const kept = [unsaved ? w.kept(unsaved) : "", working ? w.busy(working) : ""].join("");
  const patch = (change: Partial<Copies>) => save({ copies: { ...copies, ...change } });
  const choose = async () => {
    try {
      const { path } = await shell.pickFolder({});
      if (path) await patch({ dir: path });
    } catch {
      toast(w.selectFailed);
    }
  };
  function age(removeAfterDays: Copies["removeAfterDays"]) {
    const apply = () => patch({ removeAfterDays });
    if (shorter(copies.removeAfterDays, removeAfterDays))
      ask(
        { title: w.shrink(removeAfterDays), body: w.shrinkBody, confirm: w.confirm, danger: true },
        apply,
      );
    else void apply();
  }
  function clean() {
    if (!eligible.length) return toast(kept || w.none);
    const detail = eligible.map((c) => visible(c.workDir)).join("\n");
    ask(
      {
        title: w.cleanTitle(eligible.length),
        body: w.cleanBody + kept,
        detail,
        confirm: words.clean,
        danger: true,
      },
      () =>
        run(async () => {
          let done = 0;
          let failure = "";
          for (const c of eligible) {
            try {
              const state = store.get();
              if (state.syncError || !copyList([c], state.tasks).eligible.length)
                throw new Error("task_busy");
              await command(engine, { type: "remove_copy", taskId: c.taskId });
              done++;
            } catch (error) {
              failure = copyError(error);
              break;
            }
          }
          const message = w.done(done) + (failure ? w.stop(eligible.length - done) + failure : "");
          setNotice(message);
          toast(message);
          await retry();
        }),
    );
  }
  const dir = visible(copies.dir ?? w.defaultDir);
  const occupancy =
    result === undefined
      ? shared.loading
      : result === null
        ? w.failed
        : unknown
          ? `${bytes(total)} · ${w.unknown}`
          : bytes(total);
  return {
    busy,
    groups: [
      group(
        "",
        choice<Copies["place"]>(
          w.place,
          copies.place,
          [
            ["copy", w.copy],
            ["folder", w.folder],
          ],
          (place) => void patch({ place }),
        ),
        row(
          w.dir,
          <>
            {copies.dir && (
              <Button size="sm" onClick={() => void patch({ dir: undefined })}>
                {w.reset}
              </Button>
            )}
            <Button size="sm" onClick={() => void choose()}>
              {w.select}
            </Button>
          </>,
          dir,
        ),
      ),
      group(
        w.auto,
        choice<Copies["removeAfterDays"]>(
          w.age,
          copies.removeAfterDays,
          [
            [0, w.never],
            [7, words.days(7)],
            [30, words.days(30)],
          ],
          age,
        ),
        toggle(
          w.remove,
          copies.removeWithTask,
          (removeWithTask) => void patch({ removeWithTask }),
          w.safe,
        ),
        row(
          w.used,
          <>
            <span className="n">{occupancy}</span>
            {result === null ? (
              <Button size="sm" onClick={() => void retry()}>
                {shared.retry}
              </Button>
            ) : (
              result && (
                <Button size="sm" onClick={clean}>
                  {w.clean}
                </Button>
              )
            )}
          </>,
          notice + kept,
          w.clean,
        ),
      ),
    ],
  };
}

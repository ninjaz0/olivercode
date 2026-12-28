import type { AppSettings, CopyCleanup, CopyInfo, Task } from "@olivercode/contracts";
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
  const [reports, report] = useState<{ path: string; reason: string }[]>([]);
  const { result, retry } = useRead(
    useCallback(async () => {
      const r = await engine.request({ type: "copies" });
      if (r.type !== "copies") throw new Error("invalid_response");
      return r.copies;
    }, [engine]),
    active,
  );
  const { eligible, total, unknown } = copyList(result ?? [], tasks);

  const patch = async (change: Partial<Copies>) => {
    const saved = await save({ copies: { ...copies, ...change } });
    if (saved) await retry();
    return saved;
  };
  const choose = async () => {
    try {
      const { path } = await shell.pickFolder({});
      if (path) await patch({ dir: path });
    } catch {
      toast(w.selectFailed);
    }
  };
  function rules(policy: CopyCleanup) {
    const age = (key: "removeAfterDays" | "removeSettledAfterDays", label: string) =>
      choice<CopyCleanup["removeAfterDays"]>(
        label,
        policy[key] ?? 0,
        [
          [0, w.never],
          [7, words.days(7)],
          [30, words.days(30)],
        ],
        (days) => {
          const apply = () => patch({ [key]: days });
          if (shorter(policy[key] ?? 0, days))
            ask(
              { title: w.shrink(days), body: w.shrinkBody, confirm: w.confirm, danger: true },
              apply,
            );
          else void apply();
        },
      );
    return [
      age("removeAfterDays", w.age),
      age("removeSettledAfterDays", w.settledAge),
      toggle(w.unchanged, !!policy.keepUnchanged, (keepUnchanged) => void patch({ keepUnchanged })),
      toggle(w.returned, !!policy.keepReturned, (keepReturned) => void patch({ keepReturned })),
      toggle(
        w.remove,
        policy.removeWithTask,
        (removeWithTask) => void patch({ removeWithTask }),
        w.safeRules,
      ),
    ];
  }
  function reason(c: CopyInfo) {
    const status = w.statuses[c.status ?? (c.unsaved ? "unsaved" : "unchanged")];
    return c.keep ? `${status} · ${w.why[c.keep]}` : status;
  }
  function clean() {
    const copies = result ?? [];
    if (!eligible.length) {
      report(copies.map((c) => ({ path: c.workDir, reason: `${w.skip} · ${reason(c)}` })));
      return toast(w.none);
    }
    ask(
      {
        title: w.cleanTitle(eligible.length),
        body: w.cleanBody,
        detail: eligible.map((c) => visible(c.workDir)).join("\n"),
        confirm: words.clean,
        danger: true,
      },
      () =>
        run(async () => {
          const outcomes = [];
          let done = 0;
          for (const c of copies) {
            let message = `${w.skip} · ${reason(c)}`;
            if (eligible.includes(c)) {
              const state = store.get();
              if (state.syncError || !copyList([c], state.tasks).eligible.length)
                message = w.changed;
              else
                try {
                  await command(engine, { type: "remove_copy", taskId: c.taskId, cleanup: true });
                  message = w.gone;
                  done++;
                } catch (error) {
                  message = copyError(error);
                }
            }
            outcomes.push({ path: c.workDir, reason: message });
            report([...outcomes]);
          }
          toast(w.done(done));
          await retry();
        }),
    );
  }
  function cache(c: CopyInfo) {
    const preview = c.cache;
    if (!preview) return;
    ask(
      {
        title: w.cacheTitle,
        body: w.cacheBody,
        detail: [visible(c.workDir), ...preview.files.map((f) => visible(f))].join("\n"),
        confirm: w.cache,
        danger: true,
      },
      () =>
        run(async () => {
          let message = w.cacheDone;
          try {
            if (store.get().syncError) throw new Error("changed");
            await command(engine, {
              type: "clean_copy_cache",
              taskId: c.taskId,
              version: preview.version,
            });
          } catch (error) {
            message = copyError(error);
          }
          report([{ path: c.workDir, reason: message }]);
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
        ...rules(copies),
        toggle(
          w.preparing,
          !!copies.prepareWhileTyping,
          (prepareWhileTyping) => void patch({ prepareWhileTyping }),
          w.preparingHint,
        ),
      ),
      group(
        w.details,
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
                <>
                  <Button size="sm" onClick={() => void retry()}>
                    {w.refreshed}
                  </Button>
                  <Button size="sm" onClick={clean}>
                    {w.clean}
                  </Button>
                </>
              )
            )}
          </>,
          "",
          w.clean,
        ),
        ...(result ?? []).map((c) =>
          row(
            visible(c.workDir),
            <>
              {c.cache && (
                <Button size="sm" onClick={() => cache(c)}>
                  {w.cache} · {bytes(c.cache.bytes)}
                </Button>
              )}
              <span className="n">{c.bytes === undefined ? w.unknown : bytes(c.bytes)}</span>
            </>,
            reason(c),
          ),
        ),
      ),
      ...(reports.length
        ? [group(w.result, ...reports.map((o) => row(visible(o.path), null, o.reason)))]
        : []),
    ],
  };
}

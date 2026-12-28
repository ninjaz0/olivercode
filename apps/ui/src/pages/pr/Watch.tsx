import type { ForgeAction, ForgeLink, Task } from "@olivercode/contracts";
import { useCallback, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useApp } from "../../app/store.ts";
import { useResource } from "../../diff/queries.ts";
import { Button, Empty, Icon } from "../../kit/basic.tsx";
import { Confirm } from "./Confirm.tsx";
import { Merge } from "./Review.tsx";
import {
  Badge,
  Check,
  type Context,
  Dialog,
  openPull,
  Pending,
  part,
  same,
  useAction,
  useLinks,
} from "./shared.tsx";
import { t } from "./text.ts";

export function TaskPicker({ taskId, choose }: { taskId?: string; choose: (id: string) => void }) {
  const tasks = useApp((s) => s.tasks);
  const list = [...tasks.values()].filter(
    (x) => !x.sideOf && !x.folderMissing && x.box !== "archived",
  );
  return (
    <select
      className="fld"
      value={taskId ?? ""}
      aria-label={t.selectTask}
      onChange={(e) => choose(e.target.value)}
    >
      <option value="" disabled>
        {list.length ? t.selectTask : t.noTask}
      </option>
      {list.map((task) => (
        <option key={task.taskId} value={task.taskId}>
          {task.title} · {task.projectDir}
        </option>
      ))}
    </select>
  );
}
export function Watch({ link, close }: { link: ForgeLink; close: () => void }) {
  const { forge } = useClient();
  const [mode, setMode] = useState(link.watch?.mode ?? "notify"),
    [hours, setHours] = useState(24),
    [budget, setBudget] = useState(link.watch?.budget ?? 3);
  const { busy, run, error } = useAction();
  const save = (stop: boolean) =>
    run(async () => {
      await forge.watch({
        ...part(link),
        taskId: link.taskId,
        number: link.number,
        watch: stop ? null : { mode, budget, until: Date.now() + hours * 3600000 },
      });
      close();
    });
  return (
    <Dialog label={t.watch} close={close} error={error} busy={busy}>
      <p>{t.watchHint}</p>
      {(["notify", "read"] as const).map((x) => (
        <label key={x}>
          <input type="radio" name="watch" checked={mode === x} onChange={() => setMode(x)} />{" "}
          {x === "notify" ? t.notify : t.wake}
        </label>
      ))}
      <label>
        {t.until}
        <select className="fld" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
          {[1, 6, 24, 72, 168].map((n) => (
            <option key={n} value={n}>
              {n} {t.hour}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t.budget}
        <select className="fld" value={budget} onChange={(e) => setBudget(Number(e.target.value))}>
          {[1, 2, 3, 5, 10].map((n) => (
            <option key={n} value={n}>
              {n} {t.times}
            </option>
          ))}
        </select>
      </label>
      <div className="bs">
        {link.watch && (
          <Button disabled={busy} onClick={() => save(true)}>
            {t.endWatch}
          </Button>
        )}
        <Button kind="primary" disabled={busy} onClick={() => save(false)}>
          {t.save}
        </Button>
      </div>
    </Dialog>
  );
}
export function Connections({
  ctx,
  close,
  copy,
}: {
  ctx: Context;
  close: () => void;
  copy?: (id: string) => void;
}) {
  const { forge } = useClient();
  const tasks = useApp((s) => s.tasks);
  const { d, scope } = ctx;
  const links = useLinks().filter((x) => same(x, scope) && x.number === d.number);
  const [id, setId] = useState(ctx.taskId);
  const [review, setReview] = useState<boolean>();
  const marked = review ?? !!links.find((x) => x.taskId === id)?.reviewTask;
  const { run, busy, error } = useAction();
  const save = (taskId: string, remove: boolean) =>
    run(async () => {
      await forge.link({ ...scope, taskId, number: d.number, remove, reviewTask: marked });
      if (!remove) close();
    });
  return (
    <Dialog label={copy ? t.copy : t.link} close={close} error={error} busy={busy}>
      {!copy &&
        links.map((l) => (
          <div className="pr-row" key={l.taskId}>
            <span className="sp el">{tasks.get(l.taskId)?.title}</span>
            <Button onClick={() => save(l.taskId, true)} disabled={busy}>
              {t.unlink}
            </Button>
          </div>
        ))}
      <TaskPicker
        taskId={id}
        choose={(id) => {
          setId(id);
          setReview(undefined);
        }}
      />
      {!copy && (
        <label>
          <input type="checkbox" checked={marked} onChange={(e) => setReview(e.target.checked)} />{" "}
          标为专门审查代码的任务
        </label>
      )}
      <Button
        kind="primary"
        disabled={!id || busy}
        onClick={() => {
          if (id) {
            if (copy) copy(id);
            else void save(id, false);
          }
        }}
      >
        {copy ? t.copy : t.link}
      </Button>
    </Dialog>
  );
}
function Linked({ link }: { link: ForgeLink }) {
  const { forge } = useClient();
  const [watch, setWatch] = useState(false),
    [merge, setMerge] = useState(false),
    [action, setAction] = useState<ForgeAction>();
  const q = useResource(
    useCallback(() => forge.detail({ ...part(link), number: link.number }), [forge, link]),
  );
  const d = q.data;
  if (!d) return <Pending {...q} />;
  return (
    <div className="pr-linked">
      <div className="pr-row">
        <b className="el">{d.title}</b>
        <span className="k2">#{d.number}</span>
        <Badge p={d} />
      </div>
      <div className="m t12 k2">
        {d.headBranch} → {d.baseBranch}
      </div>
      <div className="gp">
        {d.runs.length ? (
          d.runs.map((r) => (
            <div key={r.id} className="fr">
              <Check state={r.state} compact />
              {r.name}
              <span className="sp" />
              <span className="t12 k2">
                {t.run}
                {r.attempt}
                {t.attempt}
              </span>
            </div>
          ))
        ) : (
          <div className="fr">
            <Check state={d.checks} />
          </div>
        )}
      </div>
      {d.state === "open" && (
        <button type="button" className="sr gp" onClick={() => setWatch(true)}>
          <span className="sp">
            {t.watch}
            <small>
              {link.watch
                ? `${link.watch.mode === "read" ? t.waking : t.observing} · ${link.watch.budget} ${t.times}`
                : t.watchHint}
            </small>
          </span>
          <Icon name="clock" />
        </button>
      )}
      <div className="pr-row">
        <Button kind="outline" onClick={() => openPull(link)}>
          {t.openFull}
        </Button>
        <span className="sp" />
        {d.state === "open" && d.access.abilities.includes("merge") && (
          <Button kind="primary" onClick={() => setMerge(true)}>
            {t.merge}
            <Icon name="cd" size="xs" />
          </Button>
        )}
      </div>
      {watch && <Watch link={link} close={() => setWatch(false)} />}
      {!action && merge && (
        <Merge d={d} taskId={link.taskId} plan={setAction} close={() => setMerge(false)} />
      )}
      {action && (
        <Confirm
          action={action}
          scope={part(link)}
          close={() => setAction(undefined)}
          done={() => {
            setMerge(false);
            setAction(undefined);
            q.retry();
          }}
        />
      )}
    </div>
  );
}
export function TaskPanel({ task }: { task: Task }) {
  const links = useLinks().filter((l) => l.taskId === task.taskId);
  return (
    <div className="pb">
      {links.length ? (
        links.map((l) => <Linked key={JSON.stringify([l.repo, l.account, l.number])} link={l} />)
      ) : (
        <Empty>
          {t.none}
          <Button onClick={() => go({ page: "pr", taskId: task.taskId })}>{t.open}</Button>
        </Empty>
      )}
    </div>
  );
}

import type { Computer, MovePlan, MoveProgress, Task, Transfer } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../app/client.tsx";
import { Button, Icon, Spinner } from "../kit/basic.tsx";
import { Sheet } from "../kit/overlay.tsx";
import { Select } from "../pages/settings/Controls.tsx";
import { bytes } from "../pages/settings/catalog.ts";
import { showBoard } from "./Board.tsx";
import { useComputers, useOperation } from "./state.tsx";
import { badge, last, states, w } from "./text.ts";

export const moveWords = {
  title: "搬到别的电脑接着做",
  hint: "接着做需要的文件和对话摘要会一起搬走。原机保留只读副本。",
  blocked: "请在对方配对时允许接收任务",
  upgrade: "请更新对方电脑",
  busy: "请先结束当前一轮，处理等你确认的事和排队消息。定时任务、流程和受托任务请留在原机。",
  files: "带哪些文件",
  skip: "不会带走",
  all: "全选",
  none: "只带对话",
  agent: "接手的 AI",
  summary: "交接摘要",
  git: "新建 Git 仓库，只带选中文件的当前内容。提交历史和暂存区留在原机。",
  folder: "对方新建独立文件夹，两边都保留备份。",
  note: "不带依赖、密钥、链接、登录状态和授权。确认后到对方接着说。",
  go: "搬到",
  back: "上一步",
  pause: "暂停",
  backup: "本机备份",
  sending: "正在传文件",
  prepare: "对方正在校验",
  commit: "确认交接",
  moved: "已搬走",
  verify: "核对交接",
  open: "去接着做",
  cancel: "确认对方没接手后取消",
  locked: "正在核对，原机暂时只读",
  failure: "没有交接成功。请检查磁盘空间、文件和连接，再试一次。",
};
const d = moveWords;
function reason(p: Computer) {
  if (p.status !== "online") return last(p);
  if (!p.features.includes("transfer")) return d.upgrade;
  if (
    p.grant?.taskIds ||
    !p.grant?.permissions.includes("transfer") ||
    !p.grant.permissions.includes("compose") ||
    !p.grant.permissions.includes("progress")
  )
    return d.blocked;
}
function jump(r: Transfer) {
  showBoard(JSON.stringify([r.hostId, r.deviceId, r.targetId]));
}
export function Moved({ task }: { task: Task }) {
  const { computers } = useClient();
  const { run, error, busy } = useOperation();
  const r = task.transfer;
  if (!r) return null;
  const resolve = (cancel: boolean) =>
    run(async () => {
      const { transfer } = await computers.reconcile({ taskId: task.taskId, cancel });
      if (transfer?.targetId) {
        await computers.refresh({ hostId: transfer.hostId }).catch(() => {});
        jump(transfer);
      }
    });
  return (
    <div className="gp pc-moved">
      <div className="pc-bar">
        <Icon name="pc" />
        <bdi>
          {r.name} · {r.targetId ? d.moved : d.locked}
        </bdi>
        <span className="sp" />
        {r.targetId ? (
          <Button onClick={() => jump(r)}>{d.open}</Button>
        ) : (
          <>
            <Button disabled={busy} onClick={() => resolve(true)}>
              {d.cancel}
            </Button>
            <Button disabled={busy} onClick={() => resolve(false)}>
              {d.verify}
            </Button>
          </>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
export function Move({
  task,
  close,
  preferred,
}: {
  task: Task;
  close: () => void;
  preferred?: string;
}) {
  const { computers } = useClient(),
    { computers: peers } = useComputers();
  const [hostId, choose] = useState(""),
    [plan, load] = useState<MovePlan>();
  const [selected, set] = useState(new Set<string>()),
    [summary, write] = useState(""),
    [agentId, pick] = useState("");
  const [progress, show] = useState<MoveProgress>();
  const { busy, error, run, report } = useOperation();
  const { taskId } = task;
  useEffect(
    () =>
      computers.subscribe((e) => {
        if (e.type === "moving" && e.taskId === taskId) show(e);
      }),
    [taskId, computers],
  );
  const target = peers.find((p) => p.hostId === hostId);
  const inspect = (p: Computer) =>
    run(async () => {
      choose(p.hostId);
      const view = await computers.movePlan({ taskId, hostId: p.hostId });
      set(new Set(view.files.map((f) => f.path)));
      write(view.summary);
      pick(
        view.agents.find((a) => a.agentId === view.agentId)?.agentId ??
          view.agents[0]?.agentId ??
          "",
      );
      load(view);
    }, d.busy);
  const start = () =>
    run(async () => {
      if (!plan || !target) return;
      const result = await computers.moveStart({
        planId: plan.planId,
        paths: [...selected],
        agentId,
        summary,
      });
      await computers.refresh({ hostId: target.hostId }).catch(() => {});
      close();
      jump(result);
    }, d.failure);
  const back = () => {
    load(undefined);
    report("");
    show(undefined);
  };
  return (
    <Sheet
      label={d.title}
      width={plan ? 530 : 430}
      className="remote-sheet pc-sheet"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <h3>{d.title}</h3>
      {plan && target ? (
        <div className="remote-form">
          <div className="pc-bar">
            <Icon name="pc" />
            <b>{badge(target)}</b>
            <span className="sp" />
            <Select
              label={d.agent}
              value={plan.agents.find((a) => a.agentId === agentId)?.name ?? d.agent}
              options={plan.agents.map((a) => ({ value: a.agentId, label: a.name }))}
              onChange={pick}
            />
          </div>
          {busy && progress ? (
            <>
              <b>{d[progress.stage]}</b>
              <progress className="pc-progress" value={progress.sent} max={progress.total} />
              <small>
                {bytes(progress.sent)} / {bytes(progress.total)}
              </small>
            </>
          ) : (
            <>
              <p>{plan.git ? d.git : d.folder}</p>
              <div className="pc-bar">
                <b>
                  {d.files} · {selected.size} / {plan.files.length}
                </b>
                <small>
                  {bytes(plan.files.reduce((n, f) => n + (selected.has(f.path) ? f.size : 0), 0))}
                </small>
                <span className="sp" />
                <Button
                  size="sm"
                  onClick={() =>
                    set(selected.size ? new Set() : new Set(plan.files.map((f) => f.path)))
                  }
                >
                  {selected.size ? d.none : d.all}
                </Button>
              </div>
              {!!plan.files.length && (
                <div className="gp pc-files">
                  {plan.files.map((f) => (
                    <label key={f.path} className="pc-bar">
                      <input
                        type="checkbox"
                        checked={selected.has(f.path)}
                        onChange={(e) => {
                          const next = new Set(selected);
                          if (e.currentTarget.checked) next.add(f.path);
                          else next.delete(f.path);
                          set(next);
                        }}
                      />
                      <bdi className="el pc-flex">{f.path}</bdi>
                      <small>{bytes(f.size)}</small>
                    </label>
                  ))}
                </div>
              )}
              {!!plan.skipped.length && (
                <details>
                  <summary>
                    {d.skip} · {plan.skipped.length}
                  </summary>
                  <p className="pc-files">{plan.skipped.join("、")}</p>
                </details>
              )}
              <b>{d.summary}</b>
              <textarea
                rows={4}
                aria-label={d.summary}
                value={summary}
                onChange={(e) => write(e.target.value)}
              />
              <p>{d.note}</p>
            </>
          )}
        </div>
      ) : (
        <>
          <div className="gp">
            {peers
              .filter((p) => !preferred || p.hostId === preferred)
              .map((p) => (
                <button
                  key={p.hostId}
                  type="button"
                  className="pk pc-target"
                  disabled={busy || !!reason(p)}
                  onClick={() => inspect(p)}
                >
                  <span className="remote-icon">
                    <Icon name={p.icon === "server" ? "cube" : "pc"} />
                  </span>
                  <bdi>{badge(p)}</bdi>
                  <span className="sp" />
                  <small>{reason(p) ?? last(p)}</small>
                  {busy && p.hostId === hostId ? <Spinner /> : <span>›</span>}
                </button>
              ))}
          </div>
          <p>{d.hint}</p>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="bs">
        {busy ? (
          <Button
            disabled={progress?.stage === "commit"}
            onClick={() => void computers.pause({ taskId })}
          >
            {d.pause}
          </Button>
        ) : (
          <>
            {plan && <Button onClick={back}>{d.back}</Button>}
            <Button onClick={close}>{w.cancel}</Button>
            {plan && target && (
              <Button kind="primary" disabled={!!reason(target) || !agentId} onClick={start}>
                {d.go} {target.name}
              </Button>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
export function MoveProposal({ task }: { task: Task }) {
  const { computers } = useComputers();
  const [open, set] = useState(false);
  const { moveProposal: p } = task;
  if (!p || task.transfer || task.turnId !== p.turnId || task.state !== "completed") return null;
  const peer = computers.find((c) => c.hostId === p.hostId && c.grant?.deviceId === p.deviceId);
  return (
    <div className="pc-bar pc-moved">
      <Icon name="pc" />
      <bdi>建议搬到 {p.name} 接着做</bdi>
      <span className="sp" />
      <Button disabled={!peer || !!reason(peer)} onClick={() => set(true)}>
        核对交接
      </Button>
      {open && peer && <Move task={task} preferred={p.hostId} close={() => set(false)} />}
    </div>
  );
}
export function PeerJobs({ task }: { task: Task }) {
  const { computers } = useComputers();
  if (!task.peerJobs?.length) return null;
  return (
    <div className="pc-jobs">
      {task.peerJobs.map((job) => {
        const p = computers.find(
          (c) => c.hostId === job.hostId && c.grant?.deviceId === job.deviceId,
        );
        const remote = p?.tasks.find((t) => t.taskId === job.taskId);
        if (!p || !remote) return null;
        const same = job.turnId === remote.turnId;
        const state =
          p.status !== "online"
            ? last(p)
            : !same
              ? "已进入下一轮"
              : remote.planReady
                ? w.waiting
                : (remote.progress?.label ?? states[remote.state] ?? w.details);
        return (
          <button
            key={job.commandId}
            className="pk pc-bar"
            type="button"
            onClick={() => showBoard(JSON.stringify([job.hostId, job.deviceId, job.taskId]))}
          >
            <Icon name="pc" />
            <bdi>{badge(p)}</bdi>
            <bdi className="pc-flex el">{remote.title}</bdi>
            <small className={same && remote.state.startsWith("awaiting_") ? "pc-wait" : ""}>
              {state}
            </small>
          </button>
        );
      })}
    </div>
  );
}

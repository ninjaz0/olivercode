import type { HealthCheck, HealthItem } from "@olivercode/contracts";
import { useCallback, useState, useSyncExternalStore } from "react";
import { agentName } from "../../../app/agents.ts";
import { useClient } from "../../../app/client.tsx";
import { useApp } from "../../../app/store.ts";
import { draftFor } from "../../../composer/draft.ts";
import { Button, Empty, IconButton, Spinner } from "../../../kit/basic.tsx";
import { Sheet, useToast } from "../../../kit/overlay.tsx";
import { bytes } from "../catalog.ts";
import { useAction, usePreferences, useRead } from "../useAction.ts";
import "./health.css";

function QueueButton() {
  const {
    settings: { health },
    save,
    saving,
  } = usePreferences();
  const toast = useToast();
  if (health.parallel === 1) return <span className="t12 k2">已设为一次跑一个</span>;
  return (
    <Button
      size="sm"
      disabled={saving}
      onClick={async () => {
        if (await save({ health: { ...health, parallel: 1 } }))
          toast("已设为一次跑一个。正在进行的任务会做完。");
      }}
    >
      排队一个一个跑
    </Button>
  );
}

export function LaunchBudget() {
  const client = useClient();
  const draft = draftFor(client);
  const count = useSyncExternalStore(draft.subscribe, () => draft.get().multi?.length ?? 1);
  const active = useApp((s) => {
    let n = 0;
    for (const t of s.tasks.values())
      if (["running", "queued", "awaiting_approval", "awaiting_answer"].includes(t.state)) n++;
    return n;
  });
  if (!count || (count === 1 && !active)) return null;
  return <Budget key={`${count}/${active}`} count={count} />;
}

function Budget({ count }: { count: number }) {
  const client = useClient();
  const {
    settings: { health },
  } = usePreferences();
  const { result: plan } = useRead(useCallback(() => client.health.capacity({}), [client]));
  if (!plan) return null;
  const parallel = health.parallel || plan.recommended;
  const estimate = plan.perTask * Math.min(count, parallel);
  const tight = plan.available < estimate + Math.min(plan.memory * 0.1, 1024 ** 3);
  if (count === 1 && !tight) return null;
  return (
    <div className="health-budget" role="status">
      <div>
        <strong>
          {tight ? "内存可能不够" : "预计内存占用"} · 约 {bytes(estimate)}
        </strong>
        <div className="k2 t12">
          这次选了 {count} 个，每个按 {bytes(plan.perTask)} 估算。现在可用 {bytes(plan.available)}
          ，同时最多跑 {parallel} 个。
        </div>
      </div>
      <QueueButton />
    </div>
  );
}

const nameOf = (item: HealthCheck) => {
  switch (item.kind) {
    case "quota":
      return `${agentName(item.agentId ?? "")} · 检查额度`;
    case "inspect":
      return `${agentName(item.agentId ?? "")} · 检查 AI 状态`;
    case "action":
      return item.title ?? "终端操作";
    case "clean":
      return "整理记录";
    case "repair":
      return "修复记录";
    case "reclaim":
      return "归还磁盘空间";
  }
};
const identity = (item: HealthItem) =>
  "checkId" in item ? `c/${item.checkId}` : `t/${item.turnId}`;
function Activity({ onClose }: { onClose: () => void }) {
  const { health } = useClient();
  const tasks = useApp((s) => s.tasks);
  const { busy, run } = useAction(health, "有些任务已经变化或未能停止，请核对当前列表。");
  const { result, retry } = useRead(
    useCallback(async () => {
      const items = await health.tasks({});
      const info = await health.capacity({});
      return { items, info };
    }, [health]),
  );
  const [picked, choose] = useState<string[]>();
  const [confirm, setConfirm] = useState(false);
  const toast = useToast();
  if (result === null)
    return (
      <Empty>
        没能查到占用。<Button onClick={retry}>重试</Button>
      </Empty>
    );
  if (!result) return <Spinner />;
  const { items, info } = result;
  const low = info.available < Math.min(1024 ** 3, info.memory * 0.1);
  const selected =
    picked ??
    (low
      ? items
          .filter((i) => i.memory)
          .slice(0, 2)
          .map(identity)
      : []);
  const chosen = items.filter((i) => selected.includes(identity(i)));
  const known = chosen.every((i) => i.memory !== undefined);
  const refresh = () => {
    choose(undefined);
    setConfirm(false);
    void retry();
  };
  const stop = async () => {
    if (!confirm) return setConfirm(true);
    const ok = await run(async () => {
      let failed = false;
      for (const item of chosen) {
        try {
          if ("checkId" in item) await health.stopCheck({ checkId: item.checkId });
          else await health.stop({ taskId: item.taskId, turnId: item.turnId });
        } catch {
          failed = true;
        }
      }
      if (failed) throw new Error("task_changed");
    });
    if (ok) toast(`已停止 ${chosen.length} 项`);
    refresh();
  };
  return (
    <>
      <div className="health-budget">
        <div>
          <strong>
            {low ? "内存快用完了" : "可用内存"} · {bytes(info.available)} / {bytes(info.memory)}
          </strong>
          <div className="k2 t12">
            排队只影响后续 AI 任务，正在进行的会做完。可在「电脑和数据」里改回自动。
          </div>
        </div>
        <QueueButton />
      </div>
      <p>只列出 OliverCode 启动的任务和检查。内存包含子进程，共享的部分可能重复计算。</p>
      {!items.length && <Empty>现在没有可停止的任务或检查</Empty>}
      {items.map((item) => {
        const key = identity(item);
        const task = item.taskId ? tasks.get(item.taskId) : undefined;
        const check = "checkId" in item;
        const title = check ? nameOf(item) : task?.title || "未命名任务";
        const category = check
          ? item.kind === "action"
            ? "项目操作"
            : "后台检查"
          : task?.delegate
            ? "帮手"
            : task?.sideOf
              ? "旁边问"
              : "AI 任务";
        return (
          <label className="health-item" key={key}>
            <input
              type="checkbox"
              disabled={busy}
              checked={selected.includes(key)}
              onChange={(e) => {
                choose(e.target.checked ? [...selected, key] : selected.filter((v) => v !== key));
                setConfirm(false);
              }}
            />
            <span className="el">
              <b className="el" title={title}>
                {title}
              </b>
              <small className="el k2">
                {category}
                {check && task?.title ? ` · ${task.title}` : ""}
                {item.children ? ` · 含 ${item.children} 个子进程` : ""}
                {item.cpu === undefined ? "" : ` · 处理器 ${item.cpu}%`}
              </small>
            </span>
            <span className="n">{item.memory === undefined ? "未取得" : bytes(item.memory)}</span>
          </label>
        );
      })}
      {chosen.length > 0 && (
        <p role="status">
          已选 {chosen.length} 项
          {known && `，合计约 ${bytes(chosen.reduce((n, i) => n + (i.memory ?? 0), 0))}`}。
          {confirm
            ? "会中断选中的工作，所选任务的帮手也会一起停下。已改过的文件会保留。"
            : low && !picked
              ? "先勾选了占用最多的项目，你可以改选。"
              : ""}
        </p>
      )}
      <div className="bs">
        <Button disabled={busy} onClick={refresh}>
          刷新
        </Button>
        {confirm ? (
          <Button disabled={busy} onClick={() => setConfirm(false)}>
            取消
          </Button>
        ) : (
          <Button onClick={onClose}>关掉</Button>
        )}
        {!!items.length && (
          <Button kind="danger" disabled={!chosen.length || busy} onClick={() => void stop()}>
            {confirm
              ? `确认停止 ${chosen.length} 项`
              : chosen.length === 1
                ? "停止选中项"
                : "先停这几个"}
          </Button>
        )}
      </div>
    </>
  );
}
export default function ActivitySheet({ onClose }: { onClose: () => void }) {
  return (
    <Sheet label="任务和检查占用" width={540} onClose={onClose} className="health-sheet">
      <div className="f">
        <h3>任务和检查占用</h3>
        <span className="sp" />
        <IconButton label="关掉" icon="x" onClick={onClose} />
      </div>
      <Activity onClose={onClose} />
    </Sheet>
  );
}

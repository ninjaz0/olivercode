import { cacheWindow, type Entry, type QueuedMessage, type Task } from "@olivercode/contracts";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { agentName } from "../../app/agents.ts";
import { useClient } from "../../app/client.tsx";
import { go, useRoute } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { canCompact, taskFailure } from "../../app/status.ts";
import { useApp, useStore } from "../../app/store.ts";
import { branch } from "../../app/taskActions.ts";
import { useAction } from "../../composer/actions.ts";
import { AgentMenu, usable } from "../../composer/Choices.tsx";
import { TrustFolder, trust } from "../../composer/Composer.tsx";
import { deliveryLabel } from "../../composer/delivery.ts";
import { draftFor } from "../../composer/draft.ts";
import { type Action, baseName, issue } from "../../composer/model.ts";
import { words } from "../../composer/text.ts";
import { Button, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import type { IconName } from "../../kit/icons.ts";
import { type Anchor, anchorOf, Popover, useToast } from "../../kit/overlay.tsx";
import { PreparationButton } from "../git/Projects.tsx";
import { gitText } from "../git/text.ts";
import { LoginDialog } from "../settings/ai/LoginDialog.tsx";
import { loginMethod, openAgent, useLogins } from "../settings/ai/login.ts";
import { copy as aiText } from "../settings/ai/text.ts";
import { CopyControl } from "./CopyActions.tsx";
import { originalMissing } from "./copies.ts";
import { HelpersRequests } from "./Helpers/index.tsx";
import { Recovery } from "./integrations.tsx";
import { PlanActions } from "./PlanActions.tsx";
import { ApprovalCard, QuestionCard } from "./Requests.tsx";
import { Secret } from "./Secret.tsx";
import { t } from "./text.ts";
import { proposal } from "./timeline.ts";

function Banner({
  title,
  info,
  icon,
  tone,
  pending,
  children,
}: {
  title: string;
  info?: string;
  icon: IconName;
  tone?: "w" | "e";
  pending: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cx("ln", "oc-banner", tone)} aria-busy={pending}>
      {pending ? <Spinner /> : <Icon name={icon} />}
      <span className="sp">
        <b>{title}</b> <span className="k2">{info}</span>
      </span>
      <div className="oc-banner-actions">{children}</div>
    </div>
  );
}
function QueueItem({ message: m }: { message: QueuedMessage }) {
  const client = useClient();
  const { pending, run } = useAction();
  const { taskId, queueId } = m;
  const send = (type: "send_queued" | "remove_queued") =>
    void run(() => issue(client.engine, { type, taskId, queueId }));
  return (
    <Banner
      icon="msg"
      title={m.uncertain ? words.uncertain : m.paused ? words.paused : deliveryLabel(m.when)}
      info={m.text}
      pending={pending}
    >
      <Button size="sm" disabled={pending} onClick={() => send("send_queued")}>
        {m.paused ? words.send : words.now}
      </Button>
      <IconButton
        size="sm"
        icon="pen"
        label={words.change}
        disabled={pending}
        onClick={() => draftFor(client, taskId).edit(m)}
      />
      <IconButton
        size="sm"
        icon="x"
        label={words.delete}
        disabled={pending}
        onClick={() => send("remove_queued")}
      />
    </Banner>
  );
}
function LoginBanner({
  task,
  pending,
  resume,
}: {
  task: Task;
  pending: boolean;
  resume: ReactNode;
}) {
  const { agentId } = task;
  const agent = useApp((s) => s.agents.get(agentId)?.status);
  const { engine, setup, terminal } = useClient();
  const { logins, states } = useLogins(engine);
  const { run, pending: checking } = useAction();
  const [preferredMethod, setPreferredMethod] = useState<string>();
  const [terminalLogin, setTerminalLogin] = useState<boolean | "error">();
  useEffect(() => {
    let active = true;
    void setup.status({}).then(
      ({ agents }) => {
        if (active) {
          const a = agents.find((a) => a.agentId === agentId);
          setPreferredMethod(a?.loginMethod);
          setTerminalLogin(a?.terminalLogin ?? false);
        }
      },
      () => {
        if (active) setTerminalLogin("error");
      },
    );
    const off = setup.subscribe((event) => {
      if (event.type === "agent" && event.agent.agentId === agentId) {
        active = false;
        setPreferredMethod(event.agent.loginMethod);
        setTerminalLogin(event.agent.terminalLogin);
      }
    });
    return () => {
      active = false;
      off();
    };
  }, [setup, agentId]);
  const name = agentName(agentId);
  const attempt = states.get(agentId);
  if (attempt?.state === "terminal")
    return (
      <>
        <Banner icon="info" title={`${name} ${t.loggingIn}`} pending>
          <Button onClick={() => void attempt.close()}>{t.cancel}</Button>
        </Banner>
        <LoginDialog name={name} attempt={attempt} />
      </>
    );
  if (attempt?.state === "pending")
    return (
      <Banner
        icon="info"
        title={`${name} ${t.loggingIn}`}
        info={attempt.cancelFailed ? aiText.failedCancelLogin : undefined}
        pending
      >
        <Button disabled={attempt.cancelling} onClick={() => void logins.cancel(agentId)}>
          {t.cancel}
        </Button>
      </Banner>
    );
  if (
    agent?.login === "authenticated" ||
    (attempt?.state === "done" && agent?.login === "unknown" && !agent.capabilities.authStatus)
  )
    return (
      <Banner icon="check" title={`${name} ${t.signedIn}`} pending={pending}>
        {resume}
      </Banner>
    );
  const failure = attempt?.state === "failed" ? attempt.failure : undefined;
  const missing = failure?.next === "settings" || agent?.installed === false;
  const method = loginMethod(terminalLogin === true, agent, preferredMethod);
  const timedOut = !attempt && (task.reason === "login_timeout" || task.reason === "timeout");
  if (!missing && !method && terminalLogin !== undefined) {
    const recheck = async () => {
      const { agents } = await setup.status({});
      setTerminalLogin(agents.find((a) => a.agentId === agentId)?.terminalLogin ?? false);
      await issue(engine, { type: "inspect", agentId });
    };
    return (
      <Banner
        icon="info"
        title={terminalLogin === "error" ? aiText.failedLoad : aiText.loginElsewhere}
        tone="w"
        pending={checking}
      >
        <Button disabled={checking} onClick={() => void run(recheck)}>
          {aiText.check}
        </Button>
      </Banner>
    );
  }
  const title = missing
    ? words.notInstalled
    : (failure?.message ?? (timedOut ? words.loginTimeout : t.signin));
  return (
    <Banner icon="info" title={`${name} ${title}`} tone="w" pending={pending}>
      <Button
        kind="primary"
        disabled={pending || (!missing && terminalLogin === undefined)}
        onClick={() => {
          if (missing) openAgent(agentId);
          else if (method) logins.signIn(agentId, method, terminal);
        }}
      >
        {missing
          ? aiText.openSettings
          : (failure?.label ?? (timedOut ? aiText.retryLogin : t.login))}
      </Button>
    </Banner>
  );
}

function Status({ task }: { task: Task }) {
  const client = useClient(),
    toast = useToast();
  const { engine } = client,
    { taskId, projectDir } = task;
  const route = useRoute();
  const store = useStore();
  const project = useApp((s) => s.projects.get(projectDir));
  const ready = useApp((s) => proposal(task, s.details.get(taskId)?.entries));
  const planning = useApp((s) => s.agents.get(task.agentId)?.status.capabilities.plan);
  const canResume = useApp((s) => s.agents.get(task.agentId)?.status.capabilities.resume);
  const other = useApp((s) =>
    Array.from(s.agents.values()).some(
      (a) => a.status.agentId !== task.agentId && usable(a.status),
    ),
  );
  const ahead = useApp((s) => (task.waitingFor ? s.tasks.get(task.waitingFor)?.title : undefined));
  const { settings } = useSettings();
  const { run, pending } = useAction();
  const [anchor, setAnchor] = useState<Anchor>();
  const [newFolder, setNewFolder] = useState<string>();
  const swap = useRef<HTMLButtonElement>(null);
  const name = agentName(task.agentId);
  useEffect(() => {
    if (route.page === "task" && route.open === "swap" && swap.current)
      setAnchor(anchorOf(swap.current));
  }, [route]);
  const send = (action: Action) => void run(() => issue(engine, action));
  const resume = (
    <Button kind="primary" disabled={pending} onClick={() => send({ type: "continue", taskId })}>
      {t.resume}
    </Button>
  );
  const switchAgent = (
    <>
      <button
        type="button"
        ref={swap}
        className="btn"
        aria-expanded={!!anchor}
        disabled={pending}
        onClick={(e) =>
          other ? setAnchor(anchorOf(e.currentTarget)) : go({ page: "settings", section: "ai" })
        }
      >
        {t.swap}
      </button>
      {anchor && (
        <Popover anchor={anchor} width={244} onClose={() => setAnchor(undefined)} label={t.swap}>
          <AgentMenu
            swap
            agentId={task.agentId}
            mode={settings.quotaDisplay}
            onChoose={(agentId) => {
              setAnchor(undefined);
              void run(async () => {
                await issue(engine, { type: "switch_agent", taskId, agentId });
                await issue(engine, { type: "continue", taskId });
              });
            }}
          />
        </Popover>
      )}
    </>
  );
  function rephrase() {
    const entries = store.get().details.get(taskId)?.entries;
    const original = entries?.findLast(
      (entry) => entry.kind === "message" && (entry.role === "user" || entry.role === "steering"),
    );
    const draft = draftFor(client, taskId);
    if (original?.kind === "message") draft.replace(original.text, original.attachments);
    else draft.requestFocus();
  }
  async function relocate(dir: string, grant = false) {
    if (grant) await trust(client, dir);
    await issue(engine, { type: "relocate", taskId, projectDir: dir, scope: "task" });
    setNewFolder(undefined);
  }
  async function pickLocation() {
    const { path } = await client.shell.pickFolder({});
    if (!path) return;
    const p = await engine.request({ type: "project", projectDir: path });
    if (p.type === "project" && p.trusted) await relocate(path);
    else setNewFolder(path);
  }
  if (project?.recoveryPending) {
    if (Recovery)
      return route.page === "task" &&
        route.panel === "changes" &&
        settings.sidebar.rightOpen ? null : (
        <Recovery projectDir={projectDir} />
      );
    const recover = (direction: "finish" | "rollback") =>
      void run(async () => {
        await issue(engine, { type: "recover", projectDir, direction });
        toast(t.recovered);
      }, words.recovery);
    return (
      <Banner icon="undo" tone="w" title={t.recovery} info={baseName(projectDir)} pending={pending}>
        <Button disabled={pending} onClick={() => recover("rollback")}>
          {t.rollback}
        </Button>
        <Button kind="primary" disabled={pending} onClick={() => recover("finish")}>
          {t.finish}
        </Button>
      </Banner>
    );
  }
  if (task.box === "archived")
    return (
      <Banner icon="box" title={t.archived} pending={pending}>
        <Button disabled={pending} onClick={() => send({ type: "set_box", taskId, box: "active" })}>
          {t.activate}
        </Button>
      </Banner>
    );
  const lost = originalMissing(task, project?.missing);
  if (lost || (project && !project.trusted)) {
    return (
      <>
        <Banner
          icon="folder"
          tone="e"
          title={lost ? t.lost : t.untrusted}
          info={projectDir}
          pending={pending}
        >
          {lost ? (
            <>
              <Button
                disabled={pending}
                onClick={() => void run(() => relocate(projectDir), words.missing)}
              >
                {t.again}
              </Button>
              <Button disabled={pending} onClick={() => void run(pickLocation)}>
                {t.relocate}
              </Button>
              <Button
                disabled={pending}
                onClick={() =>
                  void run(async () => {
                    const scratch = await client.files.makeScratch({ name: task.title });
                    await relocate(scratch.projectDir, true);
                    await issue(engine, { type: "continue", taskId });
                  })
                }
              >
                {t.scratch}
              </Button>
            </>
          ) : (
            <Button kind="primary" disabled={pending} onClick={() => setNewFolder(projectDir)}>
              {t.trust}
            </Button>
          )}
        </Banner>
        {newFolder && (
          <TrustFolder
            dir={newFolder}
            close={() => {
              if (!pending) setNewFolder(undefined);
            }}
            pending={pending}
            confirm={() =>
              void run(() => (lost ? relocate(newFolder, true) : trust(client, newFolder)))
            }
          />
        )}
      </>
    );
  }
  if (task.workspace.kind === "copy") {
    if (task.workspace.state === "preparing")
      return (
        <Banner icon="fork" title={t.copying} info={baseName(projectDir)} pending>
          <Button disabled={pending} onClick={() => send({ type: "stop", taskId })}>
            {t.cancel}
          </Button>
        </Banner>
      );
    if (task.workspace.state !== "ready")
      return (
        <Banner icon="fork" tone="w" title={t.copyGone} pending={pending}>
          <CopyControl task={task} where="removed" />
          <Button disabled={pending} onClick={() => void run(() => branch(engine, task))}>
            {t.copyAnother}
          </Button>
        </Banner>
      );
  }
  if (ready && planning)
    return (
      <Banner icon="list" title={t.planReady} tone="w" pending={false}>
        <PlanActions task={task} where="task" />
      </Banner>
    );
  switch (task.state) {
    case "queued":
      return (
        <Banner icon="clock" title={t.queue} info={t.waitFor(ahead ?? t.prior)} pending={pending}>
          <Button disabled={pending} onClick={() => send({ type: "stop", taskId })}>
            {t.cancelQueue}
          </Button>
        </Banner>
      );
    case "quota_exhausted": {
      const at = task.resetsAt ? new Date(task.resetsAt) : undefined;
      const time = at?.toLocaleString("zh-CN", {
        hour12: settings.clock === "12",
        hour: "2-digit",
        minute: "2-digit",
        ...(at.toDateString() !== new Date().toDateString() && {
          month: "numeric",
          day: "numeric",
        }),
      });
      return (
        <Banner
          icon="clock"
          title={`${name} ${t.quota}`}
          info={time ? t.reset(time) : t.autoUnknown}
          pending={pending}
        >
          {time && (
            <Button
              disabled={pending}
              aria-pressed={task.autoResume}
              onClick={() => send({ type: "set_auto_resume", taskId, enabled: !task.autoResume })}
            >
              {task.autoResume && <Icon name="check" size="s" />}
              {t.auto}
            </Button>
          )}
          {other && switchAgent}
          {at && at.getTime() > Date.now() ? (
            <Button kind="primary" disabled>
              {t.resume}
            </Button>
          ) : (
            resume
          )}
        </Banner>
      );
    }
    case "failed": {
      if (task.reason === "prepare_failed")
        return (
          <Banner icon="term" title={gitText.setupFailure} tone="e" pending={pending}>
            <PreparationButton workDir={task.workDir} direct />
            {resume}
          </Banner>
        );
      if (task.reason === "account_changed" || task.reason === "session_lost") {
        const choose = (action: "reuse" | "handoff") =>
          send({ type: "continue", taskId, sessionDecision: { turnId: task.turnId, action } });
        const changed = task.reason === "account_changed";
        return (
          <Banner
            icon="info"
            title={changed ? t.accountChanged : t.sessionLost}
            info={t.sessionWarning}
            pending={pending}
          >
            <Button disabled={pending} onClick={() => choose("handoff")}>
              {t.sessionHandoff}
            </Button>
            {changed && (
              <Button kind="primary" disabled={pending} onClick={() => choose("reuse")}>
                {t.sessionReuse}
              </Button>
            )}
          </Banner>
        );
      }
      const failure = taskFailure(task.reason);
      if (failure?.action === "login")
        return <LoginBanner key={task.agentId} task={task} pending={pending} resume={resume} />;
      if (failure) {
        const { action } = failure;
        const compact = canCompact(task, canResume);
        return (
          <Banner icon="info" title={failure.text} tone="e" pending={pending}>
            {(action === "switch" || action === "continueOrSwitch") && switchAgent}
            {(action === "continue" || action === "continueOrSwitch") && resume}
            {action === "context" && (
              <>
                {compact && (
                  <Button disabled={pending} onClick={() => send({ type: "compact", taskId })}>
                    {t.compact}
                  </Button>
                )}
                <Button
                  kind="primary"
                  disabled={pending}
                  title={t.rebuildHint}
                  onClick={() => send({ type: "continue", taskId })}
                >
                  {t.rebuild}
                </Button>
              </>
            )}
            {action === "rephrase" && (
              <Button kind="primary" disabled={pending} onClick={rephrase}>
                {t.rephrase}
              </Button>
            )}
            {action === "retry" && (
              <Button
                kind="primary"
                disabled={pending}
                onClick={() => send({ type: "continue", taskId })}
              >
                {aiText.tryAgain}
              </Button>
            )}
            {(action === "update" || action === "settings") && (
              <Button kind="primary" disabled={pending} onClick={() => openAgent(task.agentId)}>
                {action === "update" ? t.updateAgent : aiText.openSettings}
              </Button>
            )}
          </Banner>
        );
      }
      return (
        <Banner icon="info" title={`${name} ${t.crash}`} info={t.kept} tone="e" pending={pending}>
          <Button
            disabled={pending}
            onClick={() =>
              void run(async () => {
                const r = await client.shell.exportLogs({});
                if (r.path) toast(t.exported);
              })
            }
          >
            {t.logs}
          </Button>
          {resume}
        </Banner>
      );
    }
    case "interrupted":
      return (
        <Banner icon="clock" title={t.paused} pending={pending}>
          {resume}
        </Banner>
      );
    case "login_required":
      return <LoginBanner key={task.agentId} task={task} pending={pending} resume={resume} />;
    default:
      return null;
  }
}
function GoalBar({ task }: { task: Task }) {
  const client = useClient();
  const { run, pending } = useAction();
  const { taskId, goal } = task;
  const round = useApp((s) => s.details.get(taskId)?.turns.at(-1)?.goalRound);
  if (!goal) return null;
  const active = goal.state === "active";
  const status =
    goal.state === "limit"
      ? t.goalLimit(goal.maxRounds)
      : goal.state === "stuck"
        ? t.goalStuck
        : goal.state === "met"
          ? t.goalMet
          : goal.state === "paused"
            ? t.goalPaused
            : "";
  const count = task.state === "running" && round ? round : Math.max(1, goal.round);
  return (
    <div className="ln oc-banner oc-goal" aria-busy={pending}>
      {pending ? (
        <Spinner />
      ) : (
        <span className="bl">
          <Icon name="goal" />
        </span>
      )}
      <span className="sp">
        <b>{t.goal}</b> <bdi className="k2">{goal.text}</bdi>
        {"　"}
        <span className="n k3">{t.round(count)}</span>{" "}
        {status && <b className={goal.state === "met" ? "gr" : "am"}>{status}</b>}
      </span>
      <div className="oc-banner-actions">
        {goal.state !== "met" && !task.planReady && (
          <Button
            size="sm"
            disabled={pending}
            onClick={() =>
              void run(() => issue(client.engine, { type: "pause_goal", taskId, paused: active }))
            }
          >
            {active ? t.goalPause : t.goalResume}
          </Button>
        )}
        <IconButton
          icon="x"
          size="sm"
          label={t.goalRemove}
          disabled={pending}
          onClick={() =>
            void run(() => issue(client.engine, { type: "set_goal", taskId, goal: null }))
          }
        />
      </div>
    </div>
  );
}
function CacheNotice({ task }: { task: Task }) {
  const { settings } = useSettings();
  const caps = useApp((s) => s.agents.get(task.agentId)?.status.capabilities);
  const turn = useApp((s) =>
    s.details.get(task.taskId)?.turns.findLast((t) => t.turnId === task.turnId),
  );
  const { engine } = useClient();
  const { pending, run } = useAction();
  const [hidden, hide] = useState(false);
  const [now, update] = useState(Date.now);
  const window = turn && cacheWindow(turn, caps?.claudeCache, settings.cachePolicy);
  const wake =
    window &&
    (now < window.alertAt ? window.alertAt : now < window.expiresAt ? window.expiresAt : undefined);
  useEffect(() => {
    if (!wake) return;
    const timer = setTimeout(() => update(Date.now()), Math.max(0, wake - Date.now()));
    return () => clearTimeout(timer);
  }, [wake]);
  if (
    hidden ||
    !turn ||
    settings.cachePolicy === "off" ||
    !canCompact(task, caps?.resume) ||
    turn.undone ||
    turn.undonePaths.length ||
    turn.sessionId !== task.sessionId
  )
    return null;
  const title = turn.cache?.missed
    ? "本轮没有命中上一轮用过的缓存"
    : window && now >= window.alertAt
      ? window.uncertain
        ? "Claude 缓存可能即将或已经过期"
        : now < window.expiresAt
          ? "对话缓存可能很快过期"
          : "对话缓存可能已过期"
      : undefined;
  if (!title) return null;
  return (
    <Banner icon="clock" title={title} info="精简会用额度" pending={pending}>
      <Button
        size="sm"
        disabled={pending}
        onClick={() => void run(() => issue(engine, { type: "compact", taskId: task.taskId }))}
      >
        {t.compact}
      </Button>
      <IconButton size="sm" label={t.close} icon="x" onClick={() => hide(true)} />
    </Banner>
  );
}
type RequestEntry = Extract<Entry, { kind: "approval" | "question" }>;
export function Needs({ task }: { task: Task }) {
  const entry = useApp((s) =>
    task.state === "awaiting_approval" || task.state === "awaiting_answer"
      ? s.details
          .get(task.taskId)
          ?.entries.find(
            (e): e is RequestEntry =>
              (e.kind === "approval" && e.approval.status === "pending") ||
              (e.kind === "question" && e.question.status === "pending"),
          )
      : undefined,
  );
  const queue = useApp((s) => s.details.get(task.taskId)?.queue);
  return (
    <div className="oc-needs">
      <Status task={task} />
      {task.state === "completed" &&
        !task.planReady &&
        !task.sideOf &&
        !task.delegate &&
        !task.goal &&
        !queue?.length && <CacheNotice key={task.turnId} task={task} />}
      {task.secret && <Secret key={task.secret.requestId} task={task} request={task.secret} />}
      <HelpersRequests task={task} />
      {task.goal && <GoalBar task={task} />}
      {entry?.kind === "approval" && (
        <ApprovalCard key={entry.entryId} task={task} approval={entry.approval} />
      )}
      {entry?.kind === "question" && (
        <QuestionCard
          key={entry.entryId}
          entryId={entry.entryId}
          task={task}
          question={entry.question}
        />
      )}
      {queue?.map((m) => (
        <QueueItem key={m.queueId} message={m} />
      ))}
    </div>
  );
}

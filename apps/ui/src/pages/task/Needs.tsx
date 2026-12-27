import "./requests.css";
import type { Entry, QueuedMessage, Task } from "@olivercode/contracts";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { agentName } from "../../app/agents.ts";
import { useClient } from "../../app/client.tsx";
import { useRoute } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useApp } from "../../app/store.ts";
import { useAction } from "../../composer/actions.ts";
import { AgentMenu, usable } from "../../composer/Choices.tsx";
import { TrustFolder, trust } from "../../composer/Composer.tsx";
import { draftFor } from "../../composer/draft.ts";
import { type Action, baseName, issue, mockScene } from "../../composer/model.ts";
import { words } from "../../composer/text.ts";
import { Button, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import type { IconName } from "../../kit/icons.ts";
import { type Anchor, anchorOf, Popover, useToast } from "../../kit/overlay.tsx";
import { openAgent, useLogins } from "../settings/ai/login.ts";
import { copy as aiText } from "../settings/ai/text.ts";
import { Recovery } from "./integrations.tsx";
import { ApprovalCard, QuestionCard } from "./Requests.tsx";
import { t } from "./text.ts";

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
      title={m.paused ? words.paused : m.when === "now" ? words.now : words.queued}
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
  const { logins, states } = useLogins(useClient().engine);
  const [anchor, setAnchor] = useState<Anchor>();
  const name = agentName(agentId);
  const attempt = states.get(agentId);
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
  const methods = agent?.loginMethods ?? [];
  const login = (methodId: string) => {
    setAnchor(undefined);
    void logins.start(agentId, methodId);
  };
  const failure = attempt?.state === "failed" ? attempt.failure : undefined;
  const missing = failure?.next === "settings" || agent?.installed === false;
  const timedOut = !attempt && (task.reason === "login_timeout" || task.reason === "timeout");
  const title = missing
    ? words.notInstalled
    : (failure?.message ?? (timedOut ? words.loginTimeout : t.signin));
  return (
    <Banner icon="info" title={`${name} ${title}`} tone="w" pending={pending}>
      <Button
        kind="primary"
        disabled={pending}
        onClick={(e) => {
          if (missing) openAgent(agentId);
          else if (attempt?.state === "failed") login(attempt.methodId);
          else if (!methods.length) openAgent(agentId);
          else if (methods.length === 1 && methods[0]) login(methods[0].id);
          else setAnchor(anchorOf(e.currentTarget));
        }}
      >
        {missing
          ? aiText.openSettings
          : (failure?.label ?? (timedOut ? aiText.retryLogin : t.login))}
      </Button>
      {anchor && (
        <Popover
          anchor={anchor}
          width={240}
          label={t.chooseLogin}
          onClose={() => setAnchor(undefined)}
        >
          {methods.map((m) => (
            <button type="button" key={m.id} className="mi" onClick={() => login(m.id)}>
              {m.name}
            </button>
          ))}
        </Popover>
      )}
    </Banner>
  );
}

function Status({ task }: { task: Task }) {
  const client = useClient(),
    toast = useToast();
  const { engine } = client,
    { taskId, projectDir } = task;
  const route = useRoute();
  const project = useApp((s) => s.projects.get(projectDir));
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
    if (mockScene(client) === "popswap" && swap.current) setAnchor(anchorOf(swap.current));
  }, [client]);
  const send = (action: Action) => void run(() => issue(engine, action));
  const resume = (
    <Button kind="primary" disabled={pending} onClick={() => send({ type: "continue", taskId })}>
      {t.resume}
    </Button>
  );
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
  if (task.folderMissing || project?.missing || (project && !project.trusted)) {
    const lost = task.folderMissing || project?.missing;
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
          {other && (
            <button
              type="button"
              ref={swap}
              className="btn"
              aria-expanded={!!anchor}
              disabled={pending}
              onClick={(e) => setAnchor(anchorOf(e.currentTarget))}
            >
              {t.swap}
            </button>
          )}
          {anchor && (
            <Popover
              anchor={anchor}
              width={244}
              onClose={() => setAnchor(undefined)}
              label={t.swap}
            >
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
    case "failed":
      if (task.reason === "login_timeout")
        return <LoginBanner task={task} pending={pending} resume={resume} />;
      if (task.reason === "startup_timeout" || task.reason === "not_installed") {
        const missing = task.reason === "not_installed";
        return (
          <Banner
            icon="info"
            title={`${name} ${missing ? words.notInstalled : words.startupTimeout}`}
            tone="e"
            pending={pending}
          >
            <Button
              kind="primary"
              disabled={pending}
              onClick={() =>
                missing ? openAgent(task.agentId) : send({ type: "continue", taskId })
              }
            >
              {missing ? aiText.openSettings : aiText.tryAgain}
            </Button>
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
    case "interrupted":
      return (
        <Banner icon="clock" title={t.paused} pending={pending}>
          {resume}
        </Banner>
      );
    case "login_required":
      return <LoginBanner task={task} pending={pending} resume={resume} />;
    default:
      return null;
  }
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
      {entry?.kind === "approval" && (
        <ApprovalCard key={entry.entryId} task={task} approval={entry.approval} />
      )}
      {entry?.kind === "question" && (
        <QuestionCard key={entry.entryId} task={task} question={entry.question} />
      )}
      {queue?.map((m) => (
        <QueueItem key={m.queueId} message={m} />
      ))}
    </div>
  );
}

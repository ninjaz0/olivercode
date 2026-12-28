import type { LocalService, ShellId, Task, TerminalInfo } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useOperation } from "../../app/shared.tsx";
import { Button, Empty, Icon, Spinner } from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import { t } from "./text.ts";

export function Programs({ start, close }: { start: (id: ShellId) => void; close: () => void }) {
  const { terminal } = useClient();
  const [ids, setIds] = useState<ShellId[]>();
  useEffect(() => {
    let disposed = false;
    void terminal.shells({}).then(
      ({ shells }) => {
        if (!disposed) setIds(shells);
      },
      () => {
        if (!disposed) setIds([]);
      },
    );
    return () => {
      disposed = true;
    };
  }, [terminal]);
  return (
    <Sheet label={t.shells} onClose={close} className="term-sheet" width={380}>
      <h3>{t.shells}</h3>
      {!ids ? (
        <Empty>
          <Spinner />
          {t.loading}
        </Empty>
      ) : !ids.length ? (
        <Empty>{t.shellFailed}</Empty>
      ) : (
        ids.map((id) => (
          <button type="button" className="mi" key={id} onClick={() => start(id)}>
            <Icon name="term" />
            {t.shellNames[id]}
            <span className="sp" />
            <Icon name="plus" size="s" />
          </button>
        ))
      )}
      <div className="bs">
        <Button onClick={close}>{t.cancel}</Button>
      </div>
    </Sheet>
  );
}
export function History({ task, close }: { task: Task; close: () => void }) {
  const { terminal } = useClient();
  const [state, setState] = useState<Awaited<ReturnType<typeof terminal.history>>>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { run, busy } = useOperation();
  const { taskId, workDir: projectDir } = task;
  const reload = () => setAttempt((n) => n + 1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload a read-only snapshot on demand
  useEffect(() => {
    let disposed = false;
    setFailed(false);
    void terminal.history({ taskId, projectDir }).then(
      (value) => {
        if (!disposed) setState(value);
      },
      () => {
        if (!disposed) setFailed(true);
      },
    );
    return () => {
      disposed = true;
    };
  }, [terminal, taskId, projectDir, attempt]);
  function toggle() {
    void run(async () => {
      await terminal.keepHistory({ taskId, projectDir, enabled: !state?.enabled });
      setState(undefined);
      reload();
    }, t.historyFailed);
  }
  return (
    <Sheet label={t.history} width={610} className="term-sheet" onClose={() => !busy && close()}>
      <h3>{t.history}</h3>
      <p>{t.historyHint}</p>
      {failed ? (
        <Empty>
          {t.historyFailed}
          <Button size="sm" onClick={reload}>
            {t.retry}
          </Button>
        </Empty>
      ) : !state ? (
        <Empty>
          <Spinner />
          {t.loading}
        </Empty>
      ) : (
        state.enabled && (
          <>
            <div className="term-label">{t.historyReadOnly}</div>
            {state.text ? (
              <pre className="term-record m">{state.text}</pre>
            ) : (
              <Empty>{t.historyEmpty}</Empty>
            )}
          </>
        )
      )}
      <div className="bs">
        {state && !failed && (
          <Button disabled={busy} kind={state.enabled ? "danger" : "primary"} onClick={toggle}>
            {busy && <Spinner />}
            {state.enabled ? t.historyOff : t.historyOn}
          </Button>
        )}
        <Button disabled={busy} onClick={close}>
          {t.done}
        </Button>
      </div>
    </Sheet>
  );
}
interface ServiceRow {
  info: TerminalInfo;
  service: LocalService;
}
export function serviceList(sessions: TerminalInfo[] | undefined) {
  return (
    sessions?.flatMap((info) => info.services?.map((service) => ({ service, info })) ?? []) ?? []
  );
}
export function Services({
  rows,
  choose,
  preview,
  close,
}: {
  rows: ServiceRow[];
  choose: (id: string) => void;
  preview: (url: string) => void;
  close: () => void;
}) {
  const { terminal } = useClient();
  const [confirm, setConfirm] = useState<ServiceRow>();
  const { busy, run } = useOperation();
  const cancel = () => {
    if (!busy) {
      if (confirm) setConfirm(undefined);
      else close();
    }
  };
  function stop({ info, service }: ServiceRow) {
    const { terminalId, instance } = info;
    const { stopId } = service;
    if (!instance || !stopId) return;
    void run(async () => {
      try {
        await terminal.stopService({ terminalId, instance, stopId });
      } finally {
        setConfirm(undefined);
      }
    }, t.stopChanged);
  }
  return (
    <Sheet
      label={confirm ? t.stopConfirm : t.services}
      width={510}
      className="term-sheet"
      onClose={cancel}
    >
      {confirm ? (
        <>
          <h3>{t.stopConfirm}</h3>
          <p>{t.stopScope}</p>
          <div className="path m term-raw">{confirm.info.command ?? confirm.info.title}</div>
          <div className="bs">
            <Button onClick={cancel} disabled={busy}>
              {t.cancel}
            </Button>
            <Button kind="danger" disabled={busy} onClick={() => stop(confirm)}>
              {busy && <Spinner />}
              {t.stopAction}
            </Button>
          </div>
        </>
      ) : (
        <>
          <h3>{t.services}</h3>
          {!rows.length && <Empty>{t.servicesEmpty}</Empty>}
          {rows.map(({ service, info }, index) => {
            const { url, state, source, port, stopId, owned } = service;
            return (
              <div
                className="term-service"
                key={stopId ?? JSON.stringify([info.terminalId, port, url, index])}
              >
                <header>
                  <span className={state === "listening" ? "gr" : "k2"}>
                    {state === "listening" ? t.serviceRunning : t.unconfirmed}
                  </span>
                  <span className="k2">{t.source[source]}</span>
                  <button
                    type="button"
                    className="el bl"
                    title={t.moveToTerminal}
                    onClick={() => {
                      choose(info.terminalId);
                      close();
                    }}
                  >
                    {info.title}
                  </button>
                </header>
                <div className="m term-raw" dir="ltr">
                  {url ?? t.servicePort(port)}
                </div>
                <div className="term-service-actions">
                  {stopId ? (
                    <Button size="sm" onClick={() => setConfirm({ info, service })}>
                      <Icon name="stop" size="xs" />
                      {t.stopAction}
                    </Button>
                  ) : (
                    <small className="k2">{owned ? t.serviceHere : t.serviceElsewhere}</small>
                  )}
                  {url && (
                    <Button
                      kind="primary"
                      size="sm"
                      onClick={() => {
                        close();
                        preview(url);
                      }}
                    >
                      {t.openService}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
          <div className="bs">
            <Button onClick={close}>{t.done}</Button>
          </div>
        </>
      )}
    </Sheet>
  );
}

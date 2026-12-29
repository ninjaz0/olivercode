import type { Attachment, DeviceCheck, DeviceInfo, DeviceSession } from "@olivercode/contracts";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { Button, Empty, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { type Anchor, anchorOf, Popover, useToast } from "../../kit/overlay.tsx";
import { Screen } from "./Screen.tsx";
import { Setup } from "./Setup.tsx";
import { d, errorText } from "./text.ts";
import "./style.css";

type Props = {
  selectedId?: string;
  taskId: string;
  onAttach: (file: Attachment) => false | undefined;
  floating?: boolean;
  onFloat?: (action: "float" | "dock" | "close") => void;
};
export function DevicePanel({ selectedId, taskId, onAttach, floating, onFloat }: Props) {
  const { shell } = useClient();
  const {
    settings: { devices },
    update,
  } = useSettings();
  const toast = useToast();
  const [check, report] = useState<DeviceCheck>();
  const [views, show] = useState<DeviceSession[]>([]);
  const [selected, select] = useState<string>();
  const [menu, setMenu] = useState<Anchor>();
  const [side, place] = useState<"left" | "right">("right");
  const position = floating ? side : "dock";
  const [busy, wait] = useState(true);
  const [problem, fail] = useState<string>();
  const [revision, recheck] = useState(0);
  const [setup, prepare] = useState(false);
  const [phones, pair] = useState(false);
  const [retry, refresh] = useState(0);
  const active = views.find((v) => v.sessionId === selected);
  const alive = useRef(false);
  const open = useCallback(
    async (info: DeviceInfo) => {
      wait(true);
      fail(undefined);
      try {
        const view = await shell.deviceOpen({ taskId, deviceId: info.deviceId });
        if (!alive.current) {
          void shell.deviceClose({ taskId, sessionId: view.sessionId }).catch(() => {});
          return;
        }
        show((list) => [view, ...list.filter((v) => v.sessionId !== view.sessionId)]);
        select(view.sessionId);
        prepare(false);
        pair(false);
      } catch (e) {
        fail(errorText(e));
      } finally {
        wait(false);
      }
    },
    [shell, taskId],
  );
  const previous = useRef<DeviceSession | undefined>(undefined);
  useEffect(() => {
    const before = previous.current;
    previous.current = active;
    if (before?.device.physical && before.sessionId !== active?.sessionId)
      void shell.deviceClose({ taskId, sessionId: before.sessionId }).catch(() => {});
  }, [active, shell, taskId]);
  const release = useEffectEvent(() => {
    for (const v of views)
      void shell.deviceClose({ taskId, sessionId: v.sessionId, detach: true }).catch(() => {});
  });
  useEffect(() => {
    alive.current = true;
    let live = true;
    let version = 0;
    const off = shell.subscribe((e) => {
      if (e.type !== "device" || e.taskId !== taskId) return;
      const n = ++version;
      void shell.deviceSessions({ taskId }).then(
        (list) => {
          if (live && n === version) show(list);
        },
        () => {},
      );
    });
    return () => {
      alive.current = false;
      live = false;
      off();
      release();
    };
  }, [shell, taskId]);
  useEffect(() => {
    if (!devices.enabled) return;
    let live = true;
    wait(true);
    fail(undefined);
    Promise.all([shell.deviceCheck({}), shell.deviceSessions({ taskId })]).then(
      ([result, list]) => {
        if (!live) return;
        report(result);
        show(list);
        const first = (!revision && list.find((v) => v.sessionId === selectedId)) || list[0];
        if (first) {
          select(first.sessionId);
          wait(false);
          return;
        }
        const available = result.devices.filter((i) => !i.physical);
        const best = available.find((i) => i.state === "running") ?? available[0];
        if (best) void open(best);
        else {
          prepare(true);
          wait(false);
        }
      },
      () => {
        if (live) {
          fail(d.fail);
          wait(false);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [shell, taskId, open, devices.enabled, revision, selectedId]);
  const close = async (view: DeviceSession, powerOff = false, reopen = false) => {
    wait(true);
    try {
      await shell.deviceClose({ taskId, sessionId: view.sessionId, powerOff }).catch((e) => {
        if (!reopen) throw e;
      });
      const rest = views.filter((v) => v.sessionId !== view.sessionId);
      show(rest);
      if (reopen) {
        const latest = await shell.deviceCheck({});
        report(latest);
        if (
          view.device.physical &&
          !latest.devices.some((i) => i.deviceId === view.device.deviceId)
        ) {
          pair(true);
          select(undefined);
        } else await open(view.device);
      } else if (view === active) select(rest[0]?.sessionId);
    } catch (e) {
      toast(errorText(e));
    } finally {
      wait(false);
    }
  };
  const reload = () => {
    prepare(false);
    recheck((n) => n + 1);
  };
  const guided = () => {
    if (!devices.guided) void update({ devices: { ...devices, guided: true } }).catch(() => {});
  };
  const connect = () => {
    setMenu(undefined);
    prepare(false);
    pair(true);
    fail(undefined);
    wait(true);
    void shell
      .deviceCheck({})
      .then(report, () => fail(d.fail))
      .finally(() => wait(false));
  };
  if (!devices.enabled) return <Empty>{d.disabled}</Empty>;
  return (
    <div className={`device-panel device-${position}`}>
      <div className="tl">
        <button
          type="button"
          className="pl g"
          disabled={busy}
          aria-label={d.pick}
          onClick={(e) => {
            setMenu(anchorOf(e.currentTarget));
            void shell.deviceCheck({}).then(report, () => toast(d.fail));
          }}
        >
          <Icon name="phone" size="s" />
          <bdi className="el">{active?.device.name ?? d.pick}</bdi>
          <Icon name="cd" size="xs" />
        </button>
        <span className="k3 t12 el">{active?.device.system}</span>
        <span className="sp" />
        {devices.agent &&
          active &&
          !phones &&
          !setup &&
          (!active.device.physical || active.device.features.includes("tap")) && (
            <label className="seen t12">
              <input
                type="checkbox"
                checked={active.agent}
                onChange={() => {
                  void shell
                    .deviceAgent({ taskId, sessionId: active.sessionId, allow: !active.agent })
                    .then(() => shell.deviceSessions({ taskId }))
                    .then(show, (e) => toast(errorText(e)));
                }}
              />
              {active.controlled ? d.take : d.agent}
            </label>
          )}
        {position !== "dock" && (
          <IconButton
            size="sm"
            icon={position === "right" ? "cl" : "cr"}
            label={position === "right" ? d.left : d.right}
            onClick={() => place(position === "right" ? "left" : "right")}
          />
        )}
        {onFloat && (
          <IconButton
            size="sm"
            icon={floating ? "sider" : "ext"}
            label={floating ? d.dock : d.float}
            onClick={() => onFloat(floating ? "dock" : "float")}
          />
        )}
        {onFloat && floating && (
          <IconButton size="sm" icon="x" label={d.closeFloat} onClick={() => onFloat("close")} />
        )}
      </div>
      {menu && (
        <Popover anchor={menu} label={d.pick} width={270} onClose={() => setMenu(undefined)}>
          <div className="lab">{d.source}</div>
          {check?.devices
            .filter((i) => !i.physical)
            .map((i) => {
              const view = views.find((v) => v.device.deviceId === i.deviceId);
              return (
                <button
                  type="button"
                  className="mi"
                  key={i.deviceId}
                  onClick={() => {
                    setMenu(undefined);
                    prepare(false);
                    fail(undefined);
                    pair(false);
                    if (view) select(view.sessionId);
                    else void open(i);
                  }}
                >
                  <Icon name="phone" />
                  <bdi className="el">{i.name}</bdi>
                  <span className="v">
                    {view?.sessionId === selected && view ? (
                      <Icon name="check" size="s" />
                    ) : (
                      d.state[view?.device.state ?? i.state]
                    )}
                  </span>
                </button>
              );
            })}
          <button type="button" className="mi" onClick={connect}>
            <Icon name="plus" />
            {d.connect}
          </button>
          <div className="sep" />
          {active && (
            <>
              <button
                type="button"
                className="mi"
                onClick={() => {
                  setMenu(undefined);
                  void close(active);
                }}
              >
                <Icon name="x" />
                {active.device.physical ? d.disconnect : d.close}
              </button>
              {active.device.features.includes("power") && (
                <button
                  type="button"
                  className="mi"
                  onClick={() => {
                    setMenu(undefined);
                    void close(active, true);
                  }}
                >
                  <Icon name="stop" />
                  {d.off}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className="mi"
            onClick={() => {
              setMenu(undefined);
              pair(false);
              prepare(true);
              fail(undefined);
            }}
          >
            <Icon name="list" />
            {d.prepare}
          </button>
          <button
            type="button"
            className="mi"
            onClick={() => go({ page: "settings", section: "dev" })}
          >
            <Icon name="gear" />
            {d.settings}
          </button>
        </Popover>
      )}
      {busy ? (
        <Empty>
          <Spinner />
          {check ? d.loading : d.checking}
        </Empty>
      ) : problem ? (
        <Empty>
          {problem}
          <Button onClick={reload}>{d.again}</Button>
        </Empty>
      ) : phones && check ? (
        <div className="device-setup">
          <b>{d.usb}</b>
          <p className="k2">{check.adb ? d.usbGuide : d.missingAdb}</p>
          {check.devices
            .filter((i) => i.physical)
            .map((i) => (
              <Button
                key={i.deviceId}
                kind="outline"
                onClick={() => (i.state === "running" ? void open(i) : connect())}
              >
                <Icon name="phone" size="s" />
                <bdi>{i.name}</bdi>
                {i.transport === "wireless" ? d.wireless : "USB"} · {d.state[i.state]}
              </Button>
            ))}
          <div className="f">
            <Button size="sm" onClick={() => pair(false)}>
              {d.cancel}
            </Button>
            <Button size="sm" kind="primary" onClick={connect}>
              {d.refresh}
            </Button>
          </div>
        </div>
      ) : setup && check ? (
        <Setup check={check} retry={reload} connect={connect} />
      ) : active ? (
        <Screen
          key={`${active.sessionId}:${retry}`}
          session={active}
          onAttach={onAttach}
          onReady={guided}
          onReconnect={() => void close(active, false, true)}
          refresh={() => refresh((n) => n + 1)}
        />
      ) : (
        <Empty>
          <Button onClick={reload}>{d.reconnect}</Button>
        </Empty>
      )}
    </div>
  );
}

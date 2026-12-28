import type { AppClient, RemoteRobot } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { Select } from "../Controls.tsx";
import { robotNames, w } from "./text.ts";

type Status = Awaited<ReturnType<AppClient["remote"]["robotStatus"]>>;
export function Robot() {
  const { remote } = useClient();
  const [state, set] = useState<Status>();
  const [kind, choose] = useState<RemoteRobot>("feishu");
  const [url, edit] = useState("");
  const [busy, wait] = useState(false);
  const [failed, fail] = useState(false);
  const [open, show] = useState(false);
  useEffect(() => {
    let live = true;
    const read = () =>
      void remote.robotStatus({}).then(
        (s) => {
          if (live) set(s);
        },
        () => {},
      );
    read();
    const off = remote.subscribe(read);
    return () => {
      live = false;
      off();
    };
  }, [remote]);
  function close() {
    show(false);
    edit("");
    fail(false);
  }
  async function save(remove: boolean) {
    if (busy) return;
    wait(true);
    try {
      await remote.robot({ config: remove ? null : { kind, url: url.trim() } });
      set(await remote.robotStatus({}));
      close();
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  if (!state) return null;
  return (
    <div className="gp">
      <div className="sr">
        <span>
          {w.robot}
          {state.kind && (
            <small>
              {state.failed ? w.robotFailed : state.memory ? w.robotMemory : w.robotBody}
            </small>
          )}
        </span>
        <span className="v">
          <Button
            size="sm"
            onClick={() => {
              choose(state.kind ?? "feishu");
              show(true);
            }}
          >
            {state.kind ? robotNames[state.kind] : w.setupRobot}
          </Button>
        </span>
      </div>
      {open && (
        <Sheet
          label={w.robot}
          width={440}
          className="remote-sheet"
          onClose={() => {
            if (!busy) close();
          }}
        >
          <h3>{w.robot}</h3>
          <p>{w.robotBody}</p>
          <div className="sr">
            {w.robotKind}
            <Select
              label={w.robotKind}
              value={robotNames[kind]}
              onChange={choose}
              options={(Object.keys(robotNames) as RemoteRobot[]).map((value) => ({
                value,
                label: robotNames[value],
              }))}
            />
          </div>
          <label className="remote-field">
            {w.robotUrl}
            <input
              className="inp"
              type="password"
              autoComplete="off"
              value={url}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
          {failed && <p role="alert">{w.robotBad}</p>}
          <div className="bs">
            {state.kind && (
              <Button disabled={busy} onClick={() => void save(true)}>
                {w.robotOff}
              </Button>
            )}
            <Button disabled={busy} onClick={close}>
              {w.cancel}
            </Button>
            <Button disabled={busy || !url.trim()} kind="primary" onClick={() => void save(false)}>
              {w.robotSave}
            </Button>
          </div>
        </Sheet>
      )}
    </div>
  );
}

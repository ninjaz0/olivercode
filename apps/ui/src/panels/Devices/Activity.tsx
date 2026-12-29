import type { DevicePrompt, DeviceSession } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { d, errorText } from "./text.ts";
export function DeviceActivity({ taskId, show }: { taskId: string; show: (id: string) => void }) {
  const { shell } = useClient();
  const [prompt, ask] = useState<DevicePrompt>();
  const [views, set] = useState<DeviceSession[]>([]);
  const [busy, wait] = useState(false);
  const toast = useToast();
  useEffect(() => {
    let live = true,
      version = 0;
    const refresh = () => {
      const n = ++version;
      void Promise.all([shell.devicePending({ taskId }), shell.deviceSessions({ taskId })]).then(
        ([{ prompt }, list]) => {
          if (live && n === version) {
            ask(prompt);
            set(list.filter((v) => v.controlled));
          }
        },
        () => {
          if (live && n === version) {
            ask(undefined);
            set([]);
          }
        },
      );
    };
    refresh();
    const off = shell.subscribe((e) => {
      if (e.type === "device" && e.taskId === taskId) refresh();
    });
    return () => {
      live = false;
      off();
    };
  }, [shell, taskId]);
  async function answer(decision: "deny" | "once" | "task") {
    if (!prompt || busy) return;
    wait(true);
    try {
      await shell.deviceAnswer({ id: prompt.id, turnId: prompt.turnId, taskId, decision });
      ask(undefined);
    } catch (e) {
      toast(errorText(e));
    } finally {
      wait(false);
    }
  }
  if (!prompt && !views.length) return null;
  return (
    <section className="web-activity t12" aria-label={d.control}>
      {prompt && (
        <>
          <strong>
            {d.ask} <bdi>{prompt.device.name}</bdi>
          </strong>
          <p>{d.purpose}</p>
          <div className="web-buttons">
            <Button size="sm" disabled={busy} onClick={() => void answer("deny")}>
              {d.deny}
            </Button>
            <Button size="sm" disabled={busy} kind="outline" onClick={() => void answer("task")}>
              {d.task}
            </Button>
            <Button size="sm" disabled={busy} kind="primary" onClick={() => void answer("once")}>
              {d.once}
            </Button>
          </div>
        </>
      )}
      {views.map((v) => (
        <div key={v.sessionId} className="web-buttons" role="status">
          <strong>{d.control}</strong>
          <bdi className="el">{v.device.name}</bdi>
          <Button size="sm" onClick={() => show(v.sessionId)}>
            {d.see}
          </Button>
          <Button
            size="sm"
            kind="outline"
            onClick={() =>
              void shell
                .deviceAgent({ taskId, sessionId: v.sessionId, allow: false })
                .catch((e) => toast(errorText(e)))
            }
          >
            {d.take}
          </Button>
        </div>
      ))}
    </section>
  );
}

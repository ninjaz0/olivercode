import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { t } from "./text.ts";
import type { Tool } from "./timeline.ts";
export function Output({
  tool: { taskId, turnId, toolCallId, status, backgroundCommand: shell },
}: {
  tool: Tool;
}) {
  const { engine } = useClient();
  const toast = useToast();
  const [stopping, setStopping] = useState(false);
  const running = !!shell && status === "in_progress";
  async function stop() {
    if (!shell?.canStop || stopping || !running) return;
    setStopping(true);
    try {
      const result = await engine.request({
        type: "stop_command",
        commandId: crypto.randomUUID(),
        taskId,
        turnId,
        toolCallId,
        asyncTaskId: shell.id,
      });
      if (result.type !== "receipt" || result.status !== "done") throw new Error();
    } catch {
      toast("未能停止这条命令。请查看最新输出，命令仍在运行时可以重试。");
    } finally {
      setStopping(false);
    }
  }
  const [frame, setFrame] = useState<{ text: string; truncated: boolean }>();
  const ref = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    let live = true,
      timer: ReturnType<typeof setTimeout>,
      revision: number | undefined;
    async function read() {
      try {
        const r = await engine.request({ type: "output", taskId, turnId, toolCallId, revision });
        if (!live || r.type !== "output") return;
        revision = r.revision;
        if (r.tail !== undefined)
          setFrame({ text: r.tail.replace(/[^\P{C}\n\t]/gu, "�"), truncated: !!r.truncated });
      } catch {
        /* Closing the engine or switching tasks also stops this subscription. */
      }
      if (live && (status === "pending" || status === "in_progress"))
        timer = setTimeout(read, shell ? 500 : 180);
    }
    void read();
    // The adapter sends the last output just after its terminal state.
    if (shell && !running) timer = setTimeout(read, 900);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [engine, taskId, turnId, toolCallId, status, shell, running]);
  useLayoutEffect(() => {
    if (frame && ref.current && follow.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [frame]);
  if (!frame?.text && !running) return null;
  return (
    <>
      {running && (
        <div className="f">
          <span className="k3 t12">{frame?.text ? "后台命令" : "等待助手返回命令输出…"}</span>
          <span className="sp" />
          {shell.canStop && (
            <Button size="sm" disabled={stopping} onClick={() => void stop()}>
              {stopping ? "正在停止…" : "停止这条命令"}
            </Button>
          )}
        </div>
      )}
      {frame?.text && (
        <>
          <span className="k3 t12">{frame.truncated ? t.outputTail : t.output}</span>
          <pre
            className="scr m oc-output"
            dir="ltr"
            ref={ref}
            onScroll={(e) => {
              const el = e.currentTarget;
              follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 5;
            }}
          >
            {frame.text}
          </pre>
        </>
      )}
    </>
  );
}

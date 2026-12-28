import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { t } from "./text.ts";
import type { Tool } from "./timeline.ts";
export function Output({ tool: { taskId, turnId, toolCallId, status } }: { tool: Tool }) {
  const { engine } = useClient();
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
      if (live && (status === "pending" || status === "in_progress")) timer = setTimeout(read, 180);
    }
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [engine, taskId, turnId, toolCallId, status]);
  useLayoutEffect(() => {
    if (frame && ref.current && follow.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [frame]);
  if (!frame?.text) return null;
  return (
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
  );
}

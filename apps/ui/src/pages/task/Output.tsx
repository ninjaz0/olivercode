import type { Task } from "@olivercode/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useAction } from "../../composer/actions.ts";
import { issue } from "../../composer/model.ts";
import { Button, Icon, Spinner } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { visible } from "./schema.ts";
import { t } from "./text.ts";
import type { Tool } from "./timeline.ts";

type CommandTool = Pick<Tool, "taskId" | "turnId" | "toolCallId" | "status" | "backgroundCommand">;
function StopCommand({
  tool: { taskId, turnId, toolCallId, backgroundCommand: shell },
}: {
  tool: CommandTool;
}) {
  const { engine } = useClient();
  const toast = useToast();
  const [stopping, setStopping] = useState(false);

  async function stop() {
    if (!shell?.canStop || stopping) return;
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
  return (
    <Button size="sm" disabled={stopping} onClick={() => void stop()}>
      {stopping ? "正在停止…" : "停止这条命令"}
    </Button>
  );
}

export function Output({ tool, compact = false }: { tool: CommandTool; compact?: boolean }) {
  const { engine } = useClient();
  const { taskId, turnId, toolCallId, status, backgroundCommand: shell } = tool;
  const running = !!shell && status === "in_progress";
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
      {running && !compact && (
        <div className="f">
          <span className="k3 t12">{frame?.text ? "后台命令" : "等待助手返回命令输出…"}</span>
          <span className="sp" />
          {shell.canStop && <StopCommand tool={tool} />}
        </div>
      )}
      {running && compact && !frame?.text && <span className="k3 t12">等待助手返回命令输出…</span>}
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

type RunningCommand = NonNullable<Task["backgroundCommands"]>[number];
function CommandRow({
  taskId,
  command,
  show,
}: {
  taskId: string;
  command: RunningCommand;
  show: (url: string) => void;
}) {
  const [expanded, expand] = useState(false);
  const { turnId, toolCallId, title, port, family, canStop } = command;
  const tool: CommandTool = {
    taskId,
    turnId,
    toolCallId,
    status: "in_progress",
    backgroundCommand: command,
  };
  return (
    <div className="oc-command">
      <div className="f oc-command-row">
        <span className="k3 t12">{command.state === "paused" ? "已暂停" : "正在运行"}</span>
        <bdi className="m el" title={visible(title)}>
          {visible(title)}
        </bdi>
        {port && <span className="n">· {port}</span>}
        <span className="sp" />
        {port && (
          <Button
            size="sm"
            onClick={() => show(`http://${family === 6 ? "[::1]" : "127.0.0.1"}:${port}/`)}
          >
            <Icon name="web" size="s" />
            打开网页
          </Button>
        )}
        <Button size="sm" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          {expanded ? "收起输出" : "查看输出"}
        </Button>
        {canStop && <StopCommand tool={tool} />}
      </div>
      {expanded && <Output compact tool={tool} />}
    </div>
  );
}

export function RunningCommands({ task, show }: { task: Task; show: (url: string) => void }) {
  const { engine } = useClient();
  const { run, pending } = useAction();
  const { taskId, turnId, backgroundCommands, backgroundResume } = task;
  const waiting = task.state === "running" && task.waitingForCommand;
  const resume =
    backgroundResume &&
    task.box !== "archived" &&
    ["completed", "stopped", "failed", "interrupted"].includes(task.state);
  if (!waiting && !resume && !backgroundCommands?.length) return null;
  return (
    <div className="scr oc-commands">
      {waiting && (
        <div className="f oc-command-row" role="status">
          <Spinner />
          等后台命令跑完
          <Button
            size="sm"
            disabled={pending}
            onClick={() =>
              void run(
                () => issue(engine, { type: "detach_commands", taskId, turnId }),
                "等待状态已变化，请查看最新进度。",
              )
            }
          >
            不等了
          </Button>
        </div>
      )}
      {resume && (
        <div className="f oc-command-row">
          <span>后台命令结束了，它想接着做，点继续。</span>
          <Button
            size="sm"
            disabled={pending}
            onClick={() =>
              void run(() =>
                issue(engine, { type: "send", taskId, text: "请查看上一条后台命令的结果并继续。" }),
              )
            }
          >
            继续
          </Button>
        </div>
      )}
      {backgroundCommands?.map((command) => (
        <CommandRow
          key={JSON.stringify([command.turnId, command.toolCallId])}
          taskId={taskId}
          command={command}
          show={show}
        />
      ))}
    </div>
  );
}

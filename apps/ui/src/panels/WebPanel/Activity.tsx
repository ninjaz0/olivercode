import type { AppClient } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import "./style.css";

type Pending = Awaited<ReturnType<AppClient["shell"]["previewPending"]>>;
export function BrowserActivity({
  taskId,
  show,
}: {
  taskId: string;
  show: (path: string) => void;
}) {
  const { shell } = useClient();
  const toast = useToast();
  const [{ prompt, page }, set] = useState<Pending>({});
  const [busy, wait] = useState(false);
  useEffect(() => {
    let live = true,
      version = 0;
    const refresh = () => {
      const n = ++version;
      void shell.previewPending({ taskId }).then(
        (state) => {
          if (live && n === version) set(state);
        },
        () => {
          if (live && n === version) set({});
        },
      );
    };
    refresh();
    const off = shell.subscribe((e) => {
      if (
        (e.type === "browser" && e.taskId === taskId) ||
        (e.type === "preview" && e.state.testing && e.state.taskId === taskId)
      )
        refresh();
    });
    return () => {
      live = false;
      off();
    };
  }, [taskId, shell]);
  async function reply(decision: "once" | "task" | "deny") {
    if (!prompt || busy) return;
    wait(true);
    try {
      if (prompt.kind === "record" && decision === "once" && page)
        show(`preview:${page.previewId}`);
      await shell.previewAnswer({ id: prompt.id, taskId, turnId: prompt.turnId, decision });
      set(await shell.previewPending({ taskId }));
    } catch {
      toast("请求已过期，未执行操作。");
    } finally {
      wait(false);
    }
  }
  if (!prompt && !page) return null;
  return (
    <section className="web-activity t12" aria-label="网页操作">
      {prompt && (
        <>
          <strong>
            {prompt.kind === "site"
              ? "允许 AI 访问这个网站？"
              : prompt.kind === "record"
                ? "允许 AI 录制这个网页？"
                : "允许 AI 执行这一次操作？"}
          </strong>
          <bdi className="web-origin">{prompt.origin}</bdi>
          <p>{prompt.purpose}</p>
          {prompt.fields.length > 0 && (
            <div className="web-fields">
              <small>网页提供的表单内容</small>
              <div>
                <bdi>{prompt.fields.join("\n")}</bdi>
              </div>
            </div>
          )}
          <div className="web-buttons">
            <Button size="sm" disabled={busy} onClick={() => void reply("deny")}>
              不允许
            </Button>
            {prompt.kind === "site" && (
              <Button size="sm" kind="outline" disabled={busy} onClick={() => void reply("task")}>
                本任务允许此网站
              </Button>
            )}
            <Button size="sm" kind="primary" disabled={busy} onClick={() => void reply("once")}>
              允许这次
            </Button>
          </div>
        </>
      )}
      {page && (
        <div className="web-buttons" role="status">
          <strong>{page.paused ? "你在操作" : prompt ? "AI 等待确认" : "AI 正在操作网页"}</strong>
          <span className="el" title={page.url}>
            {new URL(page.url).host}
          </span>
          <Button size="sm" onClick={() => show(`preview:${page.previewId}`)}>
            查看网页
          </Button>
          <Button
            size="sm"
            kind="outline"
            onClick={() =>
              void shell
                .previewAct({
                  previewId: page.previewId,
                  action: page.paused ? "continue" : "take",
                })
                .catch(() => toast("网页已变化，请核对后重试。"))
            }
          >
            {page.paused ? "继续" : "停止操作"}
          </Button>
        </div>
      )}
    </section>
  );
}

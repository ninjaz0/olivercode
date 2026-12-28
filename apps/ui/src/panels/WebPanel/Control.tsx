import { effectiveSettings, type PreviewState, type Task } from "@olivercode/contracts";
import { useState } from "react";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { Button } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { webAddress } from "./address.ts";

export function Control({
  task,
  page,
  menu,
  hide,
}: {
  task: Task;
  page: PreviewState;
  menu: boolean;
  hide: () => void;
}) {
  const { settings } = useSettings();
  const { shell } = useClient();
  const toast = useToast();
  const [ask, show] = useState(false);
  const [pixels, image] = useState(false);
  const [record, video] = useState(false);
  const [busy, wait] = useState(false);
  const { taskId, turnId, projectDir } = task;
  const { controller, previewId } = page;
  const access = effectiveSettings(settings, projectDir, taskId).browserAccess !== "off";
  const local = webAddress(page.url);
  const eligible =
    local && !page.testing && page.identity === "task" && !page.detached && controller !== "login";
  const running = (!!turnId && task.state === "running") || !window.olivercode;
  async function submit() {
    if (!eligible || !access || !running || !local || busy) return;
    wait(true);
    try {
      await shell.previewGrant({
        previewId,
        taskId,
        turnId: turnId ?? "demo",
        origin: new URL(local).origin,
        pixels,
        record,
      });
      image(false);
      video(false);
      show(false);
    } catch {
      toast("没有交给 AI，请检查任务是否还在运行、网页是否需要登录。");
    } finally {
      wait(false);
    }
  }
  function act(action: "take" | "continue") {
    void shell.previewAct({ previewId, action }).catch(() => toast("请重试"));
  }
  if (controller === "ai")
    return (
      <div className="web-banner web-handoff t12" role="status">
        <span className="live" />
        <strong>AI 正在操作</strong>
        <span className="el">{new URL(page.url).host}</span>
        <Button size="sm" onClick={() => act("take")}>
          我来操作
        </Button>
        {page.point && (
          <span className="el">
            点击 ({page.point.x}, {page.point.y})
          </span>
        )}
      </div>
    );
  if (controller === "login") return null;
  if (ask && eligible && access && running)
    return (
      <div className="web-menu web-grant t12">
        <strong className="el">把 {new URL(page.url).host} 交给本轮 AI？</strong>
        <span>
          将在独立的任务临时标签里打开。AI
          可查看、点击和填写。登录由你完成，外站提交会另行询问。在网页里点击、滚动或按键就能接手。
        </span>
        <label>
          <input type="checkbox" checked={pixels} onChange={(e) => image(e.target.checked)} />{" "}
          允许截图
        </label>
        <label>
          <input type="checkbox" checked={record} onChange={(e) => video(e.target.checked)} />{" "}
          允许录屏，发出前由我回看
        </label>
        <Button size="sm" disabled={busy} onClick={() => show(false)}>
          取消
        </Button>
        <Button
          size="sm"
          disabled={busy || page.loading}
          kind="primary"
          onClick={() => void submit()}
        >
          交给 AI
        </Button>
      </div>
    );
  if (!menu && !page.testing && controller !== "verify") return null;
  return (
    <div className="web-banner web-handoff t12">
      {page.testing && (
        <>
          <strong>
            {controller === "verify" ? "已接手，请核实上一步" : "你在操作 · 任务临时标签"}
          </strong>
          {page.paused && (
            <Button size="sm" onClick={() => act("continue")}>
              继续
            </Button>
          )}
        </>
      )}
      {eligible && access && running && (
        <Button
          size="sm"
          disabled={page.recording || page.loading}
          onClick={() => {
            hide();
            show(true);
          }}
        >
          让 AI 操作
        </Button>
      )}
      {menu && (!access || !eligible || !running) && (
        <Button size="sm" onClick={() => go({ page: "settings", section: "web" })}>
          {!access ? "设置 AI 操作" : !eligible ? "仅限任务临时身份" : "任务运行时可交给 AI"}
        </Button>
      )}
      {page.draft && <span className="web-draft">待你处理 · {page.draft}</span>}
    </div>
  );
}

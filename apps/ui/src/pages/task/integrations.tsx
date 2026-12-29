import type { Attachment, Task } from "@olivercode/contracts";
import type { ComponentType, ReactNode } from "react";
import { useContext } from "react";
import { useClient } from "../../app/client.tsx";
import { go, type Panel } from "../../app/route.ts";
import { UndoContext } from "../../app/undo.ts";
import { attachment, draftFor } from "../../composer/draft.ts";
import { problem } from "../../composer/limits.ts";
import { Button, Icon, IconButton } from "../../kit/basic.tsx";
import { type Anchor, anchorOf, Sheet, useToast } from "../../kit/overlay.tsx";
import { ChangesPanel } from "../../panels/ChangesPanel.tsx";
import { DevicePanel } from "../../panels/Devices/Panel.tsx";
import { d } from "../../panels/Devices/text.ts";
import { FilesPanel } from "../../panels/FilesPanel.tsx";
import * as terminal from "../../panels/TerminalPanel.tsx";
import { WebPanel } from "../../panels/WebPanel.tsx";
import { TaskIssues } from "../issues/TaskIssues.tsx";
import { PathLabel } from "./PathLabel.tsx";
import { displayPath } from "./path.ts";
import { t } from "./text.ts";

export function openPanel(taskId: string, panel?: Panel, path?: string) {
  go({ page: "task", taskId, panel, path });
}
type MenuCallbacks = {
  offerUndo: (message: string, run: () => Promise<void>) => void;
  onSaveTool: () => void;
  onFinished: () => void;
  mac: boolean;
};
type MenuModule = {
  useTaskMenu: (callbacks: MenuCallbacks) => {
    open: (kind: "context", ids: string[], a: Anchor) => void;
    layer: ReactNode;
    busy: boolean;
  };
};
type Dialog = ComponentType<{ task: Task; turnId?: string; onClose: () => void }>;
// Peer modules are optional in the standalone UI checkout.
const menu = Object.values(
  import.meta.glob<MenuModule>("../../app/TaskMenu.tsx", { eager: true }),
)[0];
const restore = Object.values(
  import.meta.glob<{
    UndoDialog: Dialog;
    RedoDialog: Dialog;
    RecoveryBanner: ComponentType<{ projectDir: string }>;
  }>("../../diff/Restore.tsx", { eager: true }),
)[0];
export const Recovery = restore?.RecoveryBanner;
const useMenu = menu?.useTaskMenu ?? (() => undefined);
const tools = Object.values(
  import.meta.glob<{
    openAsTool: (args: { title: string; text: string; agentId: string }) => void;
  }>("../tools/openAsTool.ts", { eager: true }),
)[0];
export function saveAsTool(task: Task, text: string) {
  if (!tools) return false;
  tools.openAsTool({ title: task.title, text, agentId: task.agentId });
  return true;
}
export function More({ task, save }: { task: Task; save: () => void }) {
  return menu ? (
    <TaskMenu task={task} save={save} />
  ) : (
    <span className="oc-more-slot" data-task-more={task.taskId} />
  );
}
function TaskMenu({ task, save }: { task: Task; save: () => void }) {
  const toast = useToast();
  const offer = useContext(UndoContext);
  const result = useMenu({
    offerUndo:
      offer ??
      ((message, run) =>
        toast({
          text: message,
          action: { label: t.undo, run: () => void run().catch(() => toast(t.unavailable)) },
        })),
    onSaveTool: save,
    onFinished: () => {},
    mac: document.querySelector(".win")?.getAttribute("data-os") === "mac",
  });
  return (
    <>
      <IconButton
        size="sm"
        icon="more"
        label={t.more}
        disabled={result?.busy}
        onClick={(e) => result?.open("context", [task.taskId], anchorOf(e.currentTarget))}
      />
      {result?.layer}
    </>
  );
}
export function Restore({ task, redo, close }: { task: Task; redo: boolean; close: () => void }) {
  const Dialog = redo ? restore?.RedoDialog : restore?.UndoDialog;
  return Dialog ? (
    <Dialog task={task} onClose={close} />
  ) : (
    <Sheet label={redo ? t.redo : t.undo} width={640} onClose={close}>
      <ChangesPanel task={task} />
      <Button onClick={close}>{t.close}</Button>
    </Sheet>
  );
}
type Peek = ComponentType<{ task: Task; onExpand: () => void; onPreview: (url?: string) => void }>;
const TerminalPeek = Object.values(
  import.meta.glob<{ TerminalPeek?: Peek }>("../../panels/TerminalPanel.tsx", { eager: true }),
)[0]?.TerminalPeek;
export function MiniTerminal({ task }: { task: Task }) {
  const onExpand = () => openPanel(task.taskId, "terminal");
  return TerminalPeek ? (
    <TerminalPeek
      task={task}
      onExpand={onExpand}
      onPreview={(url) => openPanel(task.taskId, "web", url)}
    />
  ) : (
    <div className="pn dk oc-mini-term">
      <div className="ph">
        <b>{t.terminal}</b>
        <span className="sp" />
        <IconButton icon="grow" size="sm" label={t.larger} onClick={onExpand} />
      </div>
      <div className="tm m">
        <terminal.TerminalPanel task={task} />
      </div>
    </div>
  );
}
export function PanelBody({
  task,
  panel,
  path,
  onAdded,
  floating,
  onFloat,
}: {
  task: Task;
  panel: Panel;
  floating?: boolean;
  onFloat?: (action: "float" | "dock" | "close") => void;
  path?: string;
  onAdded?: () => void;
}) {
  const client = useClient();
  const draft = draftFor(client, task.taskId);
  const warn = useToast();
  const onAttach = (file: Attachment, size?: number) => {
    const part = attachment(file);
    if ("file" in part) part.bytes = size;
    const error = problem([...draft.get().parts, part]);
    if (error) {
      warn(error);
      return false;
    }
    draft.attach(part);
    onAdded?.();
  };
  const props = {
    task,
    path,
    onAttach,
    onPreview: (url?: string) => openPanel(task.taskId, "web", url),
    onNotes: async (
      notes: {
        taskId: string;
        path: string;
        side: "before" | "after";
        number: number;
        text: string;
      }[],
    ) => {
      if (notes.some((n) => n.taskId !== task.taskId)) return false;
      draft.add(
        ...notes.map((note) => {
          const label = t.lineNote(displayPath(task.workDir, note.path), note.side, note.number);
          return { id: crypto.randomUUID(), label, reference: `${label} ${note.text}` };
        }),
      );
      onAdded?.();
      return draft.flush();
    },
  };
  switch (panel) {
    case "issues":
      return <TaskIssues task={task} />;
    case "devices":
      return (
        <DevicePanel
          floating={floating}
          onFloat={onFloat}
          selectedId={path}
          key={task.taskId}
          taskId={task.taskId}
          onAttach={onAttach}
        />
      );
    case "files":
      return <FilesPanel {...props} onAdded={onAdded} />;
    case "web":
      return (
        <WebPanel
          {...props}
          onAttach={(file, reference) => {
            if (onAttach(file) === false) return false;
            if (reference)
              draft.add({
                id: crypto.randomUUID(),
                label: reference.label,
                reference: reference.text,
              });
          }}
        />
      );
    case "terminal":
      return <terminal.TerminalPanel {...props} />;
    case "changes":
      return <ChangesPanel {...props} />;
  }
}
export function InlinePanel({
  task,
  panel,
  path,
  close,
}: {
  task: Task;
  panel: Panel;
  path: string;
  close: () => void;
}) {
  return (
    <Sheet
      label={panel === "devices" ? d.title : path}
      width={900}
      className="oc-inline-panel"
      onClose={close}
    >
      <div className="ph">
        {panel === "devices" ? (
          <>
            <Icon name="phone" />
            {d.title}
          </>
        ) : (
          <>
            <Icon name="file" />
            <PathLabel cwd={task.workDir} path={path} className="m" />
          </>
        )}
        <span className="sp" />
        <IconButton icon="x" label={t.close} onClick={close} />
      </div>
      <PanelBody {...{ task, panel, path }} onAdded={close} />
    </Sheet>
  );
}

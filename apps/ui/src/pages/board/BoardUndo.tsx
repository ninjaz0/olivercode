import type { Task } from "@olivercode/contracts";
import { IconButton } from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import { ChangesPanel } from "../../panels/ChangesPanel.tsx";
import { shared } from "../settings/text.ts";
import { t } from "./text.ts";

// Integration point for line 8. The board never issues undo/redo without its preview.
export interface BoardUndoProps {
  task: Task;
  turnId: string;
  mode: "undo" | "redo";
  onClose: () => void;
}
export function BoardUndo({ task, mode, onClose }: BoardUndoProps) {
  const label = t[mode];
  return (
    <Sheet label={label} width={720} onClose={onClose}>
      <div className="ph">
        <b>{label}</b>
        <span className="el">{task.title}</span>
        <span className="sp" />
        <IconButton icon="x" label={shared.cancel} onClick={onClose} />
      </div>
      <ChangesPanel task={task} />
    </Sheet>
  );
}

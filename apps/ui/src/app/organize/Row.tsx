import type { Organizer, Task } from "@olivercode/contracts";
import { TaskLink } from "../../pages/pr/shared.tsx";
import { direction } from "../../pages/task/direction.ts";
import { relativeLabel } from "../../pages/task/path.ts";
import { folderName } from "../list.ts";
import { agentName, TaskStatus, TaskTime } from "../shared.tsx";
import { text } from "../text.ts";
export function Row({
  task,
  fields,
  compact,
}: {
  task: Task;
  fields?: Organizer["row"];
  compact: boolean;
}) {
  const values = {
    title: (
      <bdi className="oc-row-title el" dir={direction(task.title)} title={task.title}>
        {relativeLabel(task.workDir, task.title || text.untitled)}
      </bdi>
    ),
    agent: <span className="k2 t12 el">{agentName(task.agentId)}</span>,
    time: <TaskTime task={task} />,
    status: <TaskStatus task={task} />,
    pull: <TaskLink id={task.taskId} small />,
    project: (
      <bdi className="k3 t12 el" title={task.projectDir}>
        {folderName(task.projectDir)}
      </bdi>
    ),
  };
  const ids: NonNullable<Organizer["row"]> = fields?.length ? fields : ["title", "status", "time"];
  const split = compact ? ids.length : Math.ceil(ids.length / 2);
  const line = (keys: typeof ids) => (
    <span className="f">
      {keys.map((key) => (
        <span key={key} style={{ display: "contents" }}>
          {values[key]}
        </span>
      ))}
    </span>
  );
  return (
    <span className="oc-lines">
      {line(ids.slice(0, split))}
      {ids.length > split && line(ids.slice(split))}
    </span>
  );
}

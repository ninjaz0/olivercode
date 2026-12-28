import { Icon, Waiting } from "../kit/basic.tsx";
import { visible } from "../pages/task/schema.ts";
import { agentIcon } from "./agents.ts";
import type { Batch } from "./batches.ts";
import { go, useRoute } from "./route.ts";
import { TaskTime } from "./shared.tsx";
import { text } from "./text.ts";
import "./batch.css";

export function BatchRow({
  batch,
  close,
  expand,
  expanded,
}: {
  batch: Batch;
  close?: () => void;
  expand?: () => void;
  expanded?: boolean;
}) {
  const route = useRoute();
  const { first, id, members, picking, finished, waiting } = batch;
  const selected = route.page === "batch" && route.batchId === id;
  const label = picking ? text.batchReady(finished) : text.batchProgress(finished, members.length);
  return (
    <>
      <button
        type="button"
        className={`row oc-batch-row${selected ? " on" : ""}${expand ? " foldable" : ""}`}
        aria-current={selected ? "page" : undefined}
        onClick={() => {
          close?.();
          go({ page: "batch", batchId: id });
        }}
        onKeyDown={(e) => {
          if (expand && e.key === (expanded ? "ArrowLeft" : "ArrowRight")) {
            e.preventDefault();
            expand();
          }
        }}
      >
        <span className="av">
          <Icon name={agentIcon(first.agentId)} />
          {members[1] && (
            <span>
              <Icon name={agentIcon(members[1].agentId)} size="xs" />
            </span>
          )}
        </span>
        <bdi className="b el" title={visible(first.title)}>
          {visible(first.title) || text.untitled}
        </bdi>
        <TaskTime task={first} />
        <span className="s">
          {waiting && <Waiting />}
          <span className={waiting ? "am el" : "k2 el"}>{label}</span>
        </span>
      </button>
      {expand && (
        <button
          type="button"
          className="oc-batch-toggle"
          onClick={expand}
          aria-expanded={expanded}
          aria-label={expanded ? text.batchCollapse : text.batchExpand}
        >
          <Icon name="cr" size="xs" />
        </button>
      )}
    </>
  );
}

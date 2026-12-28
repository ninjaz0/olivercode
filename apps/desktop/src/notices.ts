import type { NoticeKind } from "@olivercode/contracts";

interface Update {
  taskId: string;
  title: string;
  body: string;
  action: string;
  kind: NoticeKind;
}
// One outstanding batch per task. A stream of progress updates cannot postpone it forever.
export function noticeQueue(display: (update: Update) => void) {
  const queue = new Map<string, { latest: Update; timer: ReturnType<typeof setTimeout> }>();
  function cancel(id: string) {
    clearTimeout(queue.get(id)?.timer);
    queue.delete(id);
  }
  return {
    push(update: Update) {
      const id = update.taskId;
      const pending = queue.get(id);
      if (pending) {
        pending.latest = update;
        return;
      }
      const timer = setTimeout(() => {
        const item = queue.get(id);
        queue.delete(id);
        if (item) display(item.latest);
      }, 600);
      queue.set(id, { latest: update, timer });
    },
    cancel,
    clear() {
      for (const id of queue.keys()) cancel(id);
    },
  };
}

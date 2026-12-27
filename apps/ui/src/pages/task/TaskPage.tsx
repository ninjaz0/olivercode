import { useTaskDetail } from "../../app/store.ts";
import { Empty } from "../../kit/basic.tsx";

export default function TaskPage({ taskId }: { taskId: string }) {
  const detail = useTaskDetail(taskId);
  return (
    <main className="mid pn">
      <Empty>{detail ? `${detail.entries.length} 条记录，页面还没做` : "正在读"}</Empty>
    </main>
  );
}

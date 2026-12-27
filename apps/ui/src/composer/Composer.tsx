import { Empty } from "../kit/basic.tsx";

// The message box. Without `taskId` it starts a new task and also shows the folder.
export interface ComposerProps {
  taskId?: string;
  projectDir?: string;
  onProjectChange?: (projectDir: string | undefined) => void;
  initialText?: string;
  onStarted?: (taskId: string) => void;
}
export function Composer(_: ComposerProps) {
  return <Empty>输入框还没做</Empty>;
}

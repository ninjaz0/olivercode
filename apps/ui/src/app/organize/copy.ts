import { type ForgeLink, type Task, taskUrl } from "@olivercode/contracts";
import { useToast } from "../../kit/overlay.tsx";
import { useLinks } from "../../pages/pr/shared.tsx";
import { o } from "./text.ts";
export function pullUrl({ repo, number }: ForgeLink) {
  return `https://${repo.host}/${repo.owner}/${repo.name}/pull/${number}`;
}
export function useLinksMenu() {
  const links = useLinks();
  const toast = useToast();
  return {
    links,
    copy: async (
      task: Task,
      kind: "copyLink" | "copyPull" | "copyPath" | "copyId",
      selected?: ForgeLink,
    ) => {
      try {
        const { taskId } = task;
        const link =
          selected ??
          links.find((v) => v.taskId === taskId && v.state === "open") ??
          links.find((v) => v.taskId === taskId);
        const value =
          kind === "copyPath"
            ? task.workDir
            : kind === "copyId"
              ? taskId
              : kind === "copyLink"
                ? taskUrl(taskId)
                : link && pullUrl(link);
        if (!value) return toast(o.noPull);
        await navigator.clipboard.writeText(value);
        toast(o.copied);
      } catch {
        toast(o.copyFailed);
      }
    },
  };
}

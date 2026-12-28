import { credential, type Task, TaskSettings } from "@olivercode/contracts";
import { useCallback, useEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useStore } from "../../app/store.ts";
import { draftFor } from "../../composer/draft.ts";
import { useResource } from "../../diff/queries.ts";
import { Button, Icon } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import {
  type Destination,
  onRepository,
  openRepository,
  projectLink,
  remoteRepo,
  repoURL,
} from "./links.ts";
import { clean, Pending, Window } from "./shared.tsx";

export function LinkInDraft({ text, taskId }: { text: string; taskId?: string }) {
  const url = text
    .match(/https:\/\/[\w.-]+\/[\w-]+\/[\w.-]+\/(?:pull|tree)\/[^\s<>()\]，。！？]+/giu)
    ?.find((x) => projectLink(x));
  if (!url) return null;
  const d = projectLink(url);
  if (!d) return null;
  return (
    <div className="f oc-editing t12">
      <Icon name={d.branch ? "branch" : "merge"} size="s" />
      <span className="el sp">
        {d.repo.owner}/{d.repo.name} · {d.branch ?? `#${d.number}`}
      </span>
      <Button size="sm" onClick={() => openRepository(url, taskId)}>
        在软件内打开
      </Button>
    </div>
  );
}
type Download = (url: string, branch?: string) => boolean;
export function LinkDialog({ download }: { download: Download }) {
  const [link, set] = useState<Destination>();
  useEffect(() => onRepository(set), []);
  return link ? (
    <Resolve
      key={JSON.stringify(link)}
      link={link}
      download={download}
      close={() => set(undefined)}
    />
  ) : null;
}
function Resolve({
  link,
  download,
  close,
}: {
  link: Destination;
  download: Download;
  close: () => void;
}) {
  const client = useClient(),
    store = useStore();
  const toast = useToast();
  const url = repoURL(link.repo);
  const { number, branch } = link;
  const query = useResource(
    useCallback(
      async (signal: AbortSignal) => {
        const { tasks, projects } = store.get();
        const source = link.taskId ? tasks.get(link.taskId) : undefined;
        const choices = new Map<string, string | undefined>();
        if (source) choices.set(source.projectDir, source.taskId);
        for (const t of tasks.values())
          if (!t.sideOf && !t.folderMissing && !choices.has(t.projectDir))
            choices.set(t.projectDir, t.taskId);
        for (const p of projects.values())
          if (p.trusted && !p.missing && !choices.has(p.projectDir))
            choices.set(p.projectDir, undefined);
        for (const [dir, taskId] of choices) {
          if (signal.aborted) return null;
          const project = projects.get(dir);
          if (project && (!project.trusted || project.missing)) continue;
          try {
            const { remotes } = await client.git.remotes({ workDir: dir });
            for (const { name, url: source } of remotes) {
              const repo = remoteRepo(source);
              if (repo && repoURL(repo).toLowerCase() === url.toLowerCase())
                return { dir, taskId, remote: name };
            }
          } catch {
            /* An offline checkout need not prevent a different match. */
          }
        }
        return null;
      },
      [client, store, link.taskId, url],
    ),
  );
  const found = query.data;
  useEffect(() => {
    if (found && number) {
      close();
      go({ page: "pr", repo: link.repo, number, taskId: found.taskId });
    }
  }, [found, number, link.repo, close]);
  async function start() {
    if (!found || !branch) return;
    const draft = draftFor(client);
    await draft.ready;
    draft.patch({
      place: "copy",
      placeDir: found.dir,
      existingCopy: undefined,
      multi: undefined,
      base: { dir: found.dir, branch: `${found.remote}/${branch}`, remote: true },
    });
    close();
    go({ page: "new", projectDir: found.dir });
  }
  return (
    <Window
      title={branch ? "打开网上分支" : "打开合并请求"}
      close={close}
      confirm={found === null ? "下载项目" : found && branch ? "从这个分支开任务" : undefined}
      onConfirm={() => {
        if (found) void start();
        else if (download(url, branch)) close();
        else toast("请先完成当前下载");
      }}
    >
      <div className="path m">
        {url} · {branch ?? `#${number}`}
      </div>
      {found === undefined ? (
        <Pending retry={query.retry} />
      ) : found ? (
        <p className="m">{clean(found.dir)}</p>
      ) : (
        <>
          <p>本机没有找到匹配的已信任项目。</p>
          {number && (
            <Button
              onClick={() => {
                close();
                go({ page: "pr", repo: link.repo, number });
              }}
            >
              直接查看合并请求
            </Button>
          )}
        </>
      )}
    </Window>
  );
}

export function ReviewAddress({ task, close }: { task: Task; close: () => void }) {
  const { settings, update } = useSettings();
  const { shell } = useClient();
  const toast = useToast();
  const tasks = settings.taskSettings;
  const previous = tasks?.[task.taskId];
  const old = previous?.projectDir === task.projectDir ? previous.reviewUrl : undefined;
  const [value, set] = useState(old ?? "");
  const [busy, saving] = useState(false);
  const valid =
    !value || (!credential.test(value) && TaskSettings.shape.reviewUrl.safeParse(value).success);
  async function save() {
    saving(true);
    try {
      const patch = { ...previous, projectDir: task.projectDir, reviewUrl: value || undefined };
      await update({ taskSettings: { ...tasks, [task.taskId]: patch } });
      close();
    } catch {
      toast("保存失败，请重试");
      saving(false);
    }
  }
  return (
    <Window
      title="关联审查网址"
      close={close}
      busy={busy}
      confirm={old && !value ? "解除关联" : "保存"}
      disabled={!valid || value === old}
      onConfirm={() => void save()}
    >
      <input
        className="fld"
        aria-label="审查网址"
        placeholder="https://"
        value={value}
        onChange={(e) => set(e.target.value.trim())}
        autoComplete="off"
      />
      {!valid && <p className="am">请填写 HTTPS 地址，去掉账号、密码和访问密钥。</p>}
      {old && (
        <div className="f">
          <Button
            onClick={() => {
              if (!openRepository(old, task.taskId))
                void shell.openUrl({ url: old }).catch(() => toast("无法打开审查网址"));
              close();
            }}
          >
            打开已关联的网址
          </Button>
          <Button onClick={() => set("")}>清除</Button>
        </div>
      )}
    </Window>
  );
}

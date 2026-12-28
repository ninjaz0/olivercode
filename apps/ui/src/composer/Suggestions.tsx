import type { Task, Tool } from "@olivercode/contracts";
import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useClient } from "../app/client.tsx";
import { go } from "../app/route.ts";
import { toolIcon } from "../app/Search.tsx";
import { useApp } from "../app/store.ts";
import { chooseHost, useComputers } from "../computers/state.tsx";
import { badge, last } from "../computers/text.ts";
import { useResource } from "../diff/queries.ts";
import { Icon } from "../kit/basic.tsx";
import type { IconName } from "../kit/icons.ts";
import { lookupPulls, repoURL } from "../pages/git/links.ts";
import { matchesPull } from "../pages/pr/selection.ts";
import { useSkillMenu } from "../pages/settings/tools/SkillMenu.ts";
import { openContext } from "../pages/task/ContextSheet.tsx";
import { attachment, type DraftStore } from "./draft.ts";
import { localCommand } from "./local.ts";
import { agentIcon, baseName, triggerAt } from "./model.ts";
import { words } from "./text.ts";
import { useLocalCommand } from "./useLocalCommand.ts";

interface Item {
  id: string;
  name: string;
  info: string;
  icon: IconName;
  category?: Tool["manifest"]["category"];
  choose: () => void;
  skill?: (from: number, to: number) => void;
}
interface Args {
  draft: DraftStore;
  task?: Task;
  dir?: string;
  compact: boolean;
  clear: boolean;
  enabled: boolean;
  secret: () => void;
  plan?: () => void;
  side?: () => void;
  branch?: () => void;
  goal: boolean;
  input: RefObject<HTMLTextAreaElement | null>;
  context: (action: "compact" | "clear_context" | "disconnect") => void;
  logout?: () => void;
  models?: { id: string; name: string }[];
  dismiss: () => void;
}
export function useSuggestions({
  draft,
  task,
  dir,
  compact,
  clear,
  secret,
  plan,
  side,
  branch,
  goal,
  enabled,
  input,
  context,
  models,
  logout,
  dismiss,
}: Args) {
  const command = useLocalCommand({ task, draft, secret, plan, side, dismiss });
  const id = useId();
  const client = useClient();
  const { computers } = useComputers();
  const state = draft.get();
  const trigger =
    enabled && state.start === state.end ? triggerAt(state.text, state.start) : undefined;
  const symbol = trigger?.symbol,
    query = trigger?.query ?? "";
  const taskId = task?.taskId;
  const loadPulls = useCallback(() => lookupPulls(client, taskId, dir), [client, taskId, dir]);
  const pulls = useResource(symbol === "#" ? loadPulls : null);
  const skills = useSkillMenu(symbol, query, draft, dir, task);
  const projects = useApp((s) => (symbol === "@" ? s.projects : undefined));
  const tasks = useApp((s) => (symbol === "@" ? s.tasks : undefined));
  const [response, setResponse] = useState<{ items: Item[]; retry?: () => void }>();
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState<{ left: number; top?: number; bottom?: number }>();

  const match = useMemo(
    () => (text: string) => text.toLowerCase().includes(query.toLowerCase()),
    [query],
  );
  useEffect(() => {
    setActive(0);
    setResponse(undefined);
    if (!symbol) return;
    let live = true;
    async function load() {
      const items: Item[] = [];
      if (symbol === "/") {
        const { tools } = await client.tools.list({});
        for (const t of tools)
          if (match(t.manifest.name + t.manifest.description))
            items.push({
              id: `tool-${t.toolId}`,
              name: t.manifest.name,
              info: t.manifest.description,
              icon: toolIcon(t),
              category: t.manifest.category,
              choose: () => go({ page: "tools", toolId: t.toolId }),
            });
      } else if (symbol === "@" && dir) {
        const { paths } = await client.files.find({ projectDir: dir, query, limit: 8 });
        for (const path of paths)
          items.push({
            id: `file-${path}`,
            name: baseName(path),
            info: path,
            icon: "file",
            choose: () => draft.attach(attachment({ type: "file", path })),
          });
      }
      if (live) setResponse({ items });
    }
    function retry() {
      setResponse(undefined);
      void load().catch(() => {
        if (live) setResponse({ items: [], retry });
      });
    }
    retry();
    return () => {
      live = false;
    };
  }, [client, draft, symbol, match, query, dir]);
  const first = response?.items ?? [];
  const extra: Item[] = [];
  if (symbol === "#" && pulls.data) {
    const { repo, pulls: rows } = pulls.data;
    const matches = rows.filter((p) => matchesPull(p, query)).slice(0, 8);
    for (const p of matches) {
      const url = `${repoURL(repo)}/pull/${p.number}`;
      extra.push({
        id: `pr-${p.number}`,
        name: `#${p.number} ${p.title}`,
        info: p.headBranch,
        icon: "merge",
        choose: () => draft.insert(`${url} `),
      });
    }
    if (/^[1-9]\d*$/.test(query) && Number.isSafeInteger(Number(query))) {
      extra.push({
        id: "open-pull",
        name: `在软件内打开 #${query}`,
        info: `${repo.owner}/${repo.name}`,
        icon: "link",
        choose: () => go({ page: "pr", repo, number: Number(query), taskId }),
      });
    }
  }
  if (symbol === "@") {
    if (!task)
      for (const p of computers) {
        if (!match(p.name) && !match("电脑")) continue;
        extra.push({
          id: `host-${p.hostId}`,
          icon: "pc",
          name: badge(p),
          info: `派到这台电脑 · ${last(p)}`,
          choose: () => chooseHost(p.hostId),
        });
      }
    for (const project of projects?.values() ?? []) {
      const path = project.projectDir;
      if (
        !project.trusted ||
        project.missing ||
        path === task?.projectDir ||
        path === dir ||
        !match(path)
      )
        continue;
      extra.push({
        id: `project-${path}`,
        name: baseName(path),
        icon: "folder",
        info: `${words.referenceFolder} · ${path}`,
        choose: () =>
          draft.add({
            id: `project.${crypto.randomUUID()}`,
            label: baseName(path),
            reference: path,
          }),
      });
      if (extra.length === 5) break;
    }
    const folders = extra.length;
    if (query)
      for (const model of models ?? []) {
        if (!match(`${model.name} ${model.id}`)) continue;
        extra.push({
          id: `model-${model.id}`,
          name: model.name,
          icon: "msg",
          info: "提及模型，不切换 AI",
          choose: () => draft.insert(`@${model.name} `),
        });
        if (extra.length === folders + 4) break;
      }
    const taskLimit = extra.length + 5;
    for (const t of tasks?.values() ?? [])
      if (t.taskId !== task?.taskId && match(t.title)) {
        extra.push({
          id: `task-${t.taskId}`,
          name: t.title,
          icon: agentIcon(t.agentId),
          info: words.task,
          choose: () =>
            draft.add({ id: crypto.randomUUID(), label: t.title, reference: words.title(t.title) }),
        });
        if (extra.length === taskLimit) break;
      }
  } else if (symbol === "/") {
    if ((task?.secret || query) && match("私密填写 密钥 secret"))
      extra.push({ id: "secret", name: "私密填写", icon: "lock", info: "/secret", choose: secret });
    if (goal && match(`${words.goal} goal`))
      extra.push({
        id: "goal",
        name: words.goal,
        icon: "goal",
        info: words.goalHint,
        choose: () => draft.insert(`/${words.goal} `),
      });
    if (side && match(`${words.side} side btw`))
      extra.push({ id: "side", name: words.side, icon: "msg", info: words.sideHint, choose: side });
    if (plan && match(`${words.plan} plan`))
      extra.push({
        id: "plan",
        name: words.plan,
        icon: "list",
        info: words.planHint,
        choose: plan,
      });
    if (branch && match(`${words.branch} fork`))
      extra.push({
        id: "branch",
        name: words.branch,
        icon: "fork",
        info: words.branchHint,
        choose: branch,
      });
    if (logout && query && match("/logout 退出登录"))
      extra.push({
        id: "logout",
        name: "退出登录",
        icon: "term",
        info: "退出当前 AI 的账号",
        choose: logout,
      });
    if (task?.sessionId && clear && query && match("/restart 断开当前 AI 会话 重启会话"))
      extra.push({
        id: "restart",
        name: "断开当前 AI 会话",
        icon: "reload",
        info: "下次发送时重新连接并交接",
        choose: () => context("disconnect"),
      });
    for (const c of task?.commands ?? []) {
      if (/^(?:\$|\/?skill:)/i.test(c.name)) continue;
      const name = `/${c.name.replace(/^\//, "")}`;
      if (/^\/(?:secret|goal|目标|clear|context|side|btw|plan|fork|logout|restart)$/i.test(name))
        continue;
      if (match(name + c.description))
        extra.push({
          id: `command-${name}`,
          name,
          info: c.description,
          icon: "term",
          choose: () => draft.insert(`${name} `),
        });
    }
    if (task && match(`${words.context} context`))
      extra.unshift({
        id: "context",
        name: words.context,
        icon: "box",
        info: "/context",
        choose: () => openContext(task.taskId),
      });
    if (task && compact && match(words.compact))
      extra.push({
        id: "compact",
        name: words.compact,
        info: words.compactHint,
        icon: "box",
        choose: () => context("compact"),
      });
    if (task && clear && (match(words.clear) || match("/clear")))
      extra.push({
        id: "reset",
        name: words.clear,
        info: words.clearHint,
        icon: "reload",
        choose: () => context("clear_context"),
      });
  }
  const items: Item[] = [
    ...(query ? skills.items : []),
    ...first.slice(0, extra.length && !query ? Math.max(4, 8 - extra.length) : 8),
    ...(!query ? skills.items : []),
    ...extra,
  ].slice(0, 24);
  if (symbol === "/" && query.toLowerCase() === "clear" && clear) {
    const reset = extra.find((item) => item.id === "reset");
    if (reset) items.splice(0, items.length, reset);
  }
  const builtin = symbol === "/" && !state.editing && localCommand(state.text);
  if (builtin && query) {
    const exact = extra.find(
      (x) => x.id === (builtin.action === "fork" ? "branch" : builtin.action),
    );
    if (exact) items.splice(0, items.length, { ...exact, choose: command });
    else items.length = 0;
  }
  const loadingPulls = symbol === "#" && pulls.data === undefined && !pulls.error;
  const index = Math.min(active, items.length - 1);
  const open = !!trigger;
  useLayoutEffect(() => {
    if (open && index >= 0)
      document.getElementById(id + index)?.scrollIntoView({ block: "nearest" });
  }, [id, index, open]);
  useLayoutEffect(() => {
    if (!open) return;
    const wrapper = input.current?.closest(".comp");
    if (!wrapper) return;
    const update = () => {
      const b = wrapper.getBoundingClientRect();
      const up = b.top > 330;
      setPosition({
        left: Math.max(8, Math.min(b.left, innerWidth - 388)),
        bottom: up ? innerHeight - b.top + 6 : undefined,
        top: up ? undefined : b.bottom + 6,
      });
    };
    update();
    const resize = new ResizeObserver(update);
    resize.observe(wrapper);
    window.addEventListener("resize", update);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [open, input]);
  function pick(i: number) {
    const item = items[i];
    if (!trigger || !item) return;
    if (item.choose === command) {
      command();
      return;
    }
    dismiss();
    if (item.skill) {
      item.skill(trigger.from, trigger.to);
      return;
    }
    draft.insert("", trigger.from, trigger.to);
    item.choose();
  }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open) return false;
    if (e.key === "Escape") dismiss();
    else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && items.length)
      setActive((index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
    else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && items.length) pick(index);
    else if (e.key !== "Enter" || (response && !skills.loading)) return false;
    e.stopPropagation();
    e.preventDefault();
    return true;
  }
  return {
    onKey,
    command,
    open,
    activeId: open && index >= 0 ? id + index : undefined,
    body:
      open &&
      position &&
      createPortal(
        <div className="ly">
          <div className="pop oc-suggestions oc-tools" style={position}>
            {(!response || loadingPulls || (skills.loading && !items.length)) && (
              <div className="lab">{words.loading}</div>
            )}
            {items.map((item, i) => (
              <button
                type="button"
                key={item.id}
                id={id + i}
                aria-pressed={i === index}
                className={i === index ? "mi hot" : "mi"}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(i)}
              >
                {item.category ? (
                  <span className={`oc-${item.category}`}>
                    <Icon name={item.icon} />
                  </span>
                ) : (
                  <Icon name={item.icon} />
                )}
                <b className="el">{item.name}</b>
                <span className="k3 t12 el">{item.info}</span>
              </button>
            ))}
            {symbol === "#" && !!pulls.error && (
              <button type="button" className="mi" onClick={pulls.retry}>
                无法读取合并请求，请核对仓库和账号后重试
              </button>
            )}
            {response &&
              !loadingPulls &&
              !pulls.error &&
              !skills.loading &&
              !items.length &&
              !response.retry && <div className="lab">{words.noMatch}</div>}
            {response?.retry && (
              <button
                type="button"
                className="mi"
                onMouseDown={(e) => e.preventDefault()}
                onClick={response.retry}
              >
                <Icon name="reload" />
                {words.readError}
              </button>
            )}
          </div>
        </div>,
        document.querySelector(".win") ?? document.body,
      ),
  };
}

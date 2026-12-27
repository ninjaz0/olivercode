import type {
  AppClient,
  ConfigOption,
  PermissionMode,
  Settings,
  Usage,
} from "@olivercode/contracts";
import {
  type DragEvent,
  type KeyboardEvent,
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { agentName } from "../app/agents.ts";
import { useClient } from "../app/client.tsx";
import { currentRoute, go } from "../app/route.ts";
import { useSettings } from "../app/settings.tsx";
import { useApp } from "../app/store.ts";
import { Button, Icon, IconButton, Key, Spinner } from "../kit/basic.tsx";
import { cx } from "../kit/cx.ts";
import { type Anchor, anchorOf, hasLayer, Popover, Sheet, useToast } from "../kit/overlay.tsx";
import { PathLabel } from "../pages/task/PathLabel.tsx";
import { textAnswer } from "../pages/task/schema.ts";
import { useAction } from "./actions.ts";
import { droppedPart, imagePart, pathPart } from "./attachments.ts";
import { AgentChoices, ContextChoices, PermissionChoices, usable } from "./Choices.tsx";
import { draftFor, message } from "./draft.ts";
import {
  agentIcon,
  baseName,
  isComposing,
  issue,
  mockScene,
  once,
  selected,
  validSettings,
} from "./model.ts";
import { useSuggestions } from "./Suggestions.tsx";
import { permissions, placeholder, words } from "./text.ts";
import "./composer.css";

export interface ComposerProps {
  taskId?: string;
  projectDir?: string;
  onProjectChange?: (projectDir: string | undefined) => void;
  initialText?: string;
  onStarted?: (taskId: string) => void;
  agentId?: string;
  onAgentChange?: (id: string) => void;
}
type Menu = "agent" | "permission" | "folder" | "add" | "context";
const menuLabels = {
  agent: words.agent,
  permission: words.permission,
  folder: words.pick,
  add: words.add,
  context: words.context,
};
const widths = { agent: 460, permission: 286, folder: 300, add: 242, context: 250 };
function modelLabel(options: ConfigOption[], settings: Settings, agentId: string) {
  const get = (category: string) => {
    const o = options.find((o) => o.category === category);
    return o?.type === "select" ? selected(o, settings)?.name : undefined;
  };
  const bools = options.filter((o) => o.type === "boolean" && (settings[o.id] ?? o.currentValue));
  return {
    name: get("model") ?? agentName(agentId),
    extra: [get("thought_level"), ...bools.map((o) => o.name)].filter(Boolean).join("，"),
  };
}
export function TrustFolder({
  dir,
  confirm,
  close,
  pending,
}: {
  dir: string;
  confirm: () => void;
  close: () => void;
  pending: boolean;
}) {
  return (
    <Sheet label={words.trust} onClose={close}>
      <span className="av lg">
        <Icon name="shield" size="l" />
      </span>
      <h3>{words.trust}</h3>
      <p>{words.trustBody}</p>
      <div className="path m oc-path">{dir}</div>
      <div className="bs">
        <Button disabled={pending} onClick={close}>
          {words.cancel}
        </Button>
        <Button kind="primary" disabled={pending} onClick={confirm}>
          {pending && <Spinner />}
          {words.trustYes}
        </Button>
      </div>
    </Sheet>
  );
}
export async function trust(client: AppClient, projectDir: string) {
  await issue(client.engine, { type: "trust", projectDir });
}
function TaskComposer({
  taskId,
  projectDir,
  onProjectChange,
  initialText,
  onStarted,
  agentId: requestedAgent,
  onAgentChange,
}: ComposerProps) {
  const client = useClient(),
    toast = useToast();
  const { settings } = useSettings();
  const { engine } = client;
  const task = useApp((s) => (taskId ? s.tasks.get(taskId) : undefined));
  const agents = useApp((s) => s.agents);
  const draft = draftFor(client, taskId);
  const state = useSyncExternalStore(draft.subscribe, draft.get);
  const [menu, setMenu] = useState<{ type: Menu; anchor: Anchor }>();
  const [localDir, setLocalDir] = useState(projectDir);
  const dir = task?.projectDir ?? (onProjectChange ? projectDir : localDir);
  const projects = useApp((s) => (menu?.type === "folder" ? s.projects : undefined));
  const queue = useApp((s) => (taskId ? s.details.get(taskId)?.queue : undefined));
  const usage = useApp<Usage | undefined>((s) =>
    taskId
      ? s.details.get(taskId)?.turns.findLast((t) => t.turnId === task?.turnId)?.usage
      : undefined,
  );
  const request = useApp((s) => {
    if (!task || !["awaiting_answer", "awaiting_approval"].includes(task.state)) return;
    const e = s.details
      .get(task.taskId)
      ?.entries.find(
        (x) =>
          (x.kind === "approval" && x.approval.status === "pending") ||
          (x.kind === "question" && x.question.status === "pending"),
      );
    if (e?.kind === "approval" || e?.kind === "question") return e;
  });
  const [composing, setComposing] = useState(false);
  const ime = useRef(false);
  const [suggest, setSuggest] = useState(false);
  const [reading, setReading] = useState(0);
  const [drag, setDrag] = useState(false);
  const [confirm, setConfirm] = useState<{ dir: string; background: boolean }>();
  const input = useRef<HTMLTextAreaElement>(null);
  const folderButton = useRef<HTMLButtonElement>(null);

  const agentButton = useRef<HTMLButtonElement>(null),
    permissionButton = useRef<HTMLButtonElement>(null);
  const { run, pending } = useAction();
  const available = Array.from(agents.values()).filter((a) => usable(a.status));
  const preferred = task?.agentId ?? requestedAgent ?? state.agentId ?? settings.newTask.agentId;
  const agent = task
    ? agents.get(task.agentId)
    : (available.find((a) => a.status.agentId === preferred) ?? available[0]);
  const agentId = task?.agentId ?? agent?.status.agentId;
  const options = task?.configOptions ?? agent?.status.configOptions ?? [];
  const config =
    task?.settings ??
    validSettings(options, {
      ...(agentId === settings.newTask.agentId ? settings.newTask.options : {}),
      ...state.settings,
    });
  const model = options.find((o) => o.category === "model" && o.type === "select");
  if (
    !task &&
    model &&
    settings.newTask.agentId === agentId &&
    settings.newTask.modelId &&
    !config[model.id]
  )
    Object.assign(config, validSettings(options, { [model.id]: settings.newTask.modelId }));
  const label = agentId ? modelLabel(options, config, agentId) : undefined;
  const caps = agent?.status.capabilities;
  const mode = task?.permission ?? state.permission ?? settings.newTask.permission;
  const permission = mode === "auto" && !caps?.autoReview ? "ask" : mode;
  const ready = !!message(state).text;
  const isNew = !taskId;
  const running = task?.state === "running";
  const locked = !!taskId && (!task || task.box === "archived");
  const approval = request?.kind === "approval" ? request.approval : undefined;
  const deny = approval?.options.find((o) => o.kind === "reject_once");
  const question = request?.kind === "question" ? request.question : undefined;
  const ph = state.editing ? words.edit : placeholder(task?.state, approval?.detailsMissing);
  const submitLabel = state.editing ? words.save : deny ? words.denyAndSend : words.send;
  const inactive =
    !!task && !["running", "queued", "awaiting_approval", "awaiting_answer"].includes(task.state);
  const scene = isNew || taskId === "done" ? mockScene(client) : undefined;
  const close = () => setMenu(undefined);
  function chooseDir(path?: string) {
    setLocalDir(path);
    onProjectChange?.(path);
    close();
  }
  function popup(type: Menu, button: HTMLElement) {
    setSuggest(false);
    setMenu({ type, anchor: anchorOf(button) });
  }
  function context(action: "compact" | "clear_context") {
    close();
    if (taskId) void run(() => issue(engine, { type: action, taskId }));
  }
  const suggestions = useSuggestions({
    input,
    task,
    dir,
    draft,
    context,
    enabled: suggest && !menu && !composing,
    compact: !!caps?.compact && inactive,
    clear: inactive,
    dismiss: () => setSuggest(false),
  });
  useLayoutEffect(() => {
    const focus = () => {
      const { start, end, direction, scroll, text } = draft.get();
      requestAnimationFrame(() => {
        const el = input.current;
        if (!el || hasLayer() || text !== el.value) return;
        el.focus({ preventScroll: true });
        el.setSelectionRange(start, end, direction);
        el.scrollTop = scroll;
      });
    };
    return draft.connect(focus);
  }, [draft]);
  useLayoutEffect(() => {
    if (initialText) draft.seed(currentRoute(), initialText);
    const el = input.current,
      d = draft.get();
    if (el) {
      el.setSelectionRange(d.start, d.end, d.direction);
      el.scrollTop = d.scroll;
    }
    if (scene === "slash" && isNew) {
      setSuggest(true);
      draft.requestFocus();
    }
  }, [draft, initialText, scene, isNew]);
  useEffect(() => {
    const button =
      scene === "popperm"
        ? permissionButton.current
        : scene === "popmod" || scene === "popai"
          ? agentButton.current
          : null;
    if (button)
      setMenu({ type: scene === "popperm" ? "permission" : "agent", anchor: anchorOf(button) });
  }, [scene]);
  useEffect(() => {
    if (state.editing && queue && !queue.some((m) => m.queueId === state.editing)) {
      draft.detachEdit();
      toast(words.savedElsewhere);
    }
  }, [draft, state.editing, queue, toast]);
  function stash() {
    close();
    if (!state.text && !state.parts.length && !state.stack.length) return toast(words.noDraft);
    if (state.text || state.parts.length) toast(words.stashed);
    draft.stash();
  }
  useEffect(() => {
    function shortcut(e: globalThis.KeyboardEvent) {
      if (hasLayer() || ime.current || isComposing(e) || e.defaultPrevented || e.repeat) return;
      if (
        e.target instanceof HTMLElement &&
        e.target !== input.current &&
        e.target.closest("input,textarea,select,.oc-detail,[contenteditable]")
      )
        return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        stash();
      } else if (e.altKey && e.key === "ArrowUp") {
        const last = queue?.at(-1);
        if (last) {
          e.preventDefault();
          draft.edit(last);
        }
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });
  async function pick(kind: "file" | "folder") {
    const paths =
      kind === "file"
        ? (await client.shell.pickFiles({ multiple: true })).paths
        : [(await client.shell.pickFolder({})).path];
    const parts = paths.flatMap((p) => (p ? [pathPart(p)] : []));
    if (parts.length) draft.add(...parts);
  }
  async function receive(files: File[], source: "paste" | "drop") {
    setReading((n) => n + 1);
    try {
      let problem: string | undefined;
      for (const file of files) {
        try {
          const part =
            source === "drop"
              ? await droppedPart(file, client.shell, settings.shrinkImages)
              : await imagePart(file, settings.shrinkImages);
          if (part) draft.add(part);
          else problem = words.chooseAgain;
        } catch {
          problem = words.attachmentError;
        }
      }
      if (problem) toast(problem);
    } finally {
      setReading((n) => n - 1);
    }
  }
  function dropped(e: DragEvent) {
    e.preventDefault();
    setDrag(false);
    if (e.dataTransfer.files.length) void receive([...e.dataTransfer.files], "drop");
    else toast(words.chooseAgain);
  }
  function chooseAgent(id: string) {
    if (taskId) {
      if (id !== agentId)
        void run(() => issue(engine, { type: "switch_agent", taskId, agentId: id }));
    } else {
      draft.patch({
        agentId: id,
        settings: {},
        permission:
          mode === "auto" && !agents.get(id)?.status.capabilities.autoReview ? "ask" : mode,
      });
      onAgentChange?.(id);
    }
  }
  function select(o: ConfigOption, value: string | boolean) {
    if (taskId)
      void run(() => issue(engine, { type: "set_config", taskId, settings: { [o.id]: value } }));
    else draft.patch({ settings: { ...config, [o.id]: value } });
  }
  function permit(next: PermissionMode) {
    close();
    if (taskId) void run(() => issue(engine, { type: "set_permission", taskId, permission: next }));
    else draft.patch({ permission: next });
  }
  async function send(background: boolean, trustedDir?: string) {
    if (locked || !ready || reading || ime.current || pending) return;
    if (!agentId) return toast(words.empty);
    if (isNew && !trustedDir && !dir && onProjectChange && folderButton.current) {
      popup("folder", folderButton.current);
      return;
    }
    const original = draft.get();
    const { text, attachments } = message(original);
    if (!text) return;
    if (caps && attachments.some((a) => a.type === "image") && !caps.image)
      return toast(words.unsupportedImage);
    if (caps && attachments.some((a) => a.type === "file") && !caps.file)
      return toast(words.unsupportedFile);
    const source = currentRoute();
    setSuggest(false);
    await run(async () => {
      if (taskId && task) {
        if (original.editing) {
          await issue(engine, {
            type: "edit_queued",
            taskId,
            queueId: original.editing,
            text,
            attachments,
          });
        } else if (approval || question) {
          const requestId = approval?.requestId ?? question?.requestId;
          if (!requestId || (approval && !deny)) {
            toast(words.waiting);
            return;
          }
          await once(engine, JSON.stringify([taskId, requestId]), async () => {
            const answer = question && !attachments.length ? textAnswer(question, text) : undefined;
            if (answer) await issue(engine, { type: "answer", taskId, requestId, answer });
            else {
              if (approval && deny)
                await issue(engine, {
                  type: "approve",
                  taskId,
                  requestId,
                  optionId: deny.optionId,
                });
              await issue(engine, {
                type: "enqueue",
                taskId,
                queueId: crypto.randomUUID(),
                when: "next_step",
                text,
                attachments,
              });
              if (question) toast(words.queuedAnswer);
            }
            draft.sent(original);
            if (source === currentRoute()) draft.requestFocus();
          });
          return;
        } else if (task.state === "awaiting_answer" || task.state === "awaiting_approval") {
          toast(words.waiting);
          return;
        } else if (running || task.state === "queued") {
          await issue(engine, {
            type: "enqueue",
            taskId,
            queueId: crypto.randomUUID(),
            when: task.state === "running" ? settings.followUp : "next_step",
            text,
            attachments,
          });
        } else await issue(engine, { type: "send", taskId, text, attachments });
        draft.sent(original);
        if (source === currentRoute()) draft.requestFocus();
        return;
      }
      let folder = trustedDir ?? dir;
      if (!folder) {
        folder = (await client.files.makeScratch({ name: Array.from(text).slice(0, 32).join("") }))
          .projectDir;
        await trust(client, folder);
      } else if (trustedDir) {
        await trust(client, folder);
        setConfirm(undefined);
      } else {
        const p = await engine.request({ type: "project", projectDir: folder });
        if (p.type !== "project") throw new Error("invalid_response");
        if (!p.trusted) {
          setConfirm({ dir: folder, background });
          return;
        }
      }
      const id = crypto.randomUUID();
      const modelId = model?.type === "select" ? selected(model, config)?.value : undefined;
      await issue(engine, {
        type: "create",
        taskId: id,
        agentId,
        projectDir: folder,
        text,
        attachments,
        settings: config,
        permission,
        modelId,
      });
      draft.sent(original);
      if (background || currentRoute() !== source)
        toast({
          text: words.background,
          action: { label: words.redirect, run: () => go({ page: "task", taskId: id }) },
        });
      else if (onStarted) onStarted(id);
      else go({ page: "task", taskId: id });
    }, words.failed);
  }
  function key(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (ime.current || isComposing(e.nativeEvent)) {
      e.stopPropagation();
      return;
    }
    if (suggestions.onKey(e)) return;
    if (e.key === "Escape" && state.editing) {
      e.preventDefault();
      e.stopPropagation();
      draft.cancelEdit();
      return;
    }
    if (e.key !== "Enter" || e.shiftKey || e.altKey) return;
    const mod = e.metaKey || e.ctrlKey;
    if (!mod && settings.sendKey !== "enter") return;
    e.preventDefault();
    e.stopPropagation();
    void send(isNew && mod && settings.sendKey === "enter");
  }
  function insert(symbol: string) {
    close();
    const prefix = state.start && !/\s$/.test(state.text.slice(0, state.start)) ? " " : "";
    draft.insert(prefix + symbol);
    setSuggest(true);
  }
  const showStop = running && !ready;
  return (
    <>
      <fieldset
        aria-label={ph}
        className={cx("comp oc-composer", isNew && "big", drag && "oc-drag")}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            setDrag(true);
          }
        }}
        onDragLeave={(e) => {
          if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
            setDrag(false);
        }}
        onDrop={dropped}
      >
        {drag && <div className="oc-drop">{words.drop}</div>}
        {state.editing && (
          <div className="f oc-editing">
            <Icon name="pen" size="s" />
            {words.edit}
            <span className="sp" />
            <Button size="sm" onClick={() => draft.cancelEdit()}>
              {words.cancel}
            </Button>
          </div>
        )}
        {(!!state.parts.length || !!reading) && (
          <div className="atts">
            {state.parts.map((p) => (
              <span key={p.id} className="att" title={"reference" in p ? p.reference : p.label}>
                <Icon
                  size="s"
                  name={"reference" in p ? "msg" : p.file.type === "image" ? "img" : "file"}
                />
                {"file" in p && p.file.type === "file" ? (
                  <PathLabel path={p.file.path} cwd={task?.workDir ?? dir ?? undefined} />
                ) : (
                  <span className="el">{p.label}</span>
                )}
                <IconButton
                  icon="x"
                  size="sm"
                  label={`${words.remove} ${p.label}`}
                  onClick={() => draft.patch({ parts: state.parts.filter((x) => x !== p) })}
                />
              </span>
            ))}
            {!!reading && <Spinner />}
          </div>
        )}
        <textarea
          ref={input}
          aria-label={ph}
          placeholder={ph}
          value={state.text}
          aria-activedescendant={suggestions.activeId}
          onCompositionStart={() => {
            ime.current = true;
            setComposing(true);
          }}
          onCompositionEnd={() => {
            ime.current = false;
            setComposing(false);
          }}
          onKeyDown={key}
          onBlur={() => setSuggest(false)}
          onSelect={(e) => draft.select(e.currentTarget)}
          onScroll={(e) => draft.select(e.currentTarget)}
          onChange={(e) => {
            draft.patch({ text: e.currentTarget.value });
            draft.select(e.currentTarget);
            setSuggest(true);
          }}
          onPaste={(e) => {
            const images = Array.from(e.clipboardData.files).filter((f) =>
              f.type.startsWith("image/"),
            );
            if (images.length) {
              e.preventDefault();
              void receive(images, "paste");
            }
          }}
        />
        <div className="f oc-toolbar">
          {isNew && (
            <button
              type="button"
              className="pl g"
              ref={folderButton}
              title={dir ?? words.pick}
              aria-expanded={menu?.type === "folder"}
              onClick={(e) => popup("folder", e.currentTarget)}
            >
              <Icon name="folder" size="s" />
              <b className="el">{dir ? baseName(dir) : words.pick}</b>
              <Icon name="cd" size="xs" />
            </button>
          )}
          <button
            type="button"
            aria-label={words.add}
            title={words.add}
            className="pl"
            aria-expanded={menu?.type === "add"}
            onClick={(e) => popup("add", e.currentTarget)}
          >
            <Icon name="plus" />
          </button>
          <button
            ref={agentButton}
            type="button"
            className="pl oc-model"
            title={words.agent}
            aria-expanded={menu?.type === "agent"}
            onClick={(e) => popup("agent", e.currentTarget)}
          >
            <Icon name={agentIcon(agentId ?? "")} size="s" />
            <span className="el">{label?.name ?? words.empty}</span>
            {label?.extra && <span className="k3 el">{label.extra}</span>}
            <Icon name="cd" size="xs" />
          </button>
          <button
            ref={permissionButton}
            type="button"
            className="pl"
            title={words.permission}
            aria-expanded={menu?.type === "permission"}
            onClick={(e) => popup("permission", e.currentTarget)}
          >
            <Icon name="shield" size="s" />
            {permissions[permission][0]}
            <Icon name="cd" size="xs" />
          </button>
          <span className="sp" />
          {state.stack.length > 0 && (
            <button type="button" className="pl t12" onClick={() => draft.restore()}>
              <Icon name="box" size="s" />
              {words.restore} {state.stack.length}
            </button>
          )}
          {usage && usage.size > 0 && (
            <button
              type="button"
              className="pl k3 n t12"
              aria-expanded={menu?.type === "context"}
              onClick={(e) => popup("context", e.currentTarget)}
            >
              {words.context} {Math.round((100 * usage.used) / usage.size)}%
            </button>
          )}
          {deny && !state.editing && ready && <span className="k2 t12">{words.denyAndSend}</span>}
          {showStop && taskId ? (
            <button
              type="button"
              className="send x"
              aria-label={words.stop}
              title={words.stop}
              disabled={pending}
              onClick={() => void run(() => issue(engine, { type: "stop", taskId }))}
            >
              {pending ? <Spinner /> : <Icon name="stop" />}
            </button>
          ) : (
            <button
              type="button"
              className="send"
              disabled={locked || !ready || pending || !!reading || composing || !agentId}
              aria-label={submitLabel}
              title={submitLabel}
              onClick={() => void send(false)}
            >
              {pending ? <Spinner /> : <Icon name={state.editing ? "check" : "up"} />}
            </button>
          )}
        </div>
      </fieldset>
      {suggestions.body}
      {menu && (
        <Popover
          anchor={menu.anchor}
          width={menu.type === "agent" && !options.length ? 214 : widths[menu.type]}
          label={menuLabels[menu.type]}
          onClose={close}
        >
          <fieldset disabled={pending} className="oc-choices">
            {menu.type === "agent" && (
              <AgentChoices
                agentId={agentId}
                options={options}
                settings={config}
                mode={settings.quotaDisplay}
                onAgent={chooseAgent}
                onChange={select}
                close={close}
              />
            )}
            {menu.type === "permission" && (
              <PermissionChoices auto={!!caps?.autoReview} value={permission} onChange={permit} />
            )}
            {menu.type === "context" && usage && (
              <ContextChoices
                used={usage.used}
                size={usage.size}
                compact={!!caps?.compact}
                inactive={inactive}
                onChange={context}
              />
            )}
            {menu.type === "folder" && (
              <>
                <div className="lab">{words.recent}</div>
                {Array.from(projects?.values() ?? [])
                  .filter((p) => !p.missing)
                  .sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0))
                  .slice(0, 8)
                  .map((p) => (
                    <button
                      type="button"
                      key={p.projectDir}
                      className="mi"
                      title={p.projectDir}
                      onClick={() => chooseDir(p.projectDir)}
                    >
                      <Icon name="folder" />
                      <span className="el">{baseName(p.projectDir)}</span>
                      <span className="sp" />
                      {dir === p.projectDir && <Icon name="check" />}
                    </button>
                  ))}
                <div className="sep" />
                <button
                  type="button"
                  className="mi"
                  onClick={() =>
                    void run(async () => {
                      const { path } = await client.shell.pickFolder({});
                      if (path) chooseDir(path);
                    })
                  }
                >
                  <Icon name="plus" />
                  {words.choose}
                </button>
                <button type="button" className="mi" onClick={() => chooseDir()}>
                  <Icon name="msg" />
                  {words.scratch}
                </button>
              </>
            )}
            {menu.type === "add" && (
              <>
                <button
                  type="button"
                  className="mi"
                  onClick={() => {
                    close();
                    void run(() => pick("file"), words.attachmentError);
                  }}
                >
                  <Icon name="img" />
                  {words.files}
                </button>
                <button
                  type="button"
                  className="mi"
                  onClick={() => {
                    close();
                    void run(() => pick("folder"), words.attachmentError);
                  }}
                >
                  <Icon name="folder" />
                  {words.folder}
                </button>
                <button type="button" className="mi" onClick={() => insert("@")}>
                  <Icon name="at" />
                  {words.mention}
                </button>
                <button type="button" className="mi" onClick={() => insert("/")}>
                  <Icon name="spark" />
                  {words.slash}
                </button>
                <div className="sep" />
                <button type="button" className="mi" onClick={stash}>
                  <Icon name="box" />
                  {words.stash}
                  <span className="v">
                    <Key>
                      {document.querySelector(".win")?.getAttribute("data-os") === "mac"
                        ? "⌘"
                        : "Ctrl"}{" "}
                      S
                    </Key>
                  </span>
                </button>
              </>
            )}
          </fieldset>
        </Popover>
      )}
      {confirm && (
        <TrustFolder
          dir={confirm.dir}
          pending={pending}
          close={() => {
            if (!pending) setConfirm(undefined);
          }}
          confirm={() => void send(confirm.background, confirm.dir)}
        />
      )}
    </>
  );
}
export const Composer = memo(function Composer(props: ComposerProps) {
  return <TaskComposer key={props.taskId} {...props} />;
});

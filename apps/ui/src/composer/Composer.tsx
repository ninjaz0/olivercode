import type { AppClient, ConfigOption, PermissionMode, Settings } from "@olivercode/contracts";
import {
  cleanPrompt,
  effectiveSettings,
  gitPreferences,
  limitPermission,
  projectKey,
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
import { afterSend } from "../app/organize/Behavior.tsx";
import { inheritReminder } from "../app/organize/move.ts";
import { o as organizerText } from "../app/organize/text.ts";
import { owner } from "../app/ownership.ts";
import { useCopyPrompt } from "../app/prompts.ts";
import { currentRoute, go } from "../app/route.ts";
import { useSettings } from "../app/settings.tsx";
import { menuKeys } from "../app/shared.tsx";
import { useApp, useStore } from "../app/store.ts";
import { branch } from "../app/taskActions.ts";
import { flow } from "../app/workflows.ts";
import { Capture } from "../capture/Capture.tsx";
import { Button, Icon, IconButton, Key, Spinner } from "../kit/basic.tsx";
import { cx } from "../kit/cx.ts";
import { type Anchor, anchorOf, hasLayer, Popover, Sheet, useToast } from "../kit/overlay.tsx";
import { useCopyStart } from "../pages/git/CopyStart.tsx";
import { ProjectActions } from "../pages/git/Projects.tsx";
import { LinkInDraft } from "../pages/git/RepoLinks.tsx";
import { startOnline } from "../pages/git/start.ts";
import { loginsFor } from "../pages/settings/ai/login.ts";
import { direction } from "../pages/task/direction.ts";
import { PathLabel } from "../pages/task/PathLabel.tsx";
import { QuotePart } from "../pages/task/QuotePart.tsx";
import { aliasesFor, taskOwner } from "../pages/task/SecretAliases.ts";
import { useSecretPaste } from "../pages/task/SecretPasteGuard.tsx";
import { textAnswer } from "../pages/task/schema.ts";
import { ComposerUsage } from "../pages/usage/Extra.tsx";
import { configShortcut } from "../shortcuts/config.ts";
import { formatShortcuts } from "../shortcuts/table.ts";
import { useKeys } from "../shortcuts/useKeys.ts";
import { useAction } from "./actions.ts";
import { droppedPart, imagePart, pathPart } from "./attachments.ts";
import { AgentChoices, ContextChoices, PermissionChoices, usable } from "./Choices.tsx";
import { deliveryLabel, intention } from "./delivery.ts";
import type { Part } from "./draft.ts";
import { copyChoice, draftFor, linkText, marker, message } from "./draft.ts";
import { Formatting } from "./Formatting.tsx";
import { applyEdit, continueLine, type Format, formatText } from "./format.ts";
import { History } from "./History.tsx";
import { useHold } from "./hold.ts";
import { copyOptions, copyReason, goalText, launchBatch, participant, variant } from "./launch.ts";
import { imageLimit, materialize, pasted, problem, shouldAttach, tooLong } from "./limits.ts";
import { agentIcon, baseName, isComposing, issue, once, selected, validSettings } from "./model.ts";
import { useNextPrompt } from "./nextPrompt.ts";
import { Stash } from "./Stash.tsx";
import { useSuggestions } from "./Suggestions.tsx";
import { prepare } from "./save.ts";
import { Thumbnail } from "./Thumbnail.tsx";
import { draftWarning, errorText, lostImage, permissions, placeholder, words } from "./text.ts";
import { useVoice } from "./Voice.tsx";
import "./composer.css";

export interface ComposerProps {
  groupId?: string;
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
  groupId,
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
  const store = useStore();
  const { settings, update, permissionCeiling } = useSettings();
  const keys = useKeys();
  const { engine } = client;
  const task = useApp((s) => (taskId ? s.tasks.get(taskId) : undefined));
  const agents = useApp((s) => s.agents);
  const draft = draftFor(client, taskId, false, groupId);
  const copyLink = useCopyPrompt();
  const state = useSyncExternalStore(draft.subscribe, draft.get);
  const [menu, setMenu] = useState<{ type: Menu; anchor: Anchor }>();
  const [localDir, setLocalDir] = useState(projectDir);
  const dir = task?.projectDir ?? (onProjectChange ? projectDir : localDir);
  const projects = useApp((s) => (menu?.type === "folder" ? s.projects : undefined));
  const queue = useApp((s) => (taskId ? s.details.get(taskId)?.queue : undefined));
  const turn = useApp((s) =>
    taskId ? s.details.get(taskId)?.turns.findLast((t) => t.turnId === task?.turnId) : undefined,
  );
  const usage = turn?.sessionId && turn.sessionId !== task?.sessionId ? undefined : turn?.usage;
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
  const [privateEntry, setPrivateEntry] = useState(false);
  const [suggest, setSuggest] = useState(false);
  const [reading, setReading] = useState(0);
  const [history, showHistory] = useState(false);
  const [pickStash, setPickStash] = useState(false);
  const [drag, setDrag] = useState(false);
  const copyStart = useCopyStart();
  const [confirm, setConfirm] = useState<{ dir: string; background: boolean }>();
  const input = useRef<HTMLTextAreaElement>(null);
  const folderButton = useRef<HTMLButtonElement>(null);

  const agentButton = useRef<HTMLButtonElement>(null),
    permissionButton = useRef<HTMLButtonElement>(null);
  const { run, pending } = useAction();
  const effective = effectiveSettings(settings, dir, taskId);
  const allowed = dir
    ? settings.projectAllowedAgents?.[projectKey(settings.projectAllowedAgents, dir)]
    : undefined;
  const available = Array.from(agents.values()).filter(
    (a) => usable(a.status) && (!allowed || allowed.includes(a.status.agentId)),
  );
  const preferred = task?.agentId ?? requestedAgent ?? state.agentId ?? effective.agentId;
  const agent = task
    ? agents.get(task.agentId)
    : preferred
      ? available.find((a) => a.status.agentId === preferred)
      : available[0];
  const agentId = task?.agentId ?? agent?.status.agentId;
  const options = task?.configOptions ?? agent?.status.configOptions ?? [];
  const config =
    task?.settings ??
    validSettings(options, {
      ...(agentId === settings.newTask.agentId && effective.sources.modelId === "global"
        ? settings.newTask.options
        : {}),
      ...state.settings,
    });
  const model = options.find((o) => o.category === "model" && o.type === "select");
  if (!task && model && effective.agentId === agentId && effective.modelId && !config[model.id])
    Object.assign(config, validSettings(options, { [model.id]: effective.modelId }));
  const suggestedModel = model?.type === "select" ? selected(model, config)?.value : task?.modelId;
  const label = agentId ? modelLabel(options, config, agentId) : undefined;
  const caps = agent?.status.capabilities;
  const mode = limitPermission(
    task?.permission ??
      (state.permissionDir === (dir ?? "") ? state.permission : undefined) ??
      effective.permission,
    permissionCeiling,
  );
  const multi = taskId ? undefined : state.multi;
  const participants = multi?.map((k) => participant(k).agentId) ?? (agentId ? [agentId] : []);
  const supports = (feature: "autoReview" | "plan") =>
    participants.length > 0 &&
    participants.every((id) => agents.get(id)?.status.capabilities[feature]);
  const permission = mode === "auto" && !supports("autoReview") ? "ask" : mode;
  const ready = !!message(state).text;
  const isNew = !taskId;
  const running = task?.state === "running";
  const locked =
    !!taskId &&
    (!task ||
      task.box === "archived" ||
      (task.workspace.kind === "copy" && task.workspace.state !== "ready"));
  const approval = request?.kind === "approval" ? request.approval : undefined;
  const deny = approval?.options.find((o) => o.kind === "reject_once");
  const question = request?.kind === "question" ? request.question : undefined;
  const ph = state.editing
    ? words.edit
    : task?.planReady
      ? words.planChange
      : placeholder(task?.state, approval?.detailsMissing);
  const slash = /^\s*\/[^\s/]+(?:\s|$)/u.test(state.text);
  const when = (reverse: boolean) =>
    slash || task?.recording || task?.backingUp
      ? "next_turn"
      : task?.commandPromptReady
        ? reverse
          ? "next_turn"
          : "now"
        : intention(settings.followUp, reverse, !!caps?.steer);
  const hold = useHold(running && !state.editing && !composing && when(false) !== when(true));
  const submitLabel = state.editing
    ? words.save
    : deny
      ? words.denyAndSend
      : running
        ? deliveryLabel(when(false))
        : words.send;
  const suggestEnabled =
    !!keys.map.acceptSuggestion &&
    !!settings.textModels.suggestion &&
    settings.textModels.suggestion.mode !== "off";
  const nextPrompt = useNextPrompt(
    task,
    draft,
    input,
    suggestEnabled,
    composing,
    !!queue?.length || !!request || locked,
  );
  const voice = useVoice({
    draft,
    projectDir: dir,
    disabled: locked || pending,
    composing,
    submit:
      state.editing || reading || !agentId
        ? undefined
        : {
            label: submitLabel,
            run: (background) => void send(background),
          },
    onText: (text) => {
      const { start, end, direction } = draft.get();
      const cursor = direction === "backward" ? start : end;
      draft.insert(text, cursor, cursor);
    },
  });
  const inactive =
    !!task && !["running", "queued", "awaiting_approval", "awaiting_answer"].includes(task.state);
  const contextLabel =
    usage && usage.size > 0
      ? settings.showContextLeft
        ? words.contextLeft(
            Math.max(0, usage.size - usage.used).toLocaleString(),
            Math.max(0, Math.round((100 * (usage.size - usage.used)) / usage.size)),
          )
        : `${words.context} ${Math.round((100 * usage.used) / usage.size)}%`
      : undefined;
  const writingPlan = !inactive && turn?.mode === "plan";
  const canPlan = (isNew || inactive) && !state.editing && supports("plan");
  const planning = !state.editing && (state.plan ?? (canPlan && !!task?.planReady));
  const planChoice = planning && canPlan;
  const setPlan = (plan: boolean) => {
    draft.patch({ plan });
    close();
    draft.requestFocus();
  };
  const canMulti =
    isNew &&
    (!!multi || available.reduce((n, a) => n + Math.max(1, a.status.models.length), 0) >= 2);
  const setMulti = (enabled: boolean) => {
    const ids = available.map((a) => a.status.agentId);
    if (available.length === 1 && agent)
      ids.push(...agent.status.models.slice(1).map((m) => variant(agent.status.agentId, m.id)));
    draft.patch({
      multi: enabled
        ? [...new Set([...(agentId ? [agentId] : []), ...ids])].slice(0, 2)
        : undefined,
    });
  };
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
  function context(action: "compact" | "clear_context" | "disconnect") {
    close();
    if (taskId)
      void run(() =>
        issue(
          engine,
          action === "disconnect"
            ? { type: "clear_context", taskId, disconnect: true }
            : { type: action, taskId },
        ),
      );
  }
  function openPrivateEntry() {
    setSuggest(false);
    const field = taskId && document.getElementById(`secret-${taskId}`);
    if (field) requestAnimationFrame(() => field.focus());
    else setPrivateEntry(true);
  }
  const suggestions = useSuggestions({
    secret: openPrivateEntry,
    input,
    task,
    dir: task?.workDir ?? dir,
    draft,
    plan: canPlan ? () => setPlan(true) : undefined,
    side:
      taskId && !locked && !task?.folderMissing && caps?.readOnly
        ? () => go({ page: "task", taskId, panel: "side" })
        : undefined,
    branch: task ? () => void run(() => branch(engine, task)) : undefined,
    goal: !state.editing,
    models: agent?.status.models,
    logout:
      agentId && caps?.logout && !locked
        ? () =>
            void run(async () => {
              await issue(engine, { type: "logout", agentId });
              loginsFor(engine).clear(agentId);
            })
        : undefined,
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
    const el = input.current;
    function restoreSelection() {
      const d = draft.get();
      if (!el || el !== input.current || el.value !== d.text || ime.current) return;
      el.setSelectionRange(d.start, d.end, d.direction);
      el.scrollTop = d.scroll;
    }
    restoreSelection();
    // A disk read can finish after layout or even after a task switch.
    void draft.ready.then(() => requestAnimationFrame(restoreSelection));
    const d = draft.get();
    if (d.startMenu === "suggest") {
      draft.patch({ startMenu: undefined });
      setSuggest(true);
      draft.requestFocus();
    }
  }, [draft, initialText]);
  useEffect(() => {
    const type = draft.get().startMenu;
    if (type !== "agent" && type !== "permission") return;
    const button = type === "permission" ? permissionButton.current : agentButton.current;
    if (button) {
      draft.patch({ startMenu: undefined });
      setMenu({ type, anchor: anchorOf(button) });
    }
  }, [draft]);
  useEffect(() => {
    if (state.editing && queue && !queue.some((m) => m.queueId === state.editing)) {
      draft.detachEdit();
      toast(words.savedElsewhere);
    }
  }, [draft, state.editing, queue, toast]);
  function stash() {
    close();
    if (!state.text && !state.parts.length && !state.stack.length) return toast(words.noDraft);
    if (!state.text && !state.parts.length && state.stack.length > 1 && !state.editing)
      return setPickStash(true);
    if (draft.stash() === false) return toast(words.stackFull);
    if (state.text || state.parts.length) toast(words.stashed);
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
      const change =
        !multi && !pending && !locked && !voice.active
          ? configShortcut(
              (id) => keys.match(e, id),
              options,
              config,
              available.map((a) => a.status.agentId),
              agentId,
            )
          : undefined;
      if (change) {
        e.preventDefault();
        if (change.agent) chooseAgent(change.agent);
        else if (change.option) select(change.option, change.value);
      } else if (keys.match(e, "sendQueued") && taskId && queue?.[0] && !pending && !locked) {
        e.preventDefault();
        const queueId = queue[0].queueId;
        void run(() => issue(engine, { type: "send_queued", taskId, queueId }));
      } else if (keys.match(e, "stash")) {
        e.preventDefault();
        stash();
      } else if (keys.match(e, "editQueued") && taskId && e.target === input.current) {
        const last = queue?.at(-1);
        if (last) {
          e.preventDefault();
          draft.edit(last);
        }
      } else {
        if (
          (keys.match(e, "model") || keys.match(e, "effort")) &&
          agentButton.current &&
          !agentButton.current.disabled
        )
          popup("agent", agentButton.current);
        else if (
          keys.match(e, "permission") &&
          permissionButton.current &&
          !permissionButton.current.disabled
        )
          popup("permission", permissionButton.current);
        else if (
          (keys.match(e, "folder") || (!dir && keys.match(e, "workspace"))) &&
          isNew &&
          folderButton.current
        )
          popup("folder", folderButton.current);
        else if (keys.match(e, "plan")) {
          if (canPlan) setPlan(!planning);
          else toast(!supports("plan") ? words.planUnsupported : words.planBusy);
        } else if (keys.match(e, "multi") && canMulti) setMulti(!multi);
        else if (keys.match(e, "attach")) void run(() => pick("file"), words.attachmentError);
        else if (keys.match(e, "voice") && voice.shortcut) voice.shortcut(e.code);
        else return;
        e.preventDefault();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });
  const inlinePaste = useRef(false);
  const privatePaste = useSecretPaste();
  function add(...parts: Part[]) {
    const issue = problem([...draft.get().parts, ...parts]);
    if (issue) {
      toast(issue);
      return;
    }
    if (parts.length) draft.attach(...parts);
  }
  async function pick(kind: "file" | "folder") {
    if (kind === "folder") {
      const { path } = await client.shell.pickFolder({});
      if (path) add(pathPart(path));
    } else {
      const { paths, sizes } = await client.shell.pickFiles({ multiple: true });
      add(...paths.map((p, i) => pathPart(p, sizes?.[i])));
    }
  }
  async function originalImage(part: Part) {
    if (!("file" in part) || !part.original) return;
    if (part.original.size > imageLimit) return toast(words.bigImage);
    const original = await imagePart(part.original, false);
    if (marker(part)) original.id = `${part.id.split(".")[0]}.${original.id}`;
    const parts = draft.get().parts.map((p) => (p === part ? original : p));
    const error = problem(parts);
    if (error) return toast(error);
    draft.patch({ parts });
  }
  async function receive(files: File[], source: "paste" | "drop") {
    setReading((n) => n + 1);
    try {
      let failure: string | undefined;
      for (const file of files) {
        try {
          const part =
            source === "drop"
              ? await droppedPart(file, client.shell, settings.shrinkImages)
              : await imagePart(file, settings.shrinkImages);
          if (part) add(part);
          else failure = words.chooseAgain;
        } catch (e) {
          failure = errorText(e, words.attachmentError);
        }
      }
      if (failure) toast(failure);
    } finally {
      setReading((n) => n - 1);
    }
  }
  function dropped(e: DragEvent) {
    e.preventDefault();
    setDrag(false);
    if (e.dataTransfer.files.length)
      void prepare(client.engine, receive([...e.dataTransfer.files], "drop"));
    else toast(words.chooseAgain);
  }
  function chooseAgent(id: string) {
    if (multi) {
      const member = participant(id);
      const existing = multi.filter((k) => participant(k).agentId === member.agentId);
      const other = multi.filter((k) => participant(k).agentId !== member.agentId);
      if (!member.modelId) draft.patch({ multi: existing.length ? other : [...multi, id] });
      else {
        const first = agents.get(member.agentId)?.status.models[0]?.id;
        const list = multi.map((k) => (k === member.agentId ? variant(k, first) : k));
        draft.patch({ multi: list.includes(id) ? list.filter((k) => k !== id) : [...list, id] });
      }
      return;
    }
    if (taskId) {
      if (id !== agentId)
        void run(() => issue(engine, { type: "switch_agent", taskId, agentId: id }));
    } else {
      draft.patch({
        agentId: id,
        settings: {},
        permissionDir: dir ?? "",
        permission:
          mode === "auto" && !agents.get(id)?.status.capabilities.autoReview
            ? "ask"
            : state.permissionDir === (dir ?? "")
              ? state.permission
              : undefined,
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
    else draft.patch({ permission: next, permissionDir: dir ?? "" });
  }
  async function send(background: boolean, trustedDir?: string, reverse = false) {
    if (locked || reading || ime.current || pending) return;
    if (voice.active) return voice.finishAndSend(background);
    if (!ready) return;
    if (suggestions.command()) return;
    if (multi && multi.length < 2) return toast(words.tooFew);
    if (planning && !canPlan)
      return toast(!supports("plan") ? words.planUnsupported : words.planBusy);
    if (!agentId) return toast(words.empty);
    if (isNew && !trustedDir && !dir && onProjectChange && folderButton.current) {
      popup("folder", folderButton.current);
      return;
    }
    const original = draft.get();
    const prepared = dir && draft.preparedFor(dir);
    const goal = original.editing ? undefined : goalText(original.text);
    if (goal === "") return toast(words.goalEmpty);
    if (goal && planning) return toast(words.planGoal);
    if (goal && taskId && original.parts.length) return toast(words.goalFiles);
    const { text, attachments: files } = message(goal ? { ...original, text: goal } : original);
    const limit = problem(original.parts);
    if (limit || tooLong(text)) return toast(limit ?? words.tooLong);
    const turnMode = planning ? ("plan" as const) : undefined;
    if (!text) return;
    if (!multi && caps && files.some((a) => a.type === "image") && !caps.image)
      return toast(words.unsupportedImage);
    if (!multi && caps && files.some((a) => a.type === "file") && !caps.file)
      return toast(words.unsupportedFile);
    const source = currentRoute();
    setSuggest(false);
    const operation = run(async () => {
      for (const part of original.parts) {
        if (!("reference" in part) || !part.id.startsWith("project.")) continue;
        const project = await engine
          .request({ type: "project", projectDir: part.reference })
          .catch(() => undefined);
        if (
          project?.type !== "project" ||
          !project.trusted ||
          project.missing ||
          project.projectDir !== part.reference
        )
          throw new Error("reference_untrusted");
      }
      const attachments = await materialize(client.shell, original.parts);
      const requestSuggestion = () =>
        suggestEnabled &&
        !background &&
        !planning &&
        !goal &&
        !initialText &&
        !slash &&
        !multi &&
        !original.parts.length &&
        !original.link &&
        !task?.sideOf &&
        !task?.delegate &&
        !task?.scheduleId &&
        task?.goal?.state !== "active" &&
        currentRoute() === source &&
        draft.get().text === original.text &&
        draft.get().parts === original.parts
          ? true
          : undefined;
      if (taskId && task) {
        if (goal) {
          await issue(engine, { type: "set_goal", taskId, goal: { text: goal } });
        } else if (original.editing) {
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
            const answer =
              question &&
              attachments.every((a) =>
                a.type === "file" ? question.accepts?.files : question.accepts?.images,
              )
                ? textAnswer(question, text)
                : undefined;
            if (answer)
              await issue(engine, {
                type: "answer",
                taskId,
                requestId,
                answer,
                attachments: attachments.length ? attachments : undefined,
              });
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
            when: running ? when(reverse) : "next_turn",
            targetTurnId: task.turnId,
            text,
            attachments,
          });
        } else
          await issue(engine, {
            type: "send",
            taskId,
            text,
            attachments,
            mode: turnMode,
            suggest: requestSuggestion(),
          });
        draft.sent(original);
        if (source === currentRoute() && (background || !afterSend(taskId, settings, store.get())))
          draft.requestFocus();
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
      const { fromTaskId, separate, base } = copyChoice(original, folder, settings.copies);
      let start: { base?: string; baseCommit?: string; branchStem?: string } = { base };
      if (separate) {
        const supported = await copyOptions(engine, folder);
        if (!supported.available) return toast(copyReason(supported));
        const prefs = gitPreferences(settings, folder);
        const online = startOnline(prefs, folder, original);
        if (base && (!supported.git || (!online && !supported.branches.includes(base))))
          return toast(words.invalidChoice);
        if (
          supported.git &&
          (online || prefs.prefix || (prefs.naming && prefs.naming !== "random"))
        ) {
          const choice = await copyStart.request({
            workDir: folder,
            online,
            base,
            prefs,
            text: original.text,
          });
          if (!choice || currentRoute() !== source) return;
          start = choice;
        }
      }
      const common = {
        groupId,
        projectDir: folder,
        text,
        attachments,
        permission,
        mode: turnMode,
        goal: goal ? { text: goal } : undefined,
        copy: fromTaskId
          ? { fromTaskId }
          : separate
            ? {
                ...start,
                draftId: !start.base && !start.branchStem && dir === folder ? prepared : undefined,
                setupPlanId:
                  !multi && !planning && original.setup?.dir === folder
                    ? original.setup.planId
                    : undefined,
              }
            : undefined,
      };
      if (multi) {
        const requested = multi.map((k) => {
          const { agentId, modelId } = participant(k);
          return variant(agentId, modelId ?? agents.get(agentId)?.status.models[0]?.id);
        });
        const { started, failed } = await launchBatch(engine, requested, common);
        const names = failed
          .map((k) => {
            const { agentId, modelId } = participant(k);
            const model = agents.get(agentId)?.status.models.find((m) => m.id === modelId);
            return [agentName(agentId), model?.name ?? modelId].filter(Boolean).join(" · ");
          })
          .join("、");
        if (!started.length) return toast(words.noStart(names));
        if (groupId)
          await inheritReminder(engine, groupId, started).catch(() =>
            toast(organizerText.reminderFailed),
          );
        if (!failed.length) draft.sent(original);
        else if (draft.get().multi === multi) {
          // A retry should only launch the AI that didn't start, in its own copy.
          const retry = participant(failed[0] ?? "");
          const option = agents
            .get(retry.agentId)
            ?.status.configOptions.find((o) => o.category === "model");
          draft.patch(
            failed.length > 1
              ? { multi: failed }
              : {
                  multi: undefined,
                  agentId: retry.agentId,
                  settings: option && retry.modelId ? { [option.id]: retry.modelId } : {},
                  place: "copy",
                  placeDir: folder,
                  existingCopy: undefined,
                },
          );
        }
        let notice = failed.length ? words.partial(names) : undefined;
        try {
          await update({
            board: {
              ...settings.board,
              taskIds: [...started, ...settings.board.taskIds],
              arranged: true,
            },
          });
        } catch {
          notice = [notice, words.failedSettings].filter(Boolean).join(" ");
        }
        if (currentRoute() === source) go({ page: "board", notice });
        else
          toast({
            text: notice ?? words.background,
            action: { label: words.redirect, run: () => go({ page: "board", notice }) },
          });
        return;
      }
      const id = crypto.randomUUID();
      const modelId =
        model?.type === "select"
          ? selected(model, config)?.value
          : agentId === effective.agentId
            ? effective.modelId
            : undefined;
      await issue(engine, {
        type: "create",
        taskId: id,
        agentId,
        ...common,
        suggest: requestSuggestion(),
        settings: config,
        modelId,
      });
      aliasesFor(client).bind(
        draft,
        [text, ...original.parts.flatMap((p) => ("paste" in p && p.paste ? [p.paste] : []))],
        taskOwner({ taskId: id, agentId, projectDir: folder }),
      );
      draft.sent(original);
      if (groupId)
        await inheritReminder(engine, groupId, [id]).catch(() =>
          toast(organizerText.reminderFailed),
        );
      if (background || currentRoute() !== source)
        toast({
          text: words.background,
          action: { label: words.redirect, run: () => go({ page: "task", taskId: id }) },
        });
      else if (onStarted) onStarted(id);
      else go({ page: "task", taskId: id });
    }, words.failed);
    await prepare(engine, operation);
  }
  function format(kind: Format) {
    const el = input.current;
    if (!el || ime.current) return;
    setSuggest(false);
    applyEdit(el, formatText(el.value, el.selectionStart, el.selectionEnd, kind));
    draft.select(el);
  }
  function key(e: KeyboardEvent<HTMLTextAreaElement>) {
    inlinePaste.current = (e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "v";
    if (ime.current || isComposing(e.nativeEvent)) {
      e.stopPropagation();
      return;
    }
    const accept = keys.match(e.nativeEvent, "acceptSuggestion");
    if (nextPrompt.text && (accept || e.key === "Escape")) {
      e.preventDefault();
      e.stopPropagation();
      if (accept) nextPrompt.accept();
      else nextPrompt.dismiss();
      return;
    }
    if (
      keys.match(e.nativeEvent, "promptHistory") &&
      !e.currentTarget.value &&
      !state.editing &&
      !state.parts.length &&
      !locked &&
      !voice.active
    ) {
      e.preventDefault();
      e.stopPropagation();
      showHistory(true);
      return;
    }
    if (settings.richComposer) {
      const kind = formatShortcuts.find(([, id]) => keys.match(e.nativeEvent, id))?.[0];
      if (kind) {
        e.preventDefault();
        e.stopPropagation();
        format(kind);
        return;
      }
    }
    if (suggestions.onKey(e)) return;
    if (settings.richComposer && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const el = e.currentTarget;
      const edit = continueLine(el.value, el.selectionStart, el.selectionEnd, e.key, e.shiftKey);
      if (edit) {
        e.preventDefault();
        e.stopPropagation();
        applyEdit(el, edit);
        draft.select(el);
        return;
      }
    }
    if (e.key === "Backspace" || e.key === "Delete") {
      const el = e.currentTarget;
      const start = el.selectionStart,
        end = el.selectionEnd;
      const from = start === end && e.key === "Backspace" ? start - 1 : start;
      const to = start === end && e.key === "Delete" ? end + 1 : end;
      let low = start,
        high = end;
      for (const part of state.parts) {
        const token = marker(part);
        if (!token) continue;
        const at = el.value.indexOf(token);
        if (at >= 0 && at < to && at + token.length > from) {
          low = Math.min(low, at);
          high = Math.max(high, at + token.length);
        }
      }
      if (low !== start || high !== end) el.setSelectionRange(low, high);
    }
    if (e.key === "Escape" && state.editing) {
      e.preventDefault();
      e.stopPropagation();
      draft.cancelEdit();
      return;
    }
    const background = isNew && keys.match(e.nativeEvent, "background");
    const alternate = running && keys.match(e.nativeEvent, "alternate");
    if (!background && !alternate && !keys.match(e.nativeEvent, "send")) return;
    e.preventDefault();
    e.stopPropagation();
    void send(background, undefined, alternate);
  }
  function insert(symbol: string) {
    close();
    const prefix = state.start && !/\s$/.test(state.text.slice(0, state.start)) ? " " : "";
    draft.insert(prefix + symbol);
    setSuggest(true);
  }
  const showStop = running && !task.recording && !ready;
  return (
    <>
      {privatePaste.prompt}
      {privateEntry && (
        <Sheet label="私密填写" onClose={() => setPrivateEntry(false)}>
          <span className="av lg">
            <Icon name="lock" size="l" />
          </span>
          <h3>私密填写</h3>
          <p>等 AI 说明服务和用途后，在专用卡片中填写。请勿把密钥发进对话。</p>
          <div className="bs">
            <Button onClick={() => setPrivateEntry(false)}>{words.cancel}</Button>
            {!state.editing && (
              <Button
                kind="primary"
                onClick={() => {
                  setPrivateEntry(false);
                  if (task?.secret) openPrivateEntry();
                  else
                    draft.insert(
                      "请先说明需要哪项密钥、用于哪个服务和操作，并用 request_secret 打开私密填写卡。",
                    );
                }}
              >
                {task?.secret ? "去填写" : "写入请求草稿"}
              </Button>
            )}
          </div>
        </Sheet>
      )}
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
        <LinkInDraft text={state.text} taskId={taskId} />
        {state.link && (
          <div className="f oc-editing t12" role="status">
            <Icon name="link" size="s" />
            <span>{state.link.appended ? words.linkAppended : words.linkFilled}</span>
            {state.link.model && (
              <bdi className="el" title={state.link.model}>
                {words.linkModel(state.link.model)}
              </bdi>
            )}
            <span className="sp" />
            <IconButton
              size="sm"
              icon="x"
              label={words.hideLink}
              onClick={() => draft.patch({ link: undefined })}
            />
          </div>
        )}
        {drag && <div className="oc-drop">{words.drop}</div>}
        {(planning || writingPlan) && (
          <div className="f oc-plan-mode" role="status">
            <Icon name="list" size="s" />
            <b>
              {writingPlan
                ? words.writingPlan
                : canPlan
                  ? words.planOnly
                  : supports("plan")
                    ? words.planBusy
                    : words.planUnsupported}
            </b>
            <span className="sp" />
            {planning && !writingPlan && (
              <IconButton
                icon="x"
                size="sm"
                label={words.cancelPlan}
                onClick={() => setPlan(false)}
              />
            )}
          </div>
        )}
        {(draft.failed || draft.missing) && (
          <div role="alert" className="t12 rd">
            {draft.failed ? draftWarning : lostImage}
          </div>
        )}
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
                {"file" in p ? (
                  <Thumbnail file={p.file} dir={task?.workDir ?? dir ?? undefined} />
                ) : (
                  <Icon size="s" name={p.id.startsWith("project.") ? "folder" : "msg"} />
                )}
                {marker(p) && <span className="k3 n">{marker(p)}</span>}
                {"file" in p && p.file.type === "file" && p.paste === undefined ? (
                  <PathLabel path={p.file.path} cwd={task?.workDir ?? dir ?? undefined} />
                ) : "reference" in p && p.source ? (
                  <QuotePart part={p} draft={draft} inline />
                ) : (
                  <span className="el">{p.label}</span>
                )}
                {"file" in p && p.paste !== undefined && (
                  <Button
                    size="sm"
                    onClick={() => {
                      draft.remove(p, true);
                    }}
                  >
                    {words.backToText}
                  </Button>
                )}
                {"file" in p && p.original && (
                  <Button
                    size="sm"
                    onClick={() => void run(() => originalImage(p), words.attachmentError)}
                  >
                    {words.keepImage}
                  </Button>
                )}
                <IconButton
                  icon="x"
                  size="sm"
                  label={`${words.remove} ${p.label}`}
                  onClick={() => draft.remove(p)}
                />
              </span>
            ))}
            {!!reading && <Spinner />}
          </div>
        )}
        {settings.richComposer && <Formatting text={state.text} change={format} />}
        <textarea
          ref={input}
          dir={direction(state.text)}
          aria-label={ph}
          placeholder={nextPrompt.text ?? ph}
          onFocus={() => nextPrompt.focused(true)}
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
          onKeyUp={() => {
            inlinePaste.current = false;
          }}
          onBlur={() => {
            nextPrompt.focused(false);
            inlinePaste.current = false;
            setSuggest(false);
          }}
          onSelect={(e) => draft.select(e.currentTarget)}
          onScroll={(e) => draft.select(e.currentTarget)}
          onChange={(e) => {
            if (/^\s*\/secret\s/iu.test(e.currentTarget.value)) {
              draft.insert("", 0, draft.get().text.length);
              openPrivateEntry();
              return;
            }
            draft.patch({ text: e.currentTarget.value });
            draft.select(e.currentTarget);
            setSuggest(true);
          }}
          onPaste={(e) => {
            draft.select(e.currentTarget);
            const plain = e.clipboardData.getData("text/plain");
            if (/^\s*\/secret(?:\s|$)/iu.test(plain)) {
              e.preventDefault();
              openPrivateEntry();
              return;
            }
            const force = inlinePaste.current;
            inlinePaste.current = false;
            const { selectionStart: from, selectionEnd: to } = e.currentTarget;
            const attach = (value: string) =>
              shouldAttach(state.text, from, to, value, force) &&
              participants.every((id) => agents.get(id)?.status.capabilities.file);
            if (
              plain &&
              privatePaste.guard(
                plain,
                e.currentTarget,
                (value) => {
                  if (attach(value)) add(pasted(value));
                  else draft.insert(value.replace(/\r\n?/g, "\n"), from, to);
                },
                task ? taskOwner(task) : multi ? undefined : draft,
              )
            ) {
              e.preventDefault();
              return;
            }
            if (plain && attach(plain)) {
              e.preventDefault();
              add(pasted(plain));
              return;
            }
            if (plain && force) return;
            const images = Array.from(e.clipboardData.files).filter((f) =>
              f.type.startsWith("image/"),
            );
            if (images.length) {
              e.preventDefault();
              void prepare(client.engine, receive(images, "paste"));
            }
          }}
        />
        {nextPrompt.text && (
          <div className="oc-accept k3 t12" role="status">
            {flow.accept(keys.keys("acceptSuggestion").join(" "))}
          </div>
        )}
        {voice.active ? (
          voice.bar
        ) : (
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
            {settings.capture.enabled && !owner && (
              <Capture
                key={JSON.stringify([dir, groupId, state.editing])}
                taskId={taskId}
                disabled={locked || pending || !!reading || composing}
                attach={add}
              />
            )}
            <button
              ref={agentButton}
              type="button"
              className={multi ? "pl oc-multi" : "pl oc-model"}
              title={words.agent}
              aria-expanded={menu?.type === "agent"}
              onClick={(e) => popup("agent", e.currentTarget)}
            >
              {multi ? (
                <>
                  {multi.slice(0, 3).map((id) => (
                    <Icon key={id} name={agentIcon(participant(id).agentId)} size="s" />
                  ))}
                  <span className="el">
                    {new Set(participants).size < multi.length
                      ? words.modelCount(multi.length)
                      : words.multiCount(multi.length)}
                  </span>
                </>
              ) : (
                <>
                  <Icon name={agentIcon(agentId ?? "")} size="s" />
                  <span className="el">{label?.name ?? words.empty}</span>
                  {label?.extra &&
                    (settings.appearance?.effort === "icon" ? (
                      <span className="k3" title={label.extra} role="img" aria-label={label.extra}>
                        <Icon name="chart" size="s" />
                      </span>
                    ) : (
                      <span className="k3 el">{label.extra}</span>
                    ))}
                </>
              )}
              <Icon name="cd" size="xs" />
            </button>
            <button
              ref={permissionButton}
              type="button"
              className={planChoice ? "pl oc-plan-choice" : "pl"}
              title={words.permission}
              aria-expanded={menu?.type === "permission"}
              onClick={(e) => popup("permission", e.currentTarget)}
            >
              <Icon name={planChoice ? "list" : "shield"} size="s" />
              {planChoice ? words.plan : permissions[permission][0]}
              <Icon name="cd" size="xs" />
            </button>
            <span className="sp" />
            {state.stack.length > 0 && !state.editing && (
              <button type="button" className="pl t12" onClick={() => setPickStash(true)}>
                <Icon name="box" size="s" />
                {words.restore} {state.stack.length}
              </button>
            )}
            {agentId && !multi && !state.editing && (
              <ComposerUsage key={agentId} agentId={agentId} modelId={suggestedModel} />
            )}
            {contextLabel || (task?.sessionId && inactive) ? (
              <button
                type="button"
                className="pl k3 n t12"
                aria-expanded={menu?.type === "context"}
                onClick={(e) => popup("context", e.currentTarget)}
              >
                {contextLabel ?? (settings.showContextLeft ? words.unknownContext : words.context)}
              </button>
            ) : settings.showContextLeft ? (
              <span className="k3 t12">{words.unknownContext}</span>
            ) : null}
            {deny && !state.editing && ready && <span className="k2 t12">{words.denyAndSend}</span>}
            {hold.held && (
              <span className="oc-held t12" role="status">
                {deliveryLabel(when(true))}
              </span>
            )}
            {voice.button}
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
                className={cx("send", hold.held && "oc-reverse")}
                {...hold.events}
                disabled={locked || !ready || pending || !!reading || composing || !agentId}
                aria-label={hold.held ? deliveryLabel(when(true)) : submitLabel}
                title={
                  running && !state.editing && when(false) !== when(true)
                    ? words.reverse(
                        submitLabel,
                        deliveryLabel(when(true)),
                        keys.keys("alternate").join(" + "),
                      )
                    : submitLabel
                }
                onClick={(e) => void send(false, undefined, hold.take() || e.altKey)}
              >
                {pending ? <Spinner /> : <Icon name={state.editing ? "check" : "up"} />}
              </button>
            )}
          </div>
        )}
      </fieldset>
      {pickStash && <Stash draft={draft} close={() => setPickStash(false)} />}
      {suggestions.body}
      {menu && (
        <Popover
          anchor={menu.anchor}
          width={menu.type === "agent" && !options.length && !canMulti ? 214 : widths[menu.type]}
          label={menuLabels[menu.type]}
          onClose={close}
        >
          <fieldset disabled={pending} className="oc-choices" onKeyDown={menuKeys}>
            {menu.type === "agent" && (
              <AgentChoices
                allowed={allowed}
                agentId={agentId}
                multi={multi}
                onMulti={canMulti ? setMulti : undefined}
                options={options}
                settings={config}
                mode={settings.quotaDisplay}
                onAgent={chooseAgent}
                onChange={select}
                close={close}
              />
            )}
            {menu.type === "permission" && (
              <PermissionChoices
                ceiling={permissionCeiling}
                plan={planning}
                onPlan={canPlan ? setPlan : undefined}
                auto={supports("autoReview")}
                value={permission}
                onChange={permit}
              />
            )}
            {menu.type === "context" && (
              <ContextChoices
                used={usage?.used ?? 0}
                size={usage?.size ?? 0}
                attached={!!task?.sessionId}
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
                <ProjectActions close={close} />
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
                <ProjectActions close={close} />
                <div className="sep" />
                {!state.editing && !locked && (
                  <button
                    type="button"
                    className="mi"
                    onClick={() => {
                      close();
                      showHistory(true);
                    }}
                  >
                    <Icon name="clock" />
                    {flow.history}
                    <span className="v">
                      {keys.map.promptHistory && <Key>{keys.keys("promptHistory").join(" ")}</Key>}
                    </span>
                  </button>
                )}
                {linkText(state).trim() && (
                  <button
                    type="button"
                    className="mi"
                    onClick={() => {
                      close();
                      void copyLink({ text: linkText(state), taskId, model: suggestedModel });
                    }}
                  >
                    <Icon name="link" />
                    {words.copyLink}
                  </button>
                )}
                {cleanPrompt(state.text) !== state.text && (
                  <button
                    type="button"
                    className="mi"
                    onClick={() => {
                      close();
                      draft.patch({
                        text: cleanPrompt(state.text),
                        start: cleanPrompt(state.text.slice(0, state.start)).length,
                        end: cleanPrompt(state.text.slice(0, state.end)).length,
                      });
                      draft.requestFocus();
                      toast(words.cleaned);
                    }}
                  >
                    <Icon name="check" />
                    {words.clean}
                  </button>
                )}
                <button type="button" className="mi" onClick={stash}>
                  <Icon name="box" />
                  {words.stash}
                  <span className="v">
                    {keys.map.stash && <Key>{keys.keys("stash").join(" ")}</Key>}
                  </span>
                </button>
              </>
            )}
          </fieldset>
        </Popover>
      )}
      {history && (
        <History
          taskId={taskId}
          draft={draft}
          close={() => {
            showHistory(false);
            draft.requestFocus();
          }}
        />
      )}
      {copyStart.dialog}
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

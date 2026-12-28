import type {
  AppClient,
  Attachment,
  PermissionMode,
  QueuedMessage,
  Settings,
} from "@olivercode/contracts";
import { words } from "./text.ts";

export type Part =
  | { id: string; label: string; file: Attachment }
  | { id: string; label: string; reference: string };
export function attachment(file: Attachment, label?: string): Part {
  return {
    id: crypto.randomUUID(),
    file,
    label: label ?? (file.type === "file" ? file.path : words.image),
  };
}
export interface Content {
  text: string;
  parts: Part[];
  start: number;
  end: number;
  direction: "forward" | "backward" | "none";
  scroll: number;
}
interface Draft extends Content {
  editing?: string;
  stack: Content[];
  agentId?: string;
  settings: Settings;
  permission?: PermissionMode;
  plan?: boolean;
  sideId?: string | null;
  multi?: string[];
  startMenu?: "agent" | "permission" | "place" | "suggest";
  place?: "folder" | "copy";
  base?: { dir: string; branch: string };
  setup?: { dir: string; planId: string; command: string };
}
function content(text = "", files: Attachment[] = []): Content {
  return {
    text,
    parts: files.map((file) => attachment(file)),
    start: text.length,
    end: text.length,
    direction: "none",
    scroll: 0,
  };
}
export function message(d: Content) {
  return {
    text: [d.text.trim(), ...d.parts.flatMap((p) => ("reference" in p ? [p.reference] : []))]
      .filter(Boolean)
      .join("\n"),
    attachments: d.parts.flatMap((p) => ("file" in p ? [p.file] : [])),
  };
}
const present = (d: Content) => !!(d.text || d.parts.length);
function snapshot({ text, parts, start, end, direction, scroll }: Content) {
  return { text, parts, start, end, direction, scroll };
}
// Keep drafts in memory per client. Files, clipboard images and text never enter localStorage.
export class DraftStore {
  private state: Draft = { ...content(), stack: [], settings: {} };
  private readonly listeners = new Set<() => void>();
  private initial?: object;
  private beforeEdit?: Content;
  private focus?: () => void;
  private focusOnMount = false;
  get = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  connect(fn: () => void) {
    this.focus = fn;
    if (this.focusOnMount) {
      this.focusOnMount = false;
      fn();
    }
    return () => {
      if (this.focus === fn) this.focus = undefined;
    };
  }
  requestFocus(onMount = false) {
    if (this.focus) this.focus();
    else if (onMount) this.focusOnMount = true;
  }
  patch(value: Partial<Draft>) {
    if ("place" in value || "base" in value || "multi" in value || "plan" in value)
      this.state = { ...this.state, setup: undefined };
    this.state = { ...this.state, ...value };
    for (const fn of this.listeners) fn();
  }
  select({
    selectionStart: start,
    selectionEnd: end,
    selectionDirection: direction,
    scrollTop: scroll,
  }: HTMLTextAreaElement) {
    const d = this.state;
    if (start !== d.start || end !== d.end || direction !== d.direction || scroll !== d.scroll)
      this.patch({ start, end, direction, scroll });
  }
  seed(source: object, text: string) {
    if (this.initial === source) return;
    this.initial = source;
    if (text && text !== this.state.text) this.replace(text);
  }
  replace(text: string, files: Attachment[] = []) {
    const d = this.state;
    this.patch({
      ...content(text, files),
      editing: undefined,
      stack: [
        ...d.stack,
        ...(this.beforeEdit ? [this.beforeEdit] : []),
        ...(present(d) ? [snapshot(d)] : []),
      ],
    });
    this.beforeEdit = undefined;
    this.requestFocus();
  }
  add(...parts: Part[]) {
    this.patch({ parts: [...this.state.parts, ...parts] });
    this.requestFocus();
  }
  insert(value: string, from = this.state.start, to = this.state.end) {
    const text = this.state.text;
    const start = from + value.length;
    this.patch({
      text: text.slice(0, from) + value + text.slice(to),
      start,
      end: start,
      direction: "none",
    });
    this.requestFocus();
  }
  stash() {
    const d = this.state;
    if (present(d)) this.patch({ ...content(), stack: [...d.stack, snapshot(d)] });
    else this.restore();
    this.requestFocus();
  }
  restore() {
    const d = this.state,
      last = d.stack.at(-1);
    if (!last) return;
    this.patch({ ...last, stack: [...d.stack.slice(0, -1), ...(present(d) ? [snapshot(d)] : [])] });
    this.requestFocus();
  }
  edit(m: QueuedMessage) {
    if (this.state.editing === m.queueId) {
      this.requestFocus();
      return;
    }
    if (this.state.editing) this.stashEdited();
    this.beforeEdit = snapshot(this.state);
    this.patch({ ...content(m.text, m.attachments), editing: m.queueId });
    this.requestFocus();
  }
  private stashEdited() {
    if (present(this.state)) this.patch({ stack: [...this.state.stack, snapshot(this.state)] });
    this.cancelEdit();
  }
  cancelEdit() {
    this.patch({ ...(this.beforeEdit ?? content()), editing: undefined });
    this.beforeEdit = undefined;
    this.requestFocus();
  }
  detachEdit() {
    this.patch({
      editing: undefined,
      stack: [
        ...this.state.stack,
        ...(this.beforeEdit && present(this.beforeEdit) ? [this.beforeEdit] : []),
      ],
    });
    this.beforeEdit = undefined;
  }
  sent(original: Draft) {
    const d = this.state;
    if (d.text !== original.text || d.parts !== original.parts || d.editing !== original.editing)
      return;
    if (d.editing) this.cancelEdit();
    else this.patch({ ...content(), plan: undefined, setup: undefined });
  }
}
const clients = new WeakMap<AppClient, Map<string | undefined, DraftStore>>();
const sideClients = new WeakMap<AppClient, Map<string | undefined, DraftStore>>();
export function draftFor(client: AppClient, taskId?: string, side = false) {
  return getDraft(side ? sideClients : clients, client, taskId);
}
function getDraft(
  clients: WeakMap<AppClient, Map<string | undefined, DraftStore>>,
  client: AppClient,
  taskId?: string,
) {
  let drafts = clients.get(client);
  if (!drafts) {
    drafts = new Map();
    clients.set(client, drafts);
  }
  let draft = drafts.get(taskId);
  if (!draft) {
    draft = new DraftStore();
    drafts.set(taskId, draft);
  }
  return draft;
}

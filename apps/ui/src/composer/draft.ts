import {
  type AppClient,
  type AppSettings,
  type Attachment,
  type Citation,
  copyPreferences,
  type DraftBody,
  type DraftResult,
  type EnginePort,
  type PermissionMode,
  type QueuedMessage,
  type Settings,
} from "@olivercode/contracts";
import { issue } from "./model.ts";
import { Autosave } from "./save.ts";
import { words } from "./text.ts";

export type Part =
  | { id: string; label: string; file: Attachment; bytes?: number; paste?: string; original?: File }
  | { id: string; label: string; reference: string; source?: Citation; comment?: string };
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
  link?: { model?: string; appended: boolean };
  stack: Content[];
  agentId?: string;
  settings: Settings;
  permission?: PermissionMode;
  permissionDir?: string;
  plan?: boolean;
  sideId?: string | null;
  multi?: string[];
  startMenu?: "agent" | "permission" | "place" | "suggest";
  place?: "folder" | "copy";
  placeDir?: string;
  existingCopy?: { dir: string; taskId: string };
  base?: { dir: string; branch: string; remote?: boolean };
  localStart?: string;
  setup?: { dir: string; planId: string; command: string };
}
export function copyChoice(d: Draft, dir: string, copies: AppSettings["copies"]) {
  const fromTaskId = !d.multi && d.existingCopy?.dir === dir ? d.existingCopy.taskId : undefined;
  const place = !d.placeDir || d.placeDir === dir ? d.place : undefined;
  const separate =
    !fromTaskId && (!!d.multi || (place ?? copyPreferences(copies, dir).place) === "copy");
  const base = separate && d.base?.dir === dir ? d.base.branch : undefined;
  return { fromTaskId, separate, base };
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
export const stackLimit = 100;
export function marker(part: Part) {
  const n = /^slot-(\d+)\./.exec(part.id)?.[1];
  return n ? words.attachmentMarker(Number(n)) : undefined;
}

export function linkText({ text, parts }: Content) {
  for (const p of parts) {
    const token = marker(p);
    if (token) text = text.replaceAll(token, "");
  }
  return text;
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
type Saved = Extract<DraftBody, { kind: "composer" }>;
function serialize(value: Draft, before?: Content) {
  const images = new Map<string, string>();
  function pack(d: Content) {
    return {
      ...snapshot(d),
      parts: d.parts.map((p) => {
        if ("reference" in p) return p;
        const { id, label, file, bytes, paste } = p;
        if (file.type === "file") return { id, label, path: file.path, bytes, paste };
        images.set(id, file.data);
        return { id, label, mimeType: file.mimeType };
      }),
    };
  }
  // A setup command is approved for one launch only. Popup state belongs to the current window.
  const { setup: _setup, startMenu: _menu, link: _link, ...saved } = value;
  const body: Saved = {
    ...saved,
    ...pack(value),
    kind: "composer",
    stack: value.stack.map(pack),
    beforeEdit: before && pack(before),
  };
  return { body, images: [...images].map(([id, data]) => ({ id, data })) };
}
function deserialize(result: DraftResult) {
  if (result.body?.kind !== "composer") throw new Error("draft");
  const images = new Map(result.images?.map((i) => [i.id, i.data]));
  let missing = false;
  function unpack(d: Saved["stack"][number]): Content {
    const { start, end, direction, scroll, text } = d;
    const parts: Part[] = [];
    for (const p of d.parts) {
      const { id, label } = p;
      if ("reference" in p) parts.push(p);
      else if ("path" in p)
        parts.push({
          id,
          label,
          file: { type: "file", path: p.path },
          bytes: p.bytes,
          paste: p.paste,
        });
      else {
        const data = images.get(id);
        if (data) parts.push({ id, label, file: { type: "image", mimeType: p.mimeType, data } });
        else missing = true;
      }
    }
    return { start, end, direction, scroll, text, parts };
  }
  const { kind: _kind, beforeEdit, stack, ...value } = result.body;
  const state: Draft = { ...value, ...unpack(value), stack: stack.map(unpack) };
  return { state, before: beforeEdit && unpack(beforeEdit), missing };
}
export class DraftStore {
  private save?: Autosave;
  // The live composer owns this one candidate. No token or setup approval is saved.
  private prepared?: { dir: string; draftId: string; cancel: () => void };
  preparedFor(dir: string) {
    return this.prepared?.dir === dir ? this.prepared.draftId : undefined;
  }
  prepareCopy(engine: EnginePort, dir: string) {
    this.prepared?.cancel();
    const draftId = crypto.randomUUID();
    const discard = () =>
      void issue(engine, { type: "cancel_prepare_copy", draftId }).catch(() => {});
    const cancel = () => {
      if (this.prepared?.draftId !== draftId) return;
      this.prepared = undefined;
      discard();
    };
    this.prepared = { dir, draftId, cancel };
    const ready = issue(engine, { type: "prepare_copy", projectDir: dir, draftId }).then(
      (receipt) => {
        // Desktop authorization can let cancellation arrive before preparation.
        if (this.prepared?.draftId !== draftId) discard();
        return receipt;
      },
      (error) => {
        cancel();
        throw error;
      },
    );
    return { ready, cancel };
  }
  leaveFolder(dir: string) {
    if (this.prepared?.dir === dir) this.prepared.cancel();
    if (this.state.setup?.dir === dir) this.patch({ setup: undefined });
  }
  failed = false;
  missing = false;
  retired = false;
  retire() {
    this.retired = true;
    this.save?.cancel();
    this.state = { ...content(), stack: [], settings: {} };
  }
  constructor(
    client?: AppClient,
    slot?: string,
    side = false,
    question?: string,
    groupId?: string,
  ) {
    if (!client) return;
    const taskId = side && slot ? JSON.parse(slot)[0] : slot;
    this.save = new Autosave(
      client.engine,
      taskId,
      groupId
        ? `group/${groupId}`
        : question
          ? `answer/${question}`
          : side
            ? `side${slot}`
            : "main",
      () => serialize(this.state, this.beforeEdit),
      (r, edited) => {
        if (this.retired) return;
        const { state, before, missing } = deserialize(r);
        this.missing = missing;
        if (edited) {
          const d = this.state;
          this.state = {
            ...state,
            ...d,
            stack: [
              ...state.stack,
              ...(before ? [before] : []),
              ...(present(state) ? [snapshot(state)] : []),
              ...d.stack,
            ],
          };
        } else {
          this.beforeEdit = before;
          this.state = state;
        }
        this.emit();
      },
      (failed) => {
        if (this.failed !== failed) {
          this.failed = failed;
          this.state = { ...this.state };
          this.emit();
        }
      },
    );
  }
  get ready() {
    return this.save?.ready ?? Promise.resolve();
  }
  flush() {
    return this.save?.flush() ?? Promise.resolve(true);
  }
  private emit() {
    for (const fn of this.listeners) fn();
  }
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
      if (this.focus === fn) {
        this.focus = undefined;
        this.prepared?.cancel();
      }
      void this.flush();
    };
  }
  requestFocus(onMount = false) {
    if (this.focus) this.focus();
    else if (onMount) this.focusOnMount = true;
  }
  patch(value: Partial<Draft>) {
    if (this.retired) return;
    const empty = value.text !== undefined && !value.text.trim();
    if (empty || value.editing || value.existingCopy || value.base || value.place === "folder")
      this.prepared?.cancel();
    if (
      (empty && this.state.setup) ||
      "place" in value ||
      "existingCopy" in value ||
      "base" in value ||
      "multi" in value ||
      "plan" in value
    )
      this.state = { ...this.state, setup: undefined };
    if (value.text !== undefined && !value.parts) {
      const next = value.text;
      const parts = this.state.parts.filter((p) => {
        const token = marker(p);
        return !token || next.includes(token);
      });
      if (parts.length !== this.state.parts.length) value = { ...value, parts };
    }
    this.state = { ...this.state, ...value };
    if (!this.state.text || !this.state.link) delete this.state.link;
    this.save?.change();
    this.emit();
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
      link: undefined,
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
  attach(...files: Part[]) {
    if (!files.length) return;
    const { start, end, direction, parts, text } = this.state;
    const at = direction === "backward" ? start : end;
    let index = 1;
    const next = files.map((part) => {
      while (text.includes(words.attachmentMarker(index))) index++;
      return { ...part, id: `slot-${index++}.${part.id}` };
    });
    const labels = next.map(marker).join("");
    const cursor = at + labels.length;
    this.patch({
      text: text.slice(0, at) + labels + text.slice(at),
      start: cursor,
      end: cursor,
      direction: "none",
      parts: [...parts, ...next],
    });
    this.requestFocus();
  }
  remove(part: Part, inline = false) {
    const d = this.state;
    const token = marker(part);
    const pos = token ? d.text.indexOf(token) : -1;
    const replacement = inline && "file" in part ? (part.paste ?? "") : "";
    const at = pos < 0 ? d.end : pos;
    const before = d.text.slice(0, at);
    const after =
      pos >= 0 && token ? d.text.slice(at + token.length).replaceAll(token, "") : d.text.slice(at);
    const cursor = at + replacement.length;
    this.patch({
      parts: d.parts.filter((p) => p !== part),
      text: before + replacement + after,
      start: cursor,
      end: cursor,
      direction: "none",
    });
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
    if (present(d) && d.stack.length >= stackLimit) return false;
    if (d.editing) {
      if (present(d)) this.stashEdited();
      else this.cancelEdit();
      return;
    }
    if (present(d)) this.patch({ ...content(), stack: [...d.stack, snapshot(d)] });
    else this.restore();
    this.requestFocus();
  }
  restore(item = this.state.stack.at(-1)) {
    const d = this.state;
    if (!item || !d.stack.includes(item) || d.editing) return;
    this.patch({
      ...item,
      link: undefined,
      stack: [...d.stack.filter((row) => row !== item), ...(present(d) ? [snapshot(d)] : [])],
    });
    this.requestFocus();
  }
  removeStash(item: Content) {
    this.patch({ stack: this.state.stack.filter((row) => row !== item) });
  }
  edit(m: QueuedMessage) {
    if (this.state.editing === m.queueId) {
      this.requestFocus();
      return;
    }
    if (this.state.editing) this.stashEdited();
    this.beforeEdit = snapshot(this.state);
    this.patch({ ...content(m.text, m.attachments), link: undefined, editing: m.queueId });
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
  discard() {
    const original = this.state;
    if (!present(original) || original.editing) return;
    this.patch(content());
    const cleared = this.state;
    return async () => {
      const latest = this.state;
      if (latest === cleared) this.patch(snapshot(original));
      else this.patch({ stack: [...latest.stack, snapshot(original)] });
      if (!(await this.flush())) throw new Error("changed");
    };
  }
  sent(original: Draft) {
    const d = this.state;
    if (d.text !== original.text || d.parts !== original.parts || d.editing !== original.editing)
      return;
    if (d.editing) this.cancelEdit();
    else
      this.patch({
        ...content(),
        plan: undefined,
        setup: undefined,
        permission: undefined,
        permissionDir: undefined,
        existingCopy: undefined,
        place: undefined,
        placeDir: undefined,
        localStart: undefined,
        base: undefined,
      });
    void this.flush();
  }
}
const clients = new WeakMap<AppClient, Map<string | undefined, DraftStore>>();
const sideClients = new WeakMap<AppClient, Map<string | undefined, DraftStore>>();
const grouped = new WeakMap<AppClient, Map<string, DraftStore>>();
export function draftFor(client: AppClient, taskId?: string, side = false, groupId?: string) {
  if (!taskId && groupId) {
    const map = grouped.get(client) ?? new Map<string, DraftStore>();
    grouped.set(client, map);
    let draft = map.get(groupId);
    if (!draft) {
      draft = new DraftStore(client, undefined, false, undefined, groupId);
      map.set(groupId, draft);
    }
    return draft;
  }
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
    draft = new DraftStore(client, taskId, clients === sideClients);
    drafts.set(taskId, draft);
  }
  return draft;
}

export function forgetDraft(client: AppClient, id: string) {
  const main = clients.get(client);
  main?.get(id)?.retire();
  main?.delete(id);
  const sides = sideClients.get(client);
  if (sides)
    for (const [key, draft] of sides)
      if (key && JSON.parse(key)[0] === id) {
        draft.retire();
        sides.delete(key);
      }
}

import type { AppClient, FileContent } from "@olivercode/contracts";
import { t } from "./text.ts";

type Text = Extract<FileContent, { kind: "text" }>;
type Files = AppClient["files"];
export const normalize = (text: string) => text.replace(/\r\n?/g, "\n");
const sessions = new WeakMap<Files, Map<string, Folder>>();
interface Folder {
  selected?: string;
  expanded: Set<string>;
  drafts: Map<string, Draft>;
}

export function folderFor(files: Files, projectDir: string, taskId: string) {
  let folders = sessions.get(files);
  if (!folders) {
    folders = new Map();
    sessions.set(files, folders);
  }
  const key = JSON.stringify([projectDir, taskId]);
  let folder = folders.get(key);
  if (!folder) {
    const demo = !window.olivercode && projectDir.endsWith("咖啡店网站");
    folder = {
      drafts: new Map(),
      expanded: new Set(demo ? t.demoDirs : []),
      selected: demo
        ? new URLSearchParams(location.search).get("scene") === "files"
          ? t.example
          : t.home
        : undefined,
    };
    folders.set(key, folder);
  }
  return folder;
}

export interface EditState {
  base: Text;
  value: string;
  saving: boolean;
  conflict?: FileContent;
  error?: string;
}

// A save can outlive its panel. Keep the latest input and the acknowledged base
// separately so a late response never replaces characters typed while saving.
export class Draft {
  private files: Files;
  private at: { projectDir: string; path: string };
  private timer?: ReturnType<typeof setTimeout>;
  private listeners = new Set<() => void>();
  private state: EditState;
  composing = false;
  selection = { start: 0, end: 0, top: 0 };
  constructor(files: Files, projectDir: string, path: string, base: Text) {
    this.files = files;
    this.at = { projectDir, path };
    const value = normalize(base.text);
    this.state = { base: { ...base, text: value }, value, saving: false };
  }
  get = () => this.state;
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  private patch(change: Partial<EditState>) {
    this.state = { ...this.state, ...change };
    for (const l of this.listeners) l();
  }
  get dirty() {
    return this.state.value !== this.state.base.text;
  }
  edit(value: string) {
    this.patch({ value, error: undefined });
    this.schedule();
  }
  schedule() {
    clearTimeout(this.timer);
    if (this.dirty && !this.composing && !this.state.conflict && !this.state.saving)
      this.timer = setTimeout(() => void this.save(), 800);
  }
  async keepBoth() {
    const { base, value, saving, conflict } = this.state;
    if (!conflict || saving || this.composing || base.truncated) return;
    clearTimeout(this.timer);
    this.patch({ saving: true, error: undefined });
    try {
      const { path } = await this.files.saveCopy({
        ...this.at,
        text: value,
        baseHash: base.hash,
        encoding: base.encoding,
        eol: base.eol,
      });
      this.patch({ saving: false });
      return { path, finished: this.state.value === value };
    } catch {
      this.patch({ saving: false, error: t.saveError });
    }
  }
  async save(chosen?: Text) {
    clearTimeout(this.timer);
    const { value, saving, base, conflict } = this.state;
    if (this.composing || saving || (conflict && conflict !== chosen)) return false;
    if (!chosen && !this.dirty) return true;
    const { hash, encoding, eol } = chosen ?? base;
    this.patch({ saving: true, error: undefined });
    try {
      const result = await this.files.write({
        ...this.at,
        text: value,
        baseHash: hash,
        encoding,
        eol,
      });
      if (result.status === "conflict") {
        this.patch({ conflict: result.current, saving: false });
        return false;
      }
      this.patch({
        base: { ...(chosen ?? base), text: value, hash: result.hash },
        saving: false,
        conflict: undefined,
      });
      if (this.dirty) this.schedule();
      return !this.dirty;
    } catch (e) {
      const code = (e as { code?: string })?.code;
      this.patch({
        saving: false,
        error:
          code === "unencodable" ? t.encoding : code === "too_large" ? t.largeEdit : t.saveError,
      });
      return false;
    }
  }
}

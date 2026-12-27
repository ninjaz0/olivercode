import { type FSWatcher, watch } from "node:fs";
import { readdir } from "node:fs/promises";
import { ServiceError } from "@olivercode/contracts";
import { check, native, type Root, type Trust, validName } from "./paths.ts";

type Notify = (projectDir: string, paths: string[], failed?: boolean) => void;
interface Entry {
  root: Root;
  watcher: FSWatcher;
  count: number;
  timer?: NodeJS.Timeout;
  initial?: NodeJS.Timeout;
}

export class Watches {
  private closed = false;
  private active = new Map<string, Entry>();
  private trust: Trust;
  private notify: Notify;
  constructor(trust: Trust, notify: Notify) {
    this.trust = trust;
    this.notify = notify;
  }
  async start(projectDir: string, root: Root) {
    // FSEvents may coalesce the first additions with the creation of a new project
    // directory before its recursive stream is armed. Reconcile those names once.
    const before =
      process.platform === "darwin" && !this.active.has(projectDir)
        ? new Set(await readdir(native(root.dir)))
        : undefined;
    if (this.closed) throw new ServiceError("closed");
    check(root);
    const existing = this.active.get(projectDir);
    if (existing && root.dir === existing.root.dir) {
      check(existing.root);
      existing.count++;
      return;
    }
    if (existing) this.stop(projectDir, true);
    const paths = new Set<string>();
    let initialEvents = before ? new Set<string>() : undefined;
    let all = false;
    const failed = () => {
      if (this.active.get(projectDir) !== entry) return;
      this.stop(projectDir, true);
      this.notify(projectDir, [], true);
    };
    const flush = async () => {
      try {
        if (!(await this.trust(root.dir))) return failed();
        check(root);
        if (this.active.get(projectDir) !== entry) return;
        const batch = all ? [] : [...paths];
        all = false;
        paths.clear();
        entry.timer = undefined;
        this.notify(projectDir, batch);
      } catch {
        failed();
      }
    };
    let entry: Entry;
    try {
      const changed = (name: string | null) => {
        if (entry !== this.active.get(projectDir)) return;
        if (!name || paths.size >= 256) all = true;
        else {
          const path = name.replaceAll("\\", "/");
          if (
            path.split("/").every(validName) &&
            !path.split("/").at(-1)?.startsWith(".olivercode-")
          ) {
            paths.add(path);
            initialEvents?.add(path);
          } else return;
        }
        entry.timer ??= setTimeout(flush, 120);
      };
      const watcher = watch(native(root.dir), { recursive: true, persistent: false }, (_, name) =>
        changed(name),
      );
      watcher.on("error", failed);
      entry = { watcher, root, count: 1 };
      this.active.set(projectDir, entry);
      check(root);
      if (before)
        entry.initial = setTimeout(async () => {
          try {
            check(root);
            const after = new Set(await readdir(native(root.dir)));
            if (this.active.get(projectDir) !== entry) return;
            check(root);
            for (const name of before)
              if (!after.has(name) && !initialEvents?.has(name)) changed(name);
            for (const name of after)
              if (!before.has(name) && !initialEvents?.has(name)) changed(name);
            initialEvents = undefined;
          } catch {
            failed();
          }
        }, 200);
    } catch {
      this.stop(projectDir, true);
      throw new ServiceError("watch_failed");
    }
  }
  stop(projectDir: string, force = false) {
    const entry = this.active.get(projectDir);
    if (!entry || (!force && --entry.count > 0)) return;
    this.active.delete(projectDir);
    clearTimeout(entry.timer);
    clearTimeout(entry.initial);
    entry.watcher.close();
  }
  close() {
    this.closed = true;
    for (const dir of this.active.keys()) this.stop(dir, true);
  }
}

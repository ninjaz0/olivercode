import {
  parseRemoteInvite,
  type RemoteCall,
  type RemoteEntry,
  type RemoteGrant,
  type RemoteProject,
  type RemoteReply,
  type RemoteTask,
  type RemoteWelcome,
  remoteChunk,
  remoteImageCount,
  remoteImageLimit,
  remoteImageTypes,
} from "../../../packages/contracts/src/remote.ts";
import {
  capabilities,
  clockWarning,
  connect,
  type Device,
  invite,
  locator,
  remoteKey,
  remoteUUID,
  unsubscribe,
} from "./platform.ts";
import { openStore, type Storage } from "./storage.ts";
import { errors, words as w } from "./text.ts";

export type Reply<K extends RemoteReply["type"]> = Extract<RemoteReply, { type: K }>;
export type Write = Exclude<
  Extract<RemoteCall, { commandId: string }>,
  { type: "receipt" | "logout" }
>;
type Box = Extract<Write, { type: "set_box" }>;
export type Draft = {
  text: string;
  photos: { id: string; file: File }[];
  revision: string;
  projectId?: string;
  agentId?: string;
  permission?: RemoteTask["permission"];
};
export const blank = (): Draft => ({ text: "", photos: [], revision: remoteUUID() });
type Pending = {
  commandId: string;
  retryKey?: string;
  draft?: string;
  revision?: string;
  type: Write["type"];
  taskId?: string;
};
type Cache = {
  host: Pick<RemoteWelcome, "hostId" | "name" | "features">;
  grant: RemoteGrant;
  list?: Reply<"tasks">;
  last?: number;
  projects?: RemoteProject[];
  meters?: Reply<"usage">["meters"];
};
type Page = Reply<"conversation"> & { last: number; previous?: RemoteEntry[] };
export type Route = {
  page: "tasks" | "merge" | "usage" | "settings" | "new" | "detail";
  taskId?: string;
};
type State = {
  cache?: Cache;
  newList?: string;
  digits?: string;
  fatal?: string;
  toast?: string;
  wrongTime?: boolean;
  route: Route;
  detail?: Page;
  online: boolean;
  busy: boolean;
  syncing: boolean;
  drafts: Map<string, Draft>;
  offlineBox?: Box;
  pending?: Pending;
  upload?: number;
};
type Client = ReturnType<typeof connect>;
const initial = (): State => ({
  route: { page: "tasks" },
  online: false,
  busy: false,
  syncing: true,
  drafts: new Map(),
});
const terminal = ["unpaired", "pair_expired", "denied", "invalid_proof", "wrong_host", "pair_used"];

export const sensitive = (s: string) =>
  /-----BEGIN [^-]*PRIVATE KEY-----|\b(?:github_pat_|gh[pousr]_|sk-)[\w.-]{15,}|\bBearer\s+[\w.=/+-]{8,}|(?:password|authorization|api[_-]?key|access[_-]?token|cookie|secret|token)["']?\s*[:=]\s*["']?[^\s"']{6,}|#pair=[\w.-]{36,}/i.test(
    s,
  );
function combine(older: RemoteEntry[], recent: RemoteEntry[]) {
  const ids = new Set(recent.map((e) => e.entryId));
  return older.filter((e) => !ids.has(e.entryId) && (!("status" in e) || e.status !== "pending"));
}
// Keep the idempotency key across a lost response, without saving message text,
// answers or subscription endpoints as part of the receipt.
function operationKey(call: Write, revision?: string) {
  if (call.type === "subscription") return;
  return JSON.stringify({
    ...call,
    commandId: undefined,
    text: undefined,
    answer: call.type === "answer" ? call.answer !== null : undefined,
    revision,
  });
}
export class Phone {
  private db?: Storage;
  private client?: Client;
  private device?: Device;
  private controller = new AbortController();
  private channel =
    typeof BroadcastChannel === "function" ? new BroadcastChannel("oc-mobile") : undefined;
  private listeners = new Set<() => void>();
  private timer?: number;
  private generation = 0;
  private current?: RemoteWelcome;
  private target = locator;
  private closed = false;
  private retry = 0;
  private repeat?: Pending;
  private accepted = new Map<string, Pending>();
  private seen?: string;
  private state = initial();
  private inFlight = new Set<string>();
  snapshot = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private set(patch: Partial<State>) {
    if (this.closed) return;
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }
  toast = (toast?: string) => this.set({ toast });
  private save(key: string, value: unknown) {
    void this.db?.put(key, value).catch(() => this.toast(w.cache));
  }
  has = (feature: string) => !!this.state.cache?.host.features.includes(feature);
  can = (p: RemoteGrant["permissions"][number]) =>
    !!this.state.cache?.grant.permissions.includes(p);
  draft = (name: string, next: Draft) => {
    if (this.closed) return;
    const drafts = new Map(this.state.drafts);
    drafts.set(name, next);
    this.set({ drafts });
    this.save("drafts", new Map([...drafts].filter(([, d]) => !sensitive(d.text))));
  };
  canPastePair() {
    return capabilities.standalone && !this.closed && !this.client && !!this.state.fatal;
  }
  pastePair(value: string) {
    if (!this.canPastePair()) return false;
    let url: URL;
    try {
      url = new URL(value.trim());
    } catch {
      return false;
    }
    if (
      url.origin !== location.origin ||
      url.pathname !== "/" ||
      url.search ||
      url.username ||
      url.password
    )
      return false;
    const pair = parseRemoteInvite(url.hash);
    if (!pair) return false;
    this.set({ fatal: undefined, wrongTime: undefined });
    void this.start(pair);
    return true;
  }
  async start(pairing = invite) {
    try {
      this.db ??= await openStore();
      if (this.channel) this.channel.onmessage = () => this.end(w.removed, false);
      const saved = await this.db.get<Device>("current", "devices");
      let pending = await this.db.get<Device>("pending", "devices");
      if (pairing) {
        const { hostId, code, fingerprint } = pairing;
        pairing.code = "";
        const keys = await remoteKey(fingerprint);
        const d = { hostId, keys };
        const client = connect(d, this.controller.signal);
        const pair = await client.request({
          type: "pair",
          code,
          kind: "phone",
          name: capabilities.ios ? "iPhone / iPad" : "手机浏览器",
        });
        if (pair.type !== "pair") {
          this.set({ fatal: pair.type === "error" ? errors[pair.code] : w.connect });
          return;
        }
        pending = { ...d, digits: pair.request.digits };
        await this.db.put("pending", pending, "devices");
      }
      const device = pending ?? saved;
      if (!device) {
        this.set({ fatal: localStorage.getItem("oc-left") ? w.removed : w.connect });
        void clockWarning(this.controller.signal).then(
          (wrongTime) => this.set({ wrongTime }),
          () => {},
        );
        return;
      }
      this.device = device;
      this.client = connect(device, this.controller.signal);
      if (pending) this.set({ digits: pending.digits });
      else {
        const [cache, drafts, waiting, offlineBox] = await Promise.all([
          this.db.get<Cache>("cache"),
          this.db.get<Map<string, Draft>>("drafts"),
          this.db.get<Pending>("pending"),
          this.db.get<Box>("offlineBox"),
        ]);
        this.accepted = (await this.db.get<Map<string, Pending>>("accepted")) ?? new Map();
        this.repeat = await this.db.get<Pending>("repeat");
        if (cache && cache.host.hostId === device.hostId)
          this.set({ cache, drafts: drafts ?? new Map(), pending: waiting, offlineBox });
      }
      window.addEventListener("online", this.refresh);
      window.addEventListener("offline", this.disconnected);
      window.addEventListener("pageshow", (e) => {
        if (e.persisted) location.reload();
      });
      window.addEventListener("popstate", (e) =>
        this.navigate(e.state ?? { page: "tasks" }, false),
      );
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          this.presence(null);
          clearTimeout(this.timer);
        } else this.refresh();
      });
      this.refresh();
    } catch {
      this.set({ fatal: pairing ? w.noAddress : w.unlock });
    }
  }
  private async end(reason: string, notify = true) {
    if (this.closed) return;
    this.set({
      ...initial(),
      cache: undefined,
      detail: undefined,
      digits: undefined,
      fatal: reason,
      toast: undefined,
      pending: undefined,
      offlineBox: undefined,
    });
    this.closed = true;
    this.controller.abort();
    clearTimeout(this.timer);
    this.generation++;
    this.device = undefined;
    this.client = undefined;
    this.accepted.clear();
    this.repeat = undefined;
    localStorage.removeItem("oc-project");
    localStorage.removeItem("oc-filter");
    localStorage.setItem("oc-left", "1");
    if (notify) {
      this.channel?.postMessage("clear");
      if (capabilities.worker) navigator.serviceWorker.controller?.postMessage({ type: "clear" });
      void unsubscribe().catch(() => {});
      await this.db?.clear(undefined, true);
    }
    this.db?.stop();
  }
  async logout() {
    const client = this.client;
    if (!client || !confirm(w.disconnect)) return;
    const device = this.device;
    const done =
      device &&
      connect(device, new AbortController().signal)
        .request({ type: "logout", commandId: remoteUUID() })
        .catch(() => undefined);
    await this.end(w.left);
    await done;
  }
  navigate = (route: Route, push = true) => {
    if (this.closed) return;
    if (push) history.pushState(route, "", "/");
    const taskId = route.taskId;
    const same = taskId && taskId === this.state.route.taskId;
    this.set({
      route,
      detail: same ? this.state.detail : undefined,
      toast: this.state.pending ? this.state.toast : undefined,
    });
    if (taskId && this.can("details") && !same) {
      void this.db?.get<Page>(`task:${taskId}`).then((page) => {
        if (this.state.route.taskId === taskId && !this.state.detail && this.can("details"))
          this.set({ detail: page });
      });
    }
    if (this.seen !== taskId) this.presence(taskId ?? null);
    this.refresh();
  };
  back = () => (history.state ? history.back() : this.navigate({ page: "tasks" }, false));
  private disconnected = () => {
    if (this.closed) return;
    this.set({ online: false, syncing: false });
    clearTimeout(this.timer);
    this.generation++;
    this.timer = window.setTimeout(
      this.refresh,
      Math.min(16000, 800 * 2 ** Math.min(5, this.retry++)) * (0.7 + Math.random() * 0.6),
    );
  };
  private presence(id: string | null) {
    this.seen = id ?? undefined;
    if (!this.has("presence") || !this.can("progress") || !this.state.online) return;
    void this.client?.request({ type: "presence", taskId: id }).catch(() => {});
  }
  async query(call: RemoteCall) {
    if (!this.client || this.closed) throw new Error(w.removed);
    const r = await this.client.request(call);
    if (this.closed) throw new Error(w.removed);
    if (r.type === "error") {
      if (terminal.includes(r.code)) {
        if (r.code === "unpaired") await this.end(w.removed);
        else {
          if (r.code === "denied" || r.code === "pair_expired")
            await this.db?.put("pending", undefined, "devices");
          this.set({ fatal: errors[r.code], online: false });
        }
      }
      throw new Error(errors[r.code]);
    }
    return r;
  }
  refresh = () => {
    if (this.closed || !this.client || this.state.fatal) return;
    clearTimeout(this.timer);
    const gen = ++this.generation;
    void this.sync(gen).catch((e) => {
      if (this.generation !== gen || this.state.fatal) return;
      if (e instanceof Error && Object.values(errors).includes(e.message)) this.toast(e.message);
      this.disconnected();
    });
  };
  async locate(id: string) {
    this.target = id;
    this.refresh();
  }
  private async sync(gen: number) {
    const client = this.client;
    const device = this.device;
    if (!client || !device || !this.db) return;
    const outdated = () => gen !== this.generation || this.closed;
    if (!this.state.online || !this.current) {
      const welcome = await client.hello();
      if (outdated()) return;
      if (welcome.type === "error") {
        this.set({ fatal: errors[welcome.code], online: false });
        return;
      }
      this.current = welcome;
      this.set({ wrongTime: Math.abs(Date.now() - welcome.now) > 300000 });
    }
    const session = await client.request({ type: "session" });
    if (outdated()) return;
    if (session.type === "error") {
      if (session.code === "pending") {
        this.timer = window.setTimeout(this.refresh, 1000);
        return;
      }
      if (session.code === "unpaired") {
        if (!device.digits) await this.end(w.removed);
        else {
          await this.db.put("pending", undefined, "devices");
          this.set({ fatal: w.removed });
        }
        return;
      }
      if (terminal.includes(session.code) || session.code.startsWith("upgrade")) {
        await this.db.put("pending", undefined, "devices");
        this.set({ fatal: errors[session.code], online: false });
        return;
      }
      throw new Error(errors[session.code]);
    }
    if (session.type !== "session") throw new Error();
    const { grant } = session;
    let cache = this.state.cache;
    if (
      device.digits ||
      (cache &&
        (grant.deviceId !== cache.grant.deviceId || grant.revision !== cache.grant.revision))
    ) {
      const replacing = !!device.digits || cache?.grant.deviceId !== grant.deviceId;
      device.digits = undefined;
      this.channel?.postMessage("change");
      const drafts = replacing
        ? new Map<string, Draft>()
        : new Map(
            [...this.state.drafts].filter(
              ([id]) =>
                grant.permissions.includes("compose") &&
                (!grant.taskIds || grant.taskIds.includes(id)),
            ),
          );
      this.set({
        digits: undefined,
        cache: undefined,
        drafts,
        detail: undefined,
        pending: undefined,
        offlineBox: undefined,
      });
      this.accepted.clear();
      this.repeat = undefined;
      await this.db.clear(device);
      localStorage.removeItem("oc-left");
      this.save("drafts", drafts);
      cache = undefined;
    }
    if (outdated()) return;
    const { hostId, name, features } = this.current;
    cache = { ...cache, host: { hostId, name, features }, grant };
    this.set({ cache, online: true });
    if (this.state.pending && !this.inFlight.has(this.state.pending.commandId)) {
      const check = await this.query({ type: "receipt", commandId: this.state.pending.commandId });
      if (outdated()) return;
      if (check.type === "receipt") this.resolve(check);
    }
    const waiting = this.accepted.values().next().value;
    if (waiting) {
      const r = await this.query({ type: "receipt", commandId: waiting.commandId });
      if (outdated()) return;
      this.accepted.delete(waiting.commandId);
      if (r.type === "receipt" && r.status === "accepted")
        this.accepted.set(waiting.commandId, waiting);
      else if (r.type === "receipt" && r.status !== "done")
        this.toast(r.status === "failed" ? w.error : w.unclear);
      this.save("accepted", this.accepted);
    }
    if (this.target && this.has("notice")) {
      const link = await this.query({ type: "notice", locator: this.target });
      if (outdated()) return;
      this.target = undefined;
      if (link.type === "notice" && link.taskId) {
        this.navigate({ page: "detail", taskId: link.taskId });
        return;
      }
      this.toast(w.missing);
    }
    const { taskId, page } = this.state.route;
    const needDetail = !!taskId && this.can("details");
    const more = page === "new" || page === "usage";
    if (!this.can("progress")) this.toast(w.noProgress);
    else {
      const list = await this.query({ type: "tasks", cursor: cache.list?.cursor });
      if (outdated()) return;
      if (list.type === "tasks") {
        const allowed = new Set(list.tasks.map((t) => t.taskId));
        for (const item of cache.list?.tasks ?? [])
          if (!allowed.has(item.taskId)) this.save(`task:${item.taskId}`, undefined);
        cache.list = list;
        if (taskId && !allowed.has(taskId)) this.set({ detail: undefined, toast: w.missing });
        const b = this.state.offlineBox;
        if (b) {
          const t = list.tasks.find((task) => task.taskId === b.taskId);
          if (!t || t.turnId !== b.turnId || t.sidebarRevision !== b.expectedRevision) {
            this.dropBox();
            this.toast(w.timerConflict);
          }
        }
      }
      cache.last = Date.now();
    }
    this.set({ cache: { ...cache }, syncing: false });
    this.save("cache", cache);
    this.retry = 0;
    if (needDetail && cache.list?.tasks.some((t) => t.taskId === taskId)) {
      this.presence(taskId);
      const old = this.state.detail;
      const r = await this.query({ type: "conversation", taskId, cursor: old?.cursor });
      if (outdated()) return;
      if (r.type === "conversation") {
        const detail = {
          ...r,
          last: Date.now(),
          previous: old?.previous ? combine(old.previous, r.entries) : undefined,
        };
        this.set({ detail });
        this.save(`task:${taskId}`, detail);
      } else if (r.type === "unchanged" && old) this.set({ detail: { ...old, last: Date.now() } });
    }
    if (
      !grant.taskIds &&
      this.can("compose") &&
      this.has("projects") &&
      (!cache.projects || page === "new")
    ) {
      const r = await this.query({ type: "projects" }).catch(() => undefined);
      if (outdated()) return;
      if (r?.type === "projects") cache.projects = r.projects;
      else if (page === "new") this.toast(w.error);
    }
    if (
      !grant.taskIds &&
      this.can("details") &&
      this.has("usage") &&
      (!cache.meters || page === "usage")
    ) {
      const r = await this.query({ type: "usage" }).catch(() => undefined);
      if (outdated()) return;
      if (r?.type === "usage") cache.meters = r.meters;
      else if (page === "usage") this.toast(w.error);
    }
    if (!outdated()) {
      this.set({ cache: { ...cache } });
      if (more || cache.meters || cache.projects) this.save("cache", cache);
      if (!document.hidden)
        this.timer = window.setTimeout(
          this.refresh,
          this.state.pending ? 1100 : needDetail ? 2200 : 3400,
        );
    }
  }
  async older() {
    const old = this.state.detail;
    if (!old) return;
    const before = old.nextBefore ?? old.entries[0]?.entryId;
    if (!before) return;
    try {
      const r = await this.query({ type: "conversation", taskId: old.task.taskId, before });
      if (r.type !== "conversation" || this.state.detail?.cursor.mark !== old.cursor.mark) return;
      const previous = combine([...r.entries, ...(old.previous ?? [])], old.entries);
      const detail = {
        ...old,
        older: r.older,
        nextBefore: r.nextBefore ?? r.entries[0]?.entryId,
        previous,
      };
      this.set({ detail });
      this.save(`task:${old.task.taskId}`, detail);
    } catch {
      this.toast(w.error);
    }
  }
  dropBox() {
    this.set({ offlineBox: undefined });
    this.save("offlineBox", undefined);
  }
  private resolve(r: Reply<"receipt">) {
    const p = this.state.pending;
    if (!p || p.commandId !== r.commandId) return;
    if (r.status === "accepted") {
      this.accepted.set(r.commandId, p);
      this.save("accepted", this.accepted);
    }
    const done = r.status === "done" || r.status === "accepted";
    if (r.status === "unknown" && p.retryKey) this.repeat = p;
    else if (this.repeat?.commandId === p.commandId) this.repeat = undefined;
    this.save("repeat", this.repeat);
    if (done && p.type === "create" && this.state.route.page === "new") {
      localStorage.removeItem("oc-filter");
      history.replaceState(null, "", "/");
      this.set({ route: { page: "tasks" }, newList: p.commandId });
    }
    this.set({
      pending: undefined,
      toast:
        r.status === "accepted"
          ? w.pending
          : done
            ? w.done
            : r.error
              ? errors[r.error]
              : r.status === "unknown" && r.received === false
                ? w.notReceived
                : r.status === "failed" || r.status === "conflict"
                  ? w.error
                  : w.unclear,
    });
    this.save("pending", undefined);
    if (done && p.draft && this.state.drafts.get(p.draft)?.revision === p.revision)
      this.draft(p.draft, blank());
    if (done && p.commandId === this.state.offlineBox?.commandId) this.dropBox();
  }
  async write(call: Write, draftName?: string) {
    if (this.state.pending || this.state.busy || this.closed) return;
    if (!this.state.online) {
      if (call.type === "set_box") {
        if (this.state.offlineBox) {
          this.toast(w.alreadyHeld);
          return;
        }
        this.set({ offlineBox: call, toast: undefined });
        this.save("offlineBox", call);
      } else this.toast(w.offlineWrite);
      return;
    }
    const draft = draftName ? this.state.drafts.get(draftName) : undefined;
    const retryKey = operationKey(call, draft?.revision);
    if (retryKey && this.repeat?.retryKey === retryKey) call.commandId = this.repeat.commandId;
    const id = call.commandId;
    const pending = {
      commandId: id,
      retryKey,
      type: call.type,
      draft: draftName,
      revision: draft?.revision,
      taskId: "taskId" in call ? call.taskId : undefined,
    };
    this.inFlight.add(id);
    this.set({ busy: true, toast: undefined });
    try {
      if ((call.type === "send" || call.type === "create") && draft?.photos.length) {
        call.images = [];
        for (const photo of draft.photos) {
          await this.upload(photo);
          call.images.push(photo.id);
        }
      }
      await this.db?.put("pending", pending);
      this.set({ pending, upload: undefined });
      const r = await this.client?.request(call);
      if (!r || this.closed) return;
      if (r.type === "error") {
        if (r.code === "unpaired") {
          await this.end(w.removed);
          return;
        }
        this.set({ pending: undefined, toast: errors[r.code] });
        this.save("pending", undefined);
      } else if (r.type === "receipt") this.resolve(r);
    } catch (e) {
      if (e instanceof Error && Object.values(errors).includes(e.message)) this.toast(e.message);
      else {
        this.toast(this.state.pending ? w.sync : w.saved);
        this.disconnected();
      }
    } finally {
      this.inFlight.delete(id);
      this.set({ busy: false, upload: undefined });
      this.refresh();
    }
  }
  private async upload({ id, file }: Draft["photos"][number]) {
    const base = {
      type: "upload" as const,
      imageId: id,
      mimeType: remoteImageTypes.parse(file.type),
      size: file.size,
    };
    let r = await this.query({ ...base, offset: 0 });
    while (r.type === "upload" && r.offset < file.size) {
      const offset = r.offset;
      this.set({ upload: Math.round((offset / file.size) * 100) });
      const blob = file.slice(offset, offset + remoteChunk);
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject();
        reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
        reader.readAsDataURL(blob);
      });
      r = await this.query({ ...base, offset, data });
      if (r.type !== "upload" || r.offset !== offset + blob.size) throw new Error();
    }
    if (r.type !== "upload" || r.offset !== file.size) throw new Error();
  }
  attach(name: string, files: File[], text?: string) {
    const d = this.state.drafts.get(name) ?? blank();
    if (
      files.length + d.photos.length > remoteImageCount ||
      files.some(
        (f) => !remoteImageTypes.safeParse(f.type).success || !f.size || f.size > remoteImageLimit,
      )
    ) {
      this.toast(w.badImage);
      return;
    }
    this.draft(name, {
      ...d,
      text: text ? [d.text, text].filter(Boolean).join("\n") : d.text,
      revision: remoteUUID(),
      photos: [...d.photos, ...files.map((file) => ({ id: remoteUUID(), file }))],
    });
  }
}

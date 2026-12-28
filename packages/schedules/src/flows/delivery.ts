import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { credential, type FlowHook, type FlowValues } from "@olivercode/contracts";
import { type FlowStore, week } from "./store.ts";

export const byteLimit = 1024 * 1024;
const sensitive =
  /(?:password|passwd|secrets?|token|authorization|cookies?|credentials?|privatekey|apikey|signature|accesskey|sessionid|密码|密钥|令牌)$/i;
const secret =
  /(?:\b(?:Bearer\s+\S+|gh[pousr]_[\w-]{20,}|github_pat_[\w-]{24,}|sk-[\w-]{20,})|-----BEGIN [A-Z ]*PRIVATE KEY-----|[?&](?:token|key|password|signature)=)/i;
export const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

function values(body: unknown, path: string) {
  let nodes = [body];
  let masked = false;
  for (const part of path.replace(/^body\./, "").split(".")) {
    if (sensitive.test(part.replace(/[_-]/g, ""))) masked = true;
    const next: unknown[] = [];
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      if (part === "*" && Array.isArray(node)) {
        for (const value of node) next.push(value);
      } else if (part !== "*" && Object.hasOwn(node, part))
        next.push((node as Record<string, unknown>)[part]);
    }
    nodes = next;
  }
  return nodes.flatMap((node) =>
    typeof node === "string" || typeof node === "number" || typeof node === "boolean"
      ? [masked || credential.test(String(node)) || secret.test(String(node)) ? "••••" : node]
      : [],
  );
}
function matches(body: unknown, c: FlowHook["conditions"][number]) {
  const items = values(body, c.path).map(String);
  switch (c.op) {
    case "exists":
      return items.length > 0;
    case "not":
      return items.length > 0 && !items.includes(c.value);
    case "in":
      return c.value.split(",").some((v) => items.includes(v.trim()));
    case "prefix":
      return items.some((v) => v.startsWith(c.value));
    case "equals":
      return items.includes(c.value);
  }
}
export function selectFields(hook: FlowHook, raw: Buffer) {
  // Keep identifiers that exceed Number.MAX_SAFE_INTEGER byte-for-byte.
  const body: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(raw),
    (_key: string, value: unknown, context?: { source: string }) =>
      typeof value === "number" &&
      !Number.isSafeInteger(value) &&
      context &&
      /^-?\d+$/.test(context.source)
        ? context.source
        : value,
  );
  const index = hook.conditions.findIndex((c) => !matches(body, c));
  if (index !== -1) return { filter: index + 1 };
  const input: FlowValues = {};
  let length = 0;
  for (const f of hook.fields) {
    const list = values(body, f.path);
    if (!list.length && f.required) return { missing: f.name };
    if (list.length) {
      const value = list.length > 1 ? list.join("、") : (list[0] ?? null);
      length += JSON.stringify(value).length;
      if (length > 120000) return { tooLong: true };
      input[f.name] = value;
    }
  }
  const event = hook.eventPath ? values(body, hook.eventPath)[0] : undefined;
  const object = hook.merge ? values(body, hook.merge.path)[0] : undefined;
  if (hook.eventPath && (event === undefined || event === "" || event === "••••"))
    return { missing: hook.eventPath };
  if (hook.merge && (object === undefined || object === "" || object === "••••"))
    return { missing: hook.merge.path };
  if (JSON.stringify(input).length > 120000) return { tooLong: true };
  return {
    input,
    event: digest(event === undefined ? raw : String(event)),
    object: object === undefined ? undefined : digest(String(object)),
  };
}
export function verify(hook: FlowHook, key: string, signature: string | undefined, raw: Buffer) {
  if (!signature?.startsWith(hook.prefix)) return false;
  const expected = createHmac("sha256", key).update(raw).digest(hook.encoding);
  const supplied = signature.slice(hook.prefix.length);
  const value = Buffer.from(hook.encoding === "hex" ? supplied.toLowerCase() : supplied);
  return expected.length === value.length && timingSafeEqual(Buffer.from(expected), value);
}

// Accepting, deduplicating and remembering the pending delivery are a single transaction.
// This boundary knows nothing about servers, addresses, forwarded headers or UI credentials.
export class Inbox {
  readonly store: FlowStore;
  constructor(store: FlowStore) {
    this.store = store;
    store.db.exec(`
   CREATE TABLE IF NOT EXISTS deliveries(id INTEGER PRIMARY KEY,flow TEXT,kind TEXT,body TEXT);
   CREATE INDEX IF NOT EXISTS recent_delivery ON deliveries(flow,kind);
   CREATE TABLE IF NOT EXISTS dedupe(flow TEXT,event TEXT,at INTEGER,PRIMARY KEY(flow,event));
   CREATE TABLE IF NOT EXISTS windows(id INTEGER PRIMARY KEY,flow TEXT,revision INTEGER,object TEXT,event TEXT,until INTEGER,body TEXT);
  `);
  }
  log(
    flow: string,
    status: "received" | "merged" | "filtered" | "duplicate" | "rejected" | "started",
    reason?: string,
    until?: number,
    runId?: string,
  ) {
    const kind =
      status === "duplicate" || status === "filtered" || status === "rejected" ? status : "normal";
    const { db } = this.store;
    db.prepare("INSERT INTO deliveries(flow,kind,body) VALUES(?,?,?)").run(
      flow,
      kind,
      JSON.stringify({ at: this.store.now(), status, reason, until, runId }),
    );
    db.prepare(
      "DELETE FROM deliveries WHERE id IN (SELECT id FROM deliveries WHERE flow=? AND kind=? ORDER BY id DESC LIMIT -1 OFFSET ?)",
    ).run(flow, kind, kind === "normal" ? 50 : 20);
  }
  reject(id: string, reason: string, status = 400) {
    this.store.tx(() => this.log(id, "rejected", reason));
    return status;
  }
  accept(id: string, revision: number, raw: Buffer) {
    const {
      definition: { trigger },
      enabled,
    } = this.store.flow(id, revision);
    if (!enabled || !this.store.preferences.enabled || trigger.kind !== "hook") return 404;
    if (raw.length > byteLimit) return this.reject(id, "too_large", 413);
    let selected: ReturnType<typeof selectFields>;
    try {
      selected = selectFields(trigger, raw);
    } catch {
      return this.reject(id, "bad_json");
    }
    const { input, event, object } = selected;
    if (selected.tooLong) return this.reject(id, "message_too_long", 413);
    const { db } = this.store,
      now = this.store.now();
    return this.store.tx(() => {
      if (!input || !event) {
        if (selected.filter) {
          this.log(id, "filtered", `condition:${selected.filter}`);
          return 202;
        }
        this.log(id, "rejected", `missing:${selected.missing}`);
        return 422;
      }
      db.prepare("DELETE FROM dedupe WHERE at<=?").run(now - week);
      if (db.prepare("SELECT 1 FROM dedupe WHERE flow=? AND event=?").get(id, event)) {
        this.log(id, "duplicate");
        return 200;
      }
      const existing =
        object &&
        db
          .prepare(
            "SELECT id,until FROM windows WHERE flow=? AND revision=? AND object=? AND until>?",
          )
          .get(id, revision, object, now);
      const count = db
        .prepare("SELECT count(*) AS n FROM dedupe WHERE flow=? AND at>?")
        .get(id, now - 60000);
      const queued = db
        .prepare(
          "SELECT (SELECT count(*) FROM windows WHERE flow=?) + (SELECT count(*) FROM runs WHERE active=1 AND flow=?) AS n",
        )
        .get(id, id);
      if (Number(count?.n) >= 60 || (!existing && Number(queued?.n) >= 20)) {
        this.log(id, "rejected", "limited");
        return 429;
      }
      db.prepare("INSERT INTO dedupe VALUES(?,?,?)").run(id, event, now);
      if (existing) {
        db.prepare("UPDATE windows SET body=?,event=? WHERE id=?").run(
          JSON.stringify(input),
          event,
          Number(existing.id),
        );
        this.log(id, "merged", undefined, Number(existing.until));
      } else {
        const until = now + (trigger.merge?.seconds ?? 0) * 1000;
        db.prepare(
          "INSERT INTO windows(flow,revision,object,event,until,body) VALUES(?,?,?,?,?,?)",
        ).run(id, revision, object ?? null, event, until, JSON.stringify(input));
        this.log(id, "received", undefined, until);
      }
      return 202;
    });
  }
  due() {
    const { db } = this.store;
    for (const row of db.prepare("SELECT * FROM windows ORDER BY until").all()) {
      if (Number(row.until) > this.store.now()) return Number(row.until);
      const id = String(row.flow);
      this.store.tx(() => {
        const flow = this.store.flow(id);
        if (
          flow.revision === row.revision &&
          flow.enabled &&
          flow.definition.trigger.kind === "hook"
        ) {
          const run = this.store.start(
            flow,
            "hook",
            `hook:${id}:${row.event}:${row.until}`,
            JSON.parse(String(row.body)),
          );
          this.log(id, "started", undefined, undefined, run.runId);
        } else this.log(id, "rejected", "changed");
        db.prepare("DELETE FROM windows WHERE id=?").run(Number(row.id));
      });
    }
    return Infinity;
  }
}

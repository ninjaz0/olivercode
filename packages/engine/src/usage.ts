import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AgentEvent } from "@olivercode/agents";
import type {
  PriceRule,
  Query,
  Task,
  TaskState,
  Usage,
  UsageAmount,
  UsageReport,
} from "@olivercode/contracts";
import { selection } from "@olivercode/usage";
import { modelPrice, priceBand, prices, quote } from "./prices.ts";
import { active } from "./state.ts";
import type { Store, TurnRecord } from "./store.ts";

type Identity = Pick<Task, "agentId" | "modelId" | "configOptions" | "sideOf" | "delegate">;
type UsageQuery = Extract<Query, { type: "usage" }>;
interface Count {
  model?: string;
  inferred?: boolean;
  speed?: string;
  band?: string;
  total: number;
  input?: number;
  cached?: number;
  written?: number;
  output?: number;
}
interface Snapshot {
  sum: Count;
  models?: Count[];
}
export interface Measurements {
  calls?: Count[];
  result?: Count[];
  snapshot?: Snapshot | null;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function modelId(value: unknown) {
  // Never keep an arbitrary display string, filename or provider metadata after deletion.
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:+[\]-]{0,127}$/.test(value)
    ? value
    : undefined;
}

function currentSpeed(task: Identity) {
  const speed = task.configOptions.find(
    (c) => c.category === "speed" || c.id === "fast-mode" || c.id === "fast",
  )?.currentValue;
  if (speed === true || speed === "on" || speed === "fast" || speed === "priority") return "fast";
  if (speed === "ultrafast") return speed;
  if (speed === false || speed === "off" || speed === "standard") return "standard";
  return "unknown";
}

function currentModel(task: Identity) {
  const option = task.configOptions.find((c) => c.category === "model" && c.type === "select");
  return modelId(option?.currentValue ?? task.modelId);
}

function integer(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

// Both peers include cache reads and writes in ACP input, but split them
// out of inputTokens in _meta.quota. Reasoning is already part of output.
function read(data: unknown, quota = false, model?: string): Count | undefined {
  if (!object(data)) return;
  const { totalTokens: total, outputTokens: output } = data;
  const cached = quota ? data.cachedInputTokens : data.cachedReadTokens;
  const written = quota
    ? (data.cacheWriteInputTokens ?? data.cachedWriteTokens)
    : data.cachedWriteTokens;
  let input = data.inputTokens;
  if (![input, output, cached, written].every((v) => v == null || integer(v))) return;
  if (quota && integer(input)) input += Number(cached ?? 0) + Number(written ?? 0);
  const sum = integer(input) && integer(output) ? input + output : undefined;
  const tokens = total ?? sum;
  if (!integer(tokens) || (sum !== undefined && tokens !== sum)) return;
  if ((integer(input) && input > tokens) || (integer(output) && output > tokens)) return;
  if (Number(cached ?? 0) + Number(written ?? 0) > (integer(input) ? input : tokens)) return;
  return {
    model,
    total: tokens,
    input: integer(input) ? input : undefined,
    output: integer(output) ? output : undefined,
    cached: integer(cached) ? cached : undefined,
    written: integer(written) ? written : undefined,
  };
}

const totalOf = (list: Count[]) => list.reduce((n, item) => n + item.total, 0);
function split(value: unknown, quota: boolean) {
  if (!Array.isArray(value) || !value.length) return;
  const models = new Map<string, Count>();
  for (const item of value) {
    if (!object(item)) return;
    const id = modelId(item.model) ?? "unknown";
    if (models.has(id)) return;
    const count = read(quota ? item.token_count : item.usage, quota, id);
    if (!count) return;
    models.set(id, count);
  }
  return [...models.values()];
}

function snapshot(data: unknown): Snapshot | undefined {
  const sum = read(data);
  if (!sum || !object(data)) return;
  const models = split(data.models, false);
  if (Array.isArray(data.models) && data.models.length)
    sum.model = models?.length === 1 ? models[0]?.model : "unknown";
  return { sum, models: models && totalOf(models) === sum.total ? models : undefined };
}

export function observeUsage(row: TurnRecord, usage: Usage) {
  if (usage.cumulativeUsage === undefined) return;
  const next = snapshot(usage.cumulativeUsage);
  if (next || usage.cumulativeUsage === null) {
    row.measurements ??= {};
    row.measurements.snapshot = next ?? null;
  }
}

function addCall(calls: Count[], call: Count) {
  const fields = ["input", "output", "cached", "written"] as const;
  const existing = calls.find(
    (c) =>
      c.model === call.model &&
      c.inferred === call.inferred &&
      c.speed === call.speed &&
      c.band === call.band &&
      !!c.written === !!call.written &&
      fields.every((k) => (c[k] === undefined) === (call[k] === undefined)),
  );
  if (!existing) {
    calls.push(call);
    return;
  }
  existing.total += call.total;
  for (const k of fields)
    if (existing[k] !== undefined && call[k] !== undefined) existing[k] += call[k];
}

export function observeTokens(
  db: Store,
  task: Task,
  event: Extract<AgentEvent, { type: "tokens" }>,
) {
  const row = db.get("turns", task.turnId);
  if (!row) return;
  row.measurements ??= {};
  const meter = row.measurements;
  if (event.source === "call") {
    const model = event.model == null ? currentModel(task) : (modelId(event.model) ?? "unknown");
    const call = read(event.usage, false, model);
    if (!call) return;
    call.inferred = event.model == null;
    call.speed = currentSpeed(task);
    call.band = priceBand(task.agentId, call.input, true);
    meter.calls ??= [];
    addCall(meter.calls, call);
  } else if (event.source === "session") {
    observeUsage(row, event.usage);
  } else {
    if (!object(event.quota)) return;
    const rows = event.quota.model_usage;
    const models = split(rows, true);
    const fallback = Array.isArray(rows) && rows.length ? "unknown" : currentModel(task);
    const flat = read(event.quota.token_count, true, fallback);
    // Claude's model rows may also cover compaction and child calls.
    meter.result = models && totalOf(models) >= (flat?.total ?? 0) ? models : flat && [flat];
    if (!meter.result) return;
  }
  // Survives a crash, but never creates an entry or alters the context meter.
  db.put("turns", task.turnId, row, task.taskId);
}

function difference(value: Count, previous: Count): Count | undefined {
  const delta = { ...value };
  for (const key of ["total", "input", "output", "cached", "written"] as const) {
    const a = value[key];
    const b = previous[key];
    if (a !== undefined && b !== undefined) {
      if (a < b) return value; // The peer reset its running total.
      delta[key] = a - b;
    } else if (key !== "total") delete delta[key];
  }
  if (delta.input !== undefined && (delta.cached ?? 0) + (delta.written ?? 0) > delta.input) return;
  return delta;
}

function increment(next: Snapshot, previous?: Snapshot): Count[] {
  if (!previous) return next.models ?? [next.sum];
  const sum = difference(next.sum, previous.sum);
  if (!sum) return [];
  if (next.models && previous.models) {
    const before = new Map(previous.models.map((c) => [c.model, c]));
    const models: Count[] = [];
    for (const c of next.models) {
      const old = before.get(c.model);
      const diff = old ? difference(c, old) : c;
      if (diff?.total) models.push(diff);
    }
    if (models.length && totalOf(models) === sum.total) return models;
  }
  return [sum];
}

function complete(c: Count) {
  return c.input !== undefined && c.output !== undefined && c.cached !== undefined;
}

function selectCounts(meter: Measurements, baseline: Snapshot | null | undefined, agent: string) {
  const { result, calls, snapshot } = meter;
  if (!calls?.length)
    return result ?? (snapshot && baseline !== null ? increment(snapshot, baseline) : []);
  if (!result) return calls;

  // The summary can include unobserved calls. On a resumed Claude session
  // it can instead omit child calls, even ones that used the same model.
  // The two sources overlap, so always choose a single set of counts.
  const observed = totalOf(calls);
  const reported = totalOf(result);
  if (reported > observed) return result;
  if (observed > reported) return agent === "claude" || !reported ? calls : result;
  if (
    result.every(complete) &&
    (!calls.every(complete) ||
      (calls.some((c) => c.written === undefined) && result.every((c) => c.written !== undefined)))
  )
    return result;
  if (calls.every((c) => c.inferred)) {
    if (result.length > 1) return result;
    if (result[0]?.model) {
      for (const c of calls) c.model = result[0].model;
    }
  }
  return calls;
}

const hour = 3_600_000;

export const usageSchema = `
  CREATE TABLE IF NOT EXISTS usage_turns (
    id INTEGER PRIMARY KEY, turn TEXT UNIQUE NOT NULL, task TEXT NOT NULL, at INTEGER NOT NULL,
    agent TEXT NOT NULL, model TEXT, done INTEGER NOT NULL, session TEXT, snapshot TEXT
  );
  CREATE INDEX IF NOT EXISTS usage_time ON usage_turns(at);
  CREATE INDEX IF NOT EXISTS usage_done ON usage_turns(task,at) WHERE done=1;
  CREATE INDEX IF NOT EXISTS usage_session ON usage_turns(session,id) WHERE session IS NOT NULL;
  CREATE TABLE IF NOT EXISTS usage_parts (
    turn INTEGER NOT NULL REFERENCES usage_turns(id), model TEXT, band TEXT NOT NULL, speed TEXT NOT NULL,
    tokens INTEGER NOT NULL, input INTEGER, cached INTEGER, output INTEGER, written INTEGER
  );
  CREATE INDEX IF NOT EXISTS usage_owner ON usage_parts(turn);
  CREATE TABLE IF NOT EXISTS usage_hours (
    at INTEGER NOT NULL, agent TEXT NOT NULL, model TEXT NOT NULL, band TEXT NOT NULL,
    speed TEXT NOT NULL, fields TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 1,
    tokens INTEGER, input INTEGER, cached INTEGER, output INTEGER, written INTEGER,
    PRIMARY KEY(at,agent,model,band,speed,fields)
  ) WITHOUT ROWID;`;

function key(...ids: string[]) {
  return createHash("sha256").update(JSON.stringify(ids)).digest("base64url");
}

export function usageStore(db: DatabaseSync) {
  const prior = db.prepare(
    "SELECT snapshot FROM usage_turns WHERE session=? ORDER BY id DESC LIMIT 1",
  );
  const previousHit = db.prepare(`SELECT 1 FROM usage_parts
    WHERE turn=(SELECT CASE WHEN done=1 THEN id END FROM usage_turns WHERE session=? ORDER BY id DESC LIMIT 1)
    AND model IS ? AND cached>0 LIMIT 1`);
  const insert = db.prepare(`INSERT INTO usage_turns(turn,task,at,agent,model,done,session,snapshot)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(turn) DO NOTHING`);
  const part =
    db.prepare(`INSERT INTO usage_parts(turn,model,band,speed,tokens,input,cached,output,written)
    VALUES (?,?,?,?,?,?,?,?,?)`);

  const hourly = db.prepare(`INSERT INTO usage_hours
    (at,agent,model,band,speed,fields,tokens,input,cached,output,written)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET
    n=n+1, tokens=tokens+excluded.tokens, input=input+excluded.input,
    cached=cached+excluded.cached, output=output+excluded.output, written=written+excluded.written`);

  function finish(task: Identity, row: TurnRecord, state: TaskState) {
    const { turn, plan } = row;
    if (plan.awaitingPrompt) return;
    const agentId = modelId(task.agentId) ?? "unknown";
    const meter = row.measurements ?? { snapshot: snapshot(turn.usage?.cumulativeUsage) };
    const session = turn.sessionId && key(turn.taskId, agentId, turn.sessionId);
    // No predecessor on a resumed session means we cannot separate its history.
    let baseline: Snapshot | null | undefined;
    if (plan.sessionId || plan.cursor) {
      const last = session && !plan.cursor && prior.get(session)?.snapshot;
      baseline = typeof last === "string" && last ? JSON.parse(last) : null;
    }
    const counts = selectCounts(meter, baseline, agentId);
    const fallback = currentModel(task);
    const done =
      state === "completed" &&
      !task.sideOf &&
      !task.delegate &&
      !turn.helperNotice &&
      !plan.compact;
    if (done && session && counts.length && counts.every((c) => c.cached !== undefined)) {
      const warm = counts.some((c) => !!c.cached || !!c.written);
      // An omitted field, a fresh prefix or a model change isn't evidence of a missed read.
      const missed =
        !!plan.sessionId &&
        !plan.cursor &&
        counts.every((c) => c.cached === 0) &&
        counts.some(
          (c) =>
            (c.input ?? 0) > 0 &&
            (c.model ?? fallback) !== "unknown" &&
            previousHit.get(session, c.model ?? fallback ?? null),
        );
      if (warm || missed) turn.cache = { warm, missed };
    }
    const saved = insert.run(
      key(turn.turnId),
      key(turn.taskId),
      turn.startedAt,
      agentId,
      counts.length === 1 ? (counts[0]?.model ?? fallback ?? null) : (fallback ?? null),
      Number(done),
      session ?? null,
      meter.snapshot ? JSON.stringify(meter.snapshot) : null,
    );
    delete row.measurements;
    if (!saved.changes) return;
    // Roll up complete UTC hours in the same transaction. Keep nulls
    // distinct from zeros and separate writes that may lack a list price.
    const at = turn.startedAt - (turn.startedAt % hour);
    if (!counts.length) hourly.run(at, agentId, "", "", "", "", null, null, null, null, null);
    for (const c of counts) {
      const model = c.model ?? fallback;
      const band = c.band ?? priceBand(agentId, c.input, false);
      const speed = c.speed ?? currentSpeed(task);
      const values = [
        c.total,
        c.input ?? null,
        c.cached ?? null,
        c.output ?? null,
        c.written ?? null,
      ];
      part.run(saved.lastInsertRowid, model ?? null, band, speed, ...values);
      const fields = values.map((n) => (n === null ? "-" : "+")).join("") + (c.written ? "w" : "");
      hourly.run(at, agentId, model ?? "", band, speed, fields, ...values);
    }
  }

  return {
    finish,
    report: (query: UsageQuery, jobs?: UsageReport["smallJobs"], rules?: PriceRule[]) =>
      report(db, query, jobs, rules),
  };
}

// Read only the first batch's own records. A switch divider belongs to
// the *preceding* turn, and one task can have several of them in a row.
export function backfillUsage(db: DatabaseSync) {
  const usage = usageStore(db);
  const snapshots = new Map<string, Snapshot | null>();
  const identities = new Map<string, Identity>();
  const changes = new Map<string, { agentId: string; modelId?: string }>();
  const switched = new Set<string>();
  function remember(id: string, value: unknown) {
    if (value === null) snapshots.set(id, null);
    const valid = snapshot(value);
    if (valid) snapshots.set(id, valid);
  }
  // The last context-only update may have overwritten a cumulative one.
  for (const { body } of db
    .prepare(`SELECT body FROM events WHERE
    body->>'type'='task' OR (body->>'type'='entry' AND body->>'$.entry.kind'='usage')
    ORDER BY seq`)
    .iterate()) {
    const { task, entry } = JSON.parse(String(body));
    if (task && (active(task.state) || !identities.has(task.turnId))) {
      // Prefer options seen during execution. A later task event may already
      // describe a different AI chosen after this turn ended.
      identities.set(task.turnId, {
        agentId: task.agentId,
        modelId: task.modelId,
        configOptions: active(task.state) ? (task.configOptions ?? []) : [],
      });
    }
    if (entry) remember(entry.turnId, entry.usage?.cumulativeUsage);
  }
  for (const { body } of db
    .prepare(`SELECT body FROM records WHERE bucket='entries'
    AND body->>'kind' IN ('divider','usage') ORDER BY rowid`)
    .iterate()) {
    const entry = JSON.parse(String(body));
    if (entry.kind === "usage") remember(entry.turnId, entry.usage?.cumulativeUsage);
    if (entry.divider === "agent_changed" && entry.agentId) {
      switched.add(entry.taskId);
      changes.set(entry.turnId, { agentId: entry.agentId, modelId: entry.modelId });
    }
  }
  const current = new Map<string, { agentId: string; modelId?: string }>();
  for (const record of db
    .prepare(`SELECT r.body, t.body->>'agentId' AS agent, t.body->>'modelId' AS model, t.body->>'sideOf' AS sideOf, t.body->'delegate' AS delegate,
    c.body->>'$.command.type' AS kind, c.body->>'$.command.agentId' AS initialAgent,
    c.body->>'$.command.modelId' AS initialModel FROM records r
    LEFT JOIN records t ON t.bucket='tasks' AND t.id=r.owner
    LEFT JOIN records c ON c.bucket='commands' AND c.id=r.body->>'$.plan.commandId'
    WHERE r.bucket='turns' ORDER BY r.rowid`)
    .iterate()) {
    const row: TurnRecord = JSON.parse(String(record.body));
    const { turn, plan } = row;
    const { taskId, turnId, state } = turn;
    const running = identities.get(turnId);
    const known = running ?? current.get(taskId);
    const identity =
      record.kind === "create" && typeof record.initialAgent === "string"
        ? { agentId: record.initialAgent, modelId: modelId(record.initialModel) }
        : (known ??
          (switched.has(taskId) || !record.agent
            ? { agentId: "unknown" }
            : { agentId: String(record.agent), modelId: modelId(record.model) }));
    current.set(taskId, changes.get(turnId) ?? identity);
    // Imported transcripts have no local execution. Open turns are settled
    // by Ledger.interrupt in the next transaction, including queued ones.
    if (!plan.commandId || state === "queued" || active(state)) continue;
    remember(turnId, turn.usage?.cumulativeUsage);
    row.measurements = { snapshot: snapshots.get(turnId) };
    const configOptions =
      running?.agentId === identity.agentId ? (running?.configOptions ?? []) : [];
    usage.finish(
      {
        ...identity,
        configOptions,
        sideOf: typeof record.sideOf === "string" ? record.sideOf : undefined,
        delegate: typeof record.delegate === "string" ? JSON.parse(record.delegate) : undefined,
      },
      row,
      state,
    );
  }
}

const empty = (): UsageAmount => ({ input: 0, cached: 0, output: 0 });
function add(amount: UsageAmount, part: UsageAmount) {
  if (part.incomplete || amount.incomplete) {
    amount.totalTokens =
      (amount.totalTokens ?? amount.input + amount.output) +
      (part.totalTokens ?? part.input + part.output);
    amount.incomplete = true;
  }
  amount.input += part.input;
  amount.cached += part.cached;
  amount.output += part.output;
  if (part.cost !== undefined) amount.cost = (amount.cost ?? 0) + part.cost;
}

function interval(at: number, bucket: UsageQuery["bucket"]) {
  const date = new Date(at);
  if (bucket === "hour") {
    // setMinutes(0) would collapse the repeated hour when daylight saving ends.
    const start =
      at - date.getMinutes() * 60000 - date.getSeconds() * 1000 - date.getMilliseconds();
    return [start, start + hour] as const;
  }
  const start = date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + 1);
  return [start, date.setHours(0, 0, 0, 0)] as const;
}

function report(
  db: DatabaseSync,
  query: UsageQuery,
  jobs?: UsageReport["smallJobs"],
  rules: PriceRule[] = [],
): UsageReport {
  const index = new Map(
    rules.flatMap((rule) =>
      [rule.model, ...rule.aliases].map(
        (model) => [JSON.stringify([rule.agentId, model]), rule] as const,
      ),
    ),
  );
  const keyOf = (agent: string, model?: string) => index.get(JSON.stringify([agent, model]));
  if (query.filter?.models && rules.length) {
    const models = query.filter.models.flatMap((m) => {
      const rule = keyOf(m.agentId, m.modelId);
      return rule
        ? [rule.model, ...rule.aliases].map((modelId) => ({ agentId: m.agentId, modelId }))
        : [m];
    });
    query = { ...query, filter: { ...query.filter, models } };
  }
  const { from, to, bucket } = query;
  const first = db.prepare("SELECT min(at) AS at FROM usage_turns WHERE at>=? AND at<?");
  const since = db.prepare("SELECT min(at) AS at FROM usage_turns").get()?.at;
  const selected = selection(query.filter);
  const smallJobs = jobs?.filter(
    ({ agentId, modelId }) =>
      !query.filter?.excludedAgents?.includes(agentId) &&
      (!query.filter?.models ||
        query.filter.models.some((m) => m.agentId === agentId && m.modelId === modelId)),
  );
  const completed = db
    .prepare(
      `SELECT count(DISTINCT t.task) AS n FROM usage_turns t INDEXED BY usage_done ${selected.complete}
        WHERE t.done=1 AND t.at>=? AND t.at<? ${selected.sql}`,
    )
    .get(from, to, ...selected.args);
  const result: UsageReport = {
    ...(smallJobs?.length ? { smallJobs } : {}),
    total: empty(),
    models: [],
    buckets: [],
    completedTasks: Number(completed?.n),
    unpriced: false,
    unknownTurns: 0,
    prices: { ...prices },
    ...(typeof since === "number" && { since }),
  };
  const models = new Map<string, UsageReport["models"][number]>();
  // A partial hour or a local day with fractional UTC offset needs the
  // exact timestamps. Both paths return the same groups for pricing.
  const totals = `sum(p.tokens) AS tokens, sum(p.input) AS input, sum(p.cached) AS cached,
    sum(p.output) AS output, sum(p.written) AS written,
    (p.input IS NULL OR p.output IS NULL OR p.cached IS NULL) AS incomplete`;
  const turns = db.prepare(`SELECT t.agent, p.model, p.band, p.speed, count(*) AS n, ${totals}
    FROM usage_turns t LEFT JOIN usage_parts p ON t.id=p.turn
    WHERE t.at>=? AND t.at<? ${selected.sql} GROUP BY t.agent,p.model,p.band,p.speed,incomplete,(p.written > 0)`);
  const hours =
    db.prepare(`SELECT p.agent, nullif(p.model,'') AS model, p.band, p.speed, sum(p.n) AS n, ${totals}
    FROM usage_hours p WHERE p.at>=? AND p.at<? ${selected.hourly ? selected.hours : ""}
    GROUP BY p.agent,p.model,p.band,p.speed,incomplete,(p.written > 0)`);
  let missingReadPrice = false;
  let cursor = from;
  while (cursor < to) {
    const next = first.get(cursor, to)?.at;
    if (typeof next !== "number") break;
    const [start, end] = interval(next, bucket);
    if (!(end > next)) throw new Error("invalid_time");
    const agents = new Map<string, UsageAmount>();
    let unknown = 0;
    const stop = Math.min(end, to);
    const rows = cursor % hour || stop % hour || !selected.hourly ? turns : hours;
    for (const row of rows.all(cursor, stop, ...selected.args)) {
      if (row.tokens === null) {
        unknown += Number(row.n);
        continue;
      }
      const agentId = String(row.agent);
      const raw = typeof row.model === "string" ? row.model : undefined;
      const rule = keyOf(agentId, raw);
      const id = rule?.model ?? raw;
      const price = modelPrice(agentId, id, rule?.rates);
      const amount: UsageAmount = {
        input: Number(row.input),
        cached: Number(row.cached),
        output: Number(row.output),
        ...(row.incomplete && { incomplete: true, totalTokens: Number(row.tokens) }),
      };
      const money =
        !amount.incomplete &&
        quote(
          price,
          String(row.band),
          amount.input,
          amount.cached,
          amount.output,
          row.written === null ? undefined : Number(row.written),
          String(row.speed),
        );
      if (money) {
        if (
          Number(row.written) > 0 ||
          row.speed === "unknown" ||
          (price?.long && row.band === "unknown")
        )
          result.estimated = true;
        amount.cost = money.cost;
        if (money.saved === undefined) missingReadPrice = true;
        else result.cacheSaved = (result.cacheSaved ?? 0) + money.saved;
      } else result.unpriced = true;
      const modelKey = JSON.stringify([agentId, id]);
      let model = models.get(modelKey);
      if (!model) {
        model = { agentId, modelId: id, name: price?.name, amount: empty() };
        models.set(modelKey, model);
      }
      const agent = agents.get(agentId) ?? empty();
      agents.set(agentId, agent);
      add(model.amount, amount);
      add(agent, amount);
      add(result.total, amount);
    }
    cursor = end;
    if (!agents.size && !unknown) continue;
    result.unknownTurns += unknown;
    result.buckets.push({
      at: Math.max(0, start),
      agents: Array.from(agents, ([agentId, amount]) => ({ agentId, amount })),
      ...(unknown && { unknownTurns: unknown }),
    });
  }
  if (result.unpriced || missingReadPrice) delete result.cacheSaved;
  result.models = [...models.values()];
  return result;
}

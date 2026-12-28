import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { HistoryPreview, Turn, UsageApi } from "@olivercode/contracts";
import { usageSchema, usageStore } from "../../engine/src/usage.ts";
import { temporary } from "../../engine/test/fixture.ts";
import { createUsage, historyPreviews, pruneHours, retentionCutoff } from "../src/index.ts";

const hour = 3600000;
test("外部记录只预览固定目录和数字，不需要文件，合同不能授权读取或传路径", async () => {
  const api = createUsage("/missing/not-a-database.sqlite");
  assert.deepEqual(await api.handlers.preview({}), historyPreviews());
  assert.deepEqual(Object.keys(UsageApi.methods), ["catalog", "preview"]);
  for (const source of historyPreviews()) {
    assert.equal(source.enabled, false);
    assert.equal(HistoryPreview.safeParse({ ...source, enabled: true }).success, false);
    assert.equal(HistoryPreview.safeParse({ ...source, fields: ["prompt"] }).success, false);
    assert.equal(HistoryPreview.safeParse({ ...source, folder: "outside" }).success, false);
  }
  assert.equal(UsageApi.methods.preview.input.safeParse({ path: "outside" }).success, false);
  await api.close();
});
test("同名模型按 AI 区分，所选的子模型只算一次，同一任务按完成去重，空筛选和未上报可区分", async (t) => {
  const { root, cleanup } = temporary(t);
  const file = join(root, "example.sqlite");
  const db = new DatabaseSync(file);
  cleanup.defer(() => db.close());
  db.exec(usageSchema);
  const store = usageStore(db);
  const query = { type: "usage", from: 0, to: 2 * hour, bucket: "hour" } as const;
  const add = (turnId: string, agentId: string, parts: number[], startedAt = 1) => {
    store.finish(
      { agentId, modelId: "m", configOptions: [] },
      {
        turn: Turn.parse({
          taskId: agentId,
          turnId,
          startedAt,
          state: "completed",
          undone: false,
          skipped: [],
        }),
        plan: { text: "sample" },
        measurements: {
          calls: parts.map((n, i) => ({
            model: i ? "extra" : "m",
            total: n,
            input: n,
            cached: 0,
            output: 0,
          })),
        },
      },
      "completed",
    );
  };
  add("a", "codex", [4, 6]);
  add("b", "codex", [1]);
  add("c", "claude", [2]);
  add("d", "claude", [], hour + 1);
  const catalog = await createUsage(file).handlers.catalog({});
  assert.equal(catalog.models.length, 3);
  assert.equal(catalog.since, 1);
  const model = { agentId: "codex", modelId: "m" };
  const job = { ...model, purpose: "title" as const, calls: 1, totalTokens: 5, unknownCalls: 0 };
  const jobs = [job, { ...job, agentId: "claude" }, { ...job, modelId: "extra" }];
  assert.deepEqual(store.report({ ...query, filter: { models: [model] } }, jobs).smallJobs, [job]);
  assert.deepEqual(
    store.report({ ...query, filter: { excludedAgents: ["codex"] } }, jobs).smallJobs,
    [jobs[1]],
  );
  assert.equal(store.report({ ...query, filter: { models: [] } }, jobs).smallJobs, undefined);
  const m = store.report({ ...query, filter: { models: [model, model] } });
  assert.equal(m.total.input, 5);
  assert.equal(m.completedTasks, 1);
  assert.equal(m.unknownTurns, 0);
  const extra = store.report({
    ...query,
    filter: { models: [{ agentId: "codex", modelId: "extra" }] },
  });
  assert.equal(extra.total.input, 6);
  assert.equal(extra.completedTasks, 1);
  const noCodex = store.report({ ...query, filter: { excludedAgents: ["codex"] } });
  assert.equal(noCodex.unknownTurns, 1);
  assert.equal(noCodex.completedTasks, 1);
  assert.equal(noCodex.total.input, 2);
  assert.deepEqual(store.report({ ...query, filter: { models: [] } }).buckets, []);
  assert.deepEqual(
    store.report({ ...query, filter: { models: [model], excludedAgents: ["codex"] } }).buckets,
    [],
  );
  const before = retentionCutoff(30, 30 * 86400000 + hour + 15000);
  assert.equal(before, hour);
  assert.equal(pruneHours(db, retentionCutoff(0, Date.now())), 0);
  assert.equal(pruneHours(db, before), 3);
  assert.equal(pruneHours(db, before), 0);
  const after = store.report(query);
  assert.equal(after.unknownTurns, 1);
  assert.equal(after.since, hour + 1);
  assert.equal(after.models.length, 0);
  assert.deepEqual((await createUsage(file).handlers.catalog({})).models, []);
});

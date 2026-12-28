import assert from "node:assert/strict";
import { test } from "node:test";
import { type ForgeSite, issueId, SiteTracker } from "@olivercode/contracts";
import { createIssues, emptyData } from "../src/index.ts";
import { fixture, projectDir } from "./fixture.ts";

test("四个代码网站同号工单并列，写入需要单独许可和项目绑定，确认后按评论编号核验", async (t) => {
  const { engine } = fixture();
  const records = new Map<string, ForgeSite>();
  let data = emptyData(),
    writes = 0;
  const notes: unknown[] = [];
  const service = createIssues({
    engine,
    storage: {
      load: async () => data,
      save: async (d) => {
        data = d;
      },
    },
    send: async () => {
      throw Error("不得联系外部网站");
    },
    openSite: async (id) => {
      const site = records.get(id);
      assert.ok(site);
      const { kind } = site.repo.site;
      const p = {
        id: 7,
        iid: 7,
        number: 7,
        title: kind,
        state: "open",
        description: "会员价",
        body: "会员价",
        author: { username: "cat" },
        fields: {
          "System.TeamProject": "store",
          "System.State": "Active",
          "System.Title": kind,
          "System.Description": "会员价",
        },
      };
      return {
        site,
        request: async (path, body) => {
          if (path.includes("/wiql?")) return { workItems: [{ id: 7 }] };
          if (path.includes("/workitems?")) return { value: [p] };
          if (path.includes("/comments") || path.includes("/notes")) {
            if (body) {
              writes++;
              notes.push({ id: 9, body: "确定", author: p.author });
              return { id: 9 };
            }
            return kind === "azure" ? { comments: [] } : notes;
          }
          if (path.endsWith("/7") || path.includes("/7?")) return p;
          return [p];
        },
      };
    },
  });
  t.after(() => service.close());
  const f = service.handlers;
  for (const tracker of SiteTracker.options) {
    const id = crypto.randomUUID();
    const origin = "https://code.example.invalid";
    records.set(id, {
      repo: {
        site: { id, origin, kind: tracker },
        host: "code.example.invalid",
        owner: tracker === "azure" ? "team/store" : "team",
        name: "store",
      },
      account: "cat",
      auth: "token",
      write: true,
      issues: tracker === "gitlab",
    });
    const info = await f.connect({ tracker, siteId: id });
    assert.equal(info.storage, "forge");
  }
  const result = await f.list({ filter: {} });
  assert.equal(result.errors.length, 0);
  assert.equal(result.issues.length, 4);
  assert.equal(new Set(result.issues.map((i) => issueId(i.ref))).size, 4);
  for (const { ref } of result.issues) {
    const d = await f.detail({ ref });
    assert.equal(d.body, "会员价");
    const change = { kind: "comment" as const, ref, version: d.version, body: "确定" };
    await assert.rejects(f.plan({ projectDir, change }), /read_only/);
    const { tracker, account, host, scope } = ref;
    await f.bind({
      binding: { tracker, account, host, projectDir, scopes: [scope], defaultScope: scope },
      revision: (await f.status({})).revision,
    });
    if (tracker !== "gitlab") {
      await assert.rejects(f.plan({ projectDir, change }), /read_only/);
      continue;
    }
    const { planId, version } = await f.plan({ projectDir, change });
    assert.equal(writes, 0);
    assert.equal((await f.execute({ planId, version })).status, "verified");
  }
  assert.equal(writes, 1);
});

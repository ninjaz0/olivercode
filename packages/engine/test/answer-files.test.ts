import assert from "node:assert/strict";
import test from "node:test";
import { trace } from "@olivercode/testing-agent";
import { fixture } from "./fixture.ts";

for (const answerFiles of [false, true])
  test(`回答附件逐问授权 ${answerFiles}`, async (t) => {
    const f = await fixture(t, { answerFiles, turns: [[{ op: "question" }]] });
    await f.trust();
    await f.create();
    const entry = (await f.wait("awaiting_answer")).entries.find((e) => e.kind === "question");
    assert.ok(entry?.kind === "question");
    const cmd = {
      type: "answer",
      taskId: "t",
      commandId: "a",
      requestId: entry.question.requestId,
      answer: { name: "文档" },
      attachments: [
        { type: "file" as const, path: "说明.txt" },
        { type: "image" as const, mimeType: "image/png", data: "YQ==" },
      ],
    } as const;
    if (!answerFiles) {
      await assert.rejects(
        f.send({ ...cmd, attachments: [...cmd.attachments] }),
        /unsupported_file/,
      );
      assert.equal((await f.conversation()).task.state, "awaiting_answer");
      return;
    }
    assert.deepEqual(entry.question.accepts, { files: true, images: true });
    await f.send({ ...cmd, attachments: [...cmd.attachments] });
    await f.wait("completed");
    const result = trace(f.agentDir).find((line) => line.startsWith("answer ")) ?? "";
    assert.match(result, /olivercode\/attachments/);
    assert.match(result, /resource_link/);
    assert.match(result, /image\/png/);
  });

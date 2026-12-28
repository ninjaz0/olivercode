import type { FileContent } from "@olivercode/contracts";
import { useContext, useLayoutEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { Confirm } from "../settings/Confirm.tsx";
import { QuotePage } from "./LongText.tsx";
import { MarkdownText, useCopy } from "./MarkdownText.tsx";
import { t } from "./text.ts";

export function PlanBody({
  markdown,
  workDir,
  reveal,
}: {
  markdown: string;
  workDir: string;
  reveal: boolean;
}) {
  const copy = useCopy();
  const { shell, files } = useClient();
  const toast = useToast();
  const count = markdown.match(/^\s*\d+[.)]\s+/gm)?.length;
  const [expanded, setExpanded] = useState(true);
  const page = useContext(QuotePage);
  useLayoutEffect(() => {
    if (page !== undefined) setExpanded(true);
  }, [page]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{
    file: Exclude<FileContent, { kind: "binary" }>;
    source: string;
    dir: string;
  }>();
  const opened = expanded || reveal;
  const at = { projectDir: workDir, path: t.planName };
  const existing = confirm?.file.kind === "text";
  async function perform(action: "download" | "check" | "write") {
    if (busy) return;
    setBusy(true);
    try {
      if (action === "download") {
        if ((await shell.exportPlan({ markdown })).path) toast(t.planExported);
      } else if (action === "check") {
        const file = await files.read(at);
        if (file.kind === "binary" || (file.kind === "text" && file.truncated))
          return toast(t.planFailed);
        setConfirm({ file, source: markdown, dir: workDir });
      } else if (confirm) {
        if (confirm.source !== markdown || confirm.dir !== workDir) {
          setConfirm(undefined);
          return toast(t.planConflict);
        }
        const { file } = confirm;
        const result = await files.write({
          ...at,
          baseHash: file.kind === "text" ? file.hash : null,
          text: markdown,
          encoding: file.kind === "text" ? file.encoding : "utf8",
          eol: file.kind === "text" ? file.eol : markdown.includes("\r\n") ? "crlf" : "lf",
        });
        setConfirm(undefined);
        toast(result.status === "conflict" ? t.planConflict : t.planExported);
      }
    } catch {
      toast(t.planFailed);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="box oc-plan">
      <div className="dh">
        <IconButton
          size="sm"
          icon={opened ? "cd" : "cr"}
          label={opened ? t.planCollapse : t.planExpand}
          aria-expanded={opened}
          onClick={() => setExpanded(!opened)}
          disabled={reveal}
        />
        <b>{t.plan}</b>
        {count && <span className="k3 n">{t.planCount(count)}</span>}
        <span className="sp" />
        {busy && <Spinner />}
        <Button size="sm" onClick={() => void copy(markdown)}>
          {t.copy}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => void perform("download")}>
          {t.planDownload}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => void perform("check")}>
          <Icon name="folder" size="s" />
          {t.planSave}
        </Button>
      </div>
      {opened && <MarkdownText text={markdown} />}
      {confirm && (
        <Confirm
          busy={busy}
          info={{
            title: t.planConfirm,
            body: existing ? t.planExisting : t.planName,
            detail: `${workDir} / ${at.path}`,
            danger: existing,
            confirm: existing ? t.planReplace : t.planNewFile,
          }}
          onClose={() => setConfirm(undefined)}
          onConfirm={() => void perform("write")}
        />
      )}
    </div>
  );
}

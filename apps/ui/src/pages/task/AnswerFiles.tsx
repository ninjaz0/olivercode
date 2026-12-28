import type { Question } from "@olivercode/contracts";
import { type ClipboardEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useClient } from "../../app/client.tsx";
import { useSettings } from "../../app/settings.tsx";
import { imagePart, pathPart } from "../../composer/attachments.ts";
import type { DraftStore } from "../../composer/draft.ts";
import { problem } from "../../composer/limits.ts";
import { draftWarning, errorText, lostImage, words } from "../../composer/text.ts";
import { Button, IconButton } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { t } from "./text.ts";
export function useAnswerFiles(accepts: Question["accepts"], draft: DraftStore) {
  const picker = useRef<HTMLInputElement>(null);
  const { parts } = useSyncExternalStore(draft.subscribe, draft.get);
  const [loading, setLoading] = useState(!!accepts);
  useEffect(() => {
    let active = true;
    void draft.ready.then(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
      void draft.flush();
    };
  }, [draft]);
  const [reading, preparing] = useState(false);
  const { shell } = useClient();
  const { settings } = useSettings();
  const toast = useToast();
  async function add(images?: File[]) {
    preparing(true);
    try {
      const next = [...parts];
      if (images) {
        for (const file of images) {
          if (next.length >= 100) return toast(words.tooMany);
          next.push(await imagePart(file, settings.shrinkImages));
          const issue = problem(next);
          if (issue) return toast(issue);
        }
      } else {
        const { paths, sizes } = await shell.pickFiles({ multiple: true });
        next.push(...paths.map((p, i) => pathPart(p, sizes?.[i])));
      }
      const issue = problem(next);
      if (issue) toast(issue);
      else draft.patch({ parts: next });
    } catch (e) {
      toast(errorText(e, words.attachmentError));
    } finally {
      preparing(false);
    }
  }
  function paste(e: ClipboardEvent<HTMLFormElement>) {
    if (!accepts?.images || reading) return;
    const images = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
    if (!images.length) return;
    e.preventDefault();
    void add(images);
  }
  return {
    parts,
    reading: reading || loading,
    paste,
    controls: accepts && (
      <fieldset className="f oc-answer-files" disabled={reading || loading}>
        {(draft.failed || draft.missing) && (
          <span className="rd" role="alert">
            {draft.failed ? draftWarning : lostImage}
          </span>
        )}
        {accepts.files && (
          <Button size="sm" onClick={() => void add()}>
            {t.answerFile}
          </Button>
        )}
        {accepts.images && (
          <>
            <Button size="sm" onClick={() => picker.current?.click()}>
              {t.answerImage}
            </Button>
            <input
              type="file"
              hidden
              multiple
              accept="image/*"
              ref={picker}
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (files.length) void add(files);
              }}
            />
          </>
        )}
        {parts.map((p) => (
          <span className="att" key={p.id}>
            <bdi className="el">{p.label}</bdi>
            <IconButton
              size="sm"
              label={`${words.remove} ${p.label}`}
              icon="x"
              onClick={() => draft.patch({ parts: parts.filter((x) => x !== p) })}
            />
          </span>
        ))}
      </fieldset>
    ),
  };
}

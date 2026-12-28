import { type ReactNode, useRef } from "react";
import { useClient } from "../../app/client.tsx";
import { Button, IconButton } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { rich, writeRich } from "./clipboard.ts";
import { t } from "./text.ts";

export function CopyTable({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLTableElement>(null);
  const toast = useToast();
  return (
    <>
      <table ref={ref}>{children}</table>
      <Button
        size="sm"
        data-skip-copy=""
        onClick={async () => {
          if (!ref.current) return;
          try {
            await writeRich(rich(ref.current));
            toast(t.copied);
          } catch {
            toast(t.copyFailed);
          }
        }}
      >
        {t.copyTable}
      </Button>
    </>
  );
}
export function CopyAnswer({
  taskId,
  entryId,
  text,
  messageId,
  visual,
}: {
  taskId: string;
  entryId: string;
  text: string;
  messageId?: string;
  visual?: boolean;
}) {
  const { engine } = useClient();
  const toast = useToast();
  async function copy(raw: boolean) {
    try {
      let value = text;
      if (messageId) {
        const result = await engine.request({ type: "reply", taskId, entryId });
        if (result.type === "reply" && result.text) value = result.text;
      }
      if (raw || visual) await navigator.clipboard.writeText(value);
      else {
        const source = Array.from(document.querySelectorAll<HTMLElement>("[data-reply]"))
          .find((el) => el.dataset.reply === entryId)
          ?.querySelector(".oc-say");
        if (source && value === text && text.length <= 32768) await writeRich(rich(source));
        else {
          const { renderAnswer } = await import("./renderAnswer.tsx");
          await writeRich(renderAnswer(value));
        }
      }
      toast(t.copied);
    } catch {
      toast(t.copyFailed);
    }
  }
  return (
    <>
      <IconButton size="sm" label={t.copyReply} icon="copy" onClick={() => void copy(false)} />
      <IconButton size="sm" label={t.copyRaw} icon="file" onClick={() => void copy(true)} />
    </>
  );
}

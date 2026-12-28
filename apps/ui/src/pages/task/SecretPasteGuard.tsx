import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button, Icon } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import { h } from "./Helpers/text.ts";
import { aliasesFor } from "./SecretAliases.ts";
import { sensitiveSpans } from "./SecretPaste.ts";

export function useSecretPaste() {
  const client = useClient();
  const toast = useToast();
  const [notice, setNotice] = useState<{ count: number; canFill: boolean }>();
  const pending = useRef<((convert: boolean) => void) | undefined>(undefined);
  const close = useCallback(() => {
    pending.current = undefined;
    setNotice(undefined);
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(close, 300000);
    return () => {
      clearTimeout(timer);
      pending.current = undefined;
    };
  }, [notice, close]);
  const guard = useCallback(
    (
      plain: string,
      field: HTMLTextAreaElement | HTMLInputElement,
      insert: (value: string) => void,
      owner?: string | object,
    ) => {
      const spans = sensitiveSpans(plain);
      if (!spans.length) return false;
      if (pending.current) return true;
      const original = field.value;
      pending.current = (convert) => {
        if (!field.isConnected || field.value !== original || field.disabled || field.readOnly)
          return toast(h.pasteChanged);
        insert(convert ? aliasesFor(client).replace(plain, spans, owner) : plain);
      };
      setNotice({ count: spans.length, canFill: !!owner });
      return true;
    },
    [toast, client],
  );
  function accept(convert: boolean) {
    const insert = pending.current;
    close();
    insert?.(convert);
  }
  const prompt = notice && (
    <Sheet label={h.pasteTitle} onClose={close} width={460}>
      <span className="av lg">
        <Icon name="lock" size="l" />
      </span>
      <h3>{h.pasteCount(notice.count)}</h3>
      <p>{notice.canFill ? h.pastePrivate : h.pasteCode}</p>
      <p>{h.pasteWarning}</p>
      <div className="bs">
        <Button onClick={close}>{h.cancelPaste}</Button>
        <Button onClick={() => accept(false)}>{h.pasteRaw}</Button>
        <Button kind="primary" onClick={() => accept(true)}>
          {h.convert}
        </Button>
      </div>
    </Sheet>
  );
  return { guard, prompt };
}

// The main composer owns attachment conversion and task binding. Other
// conversational fields have no private delivery target and only redact.
export function SecretPasteGuard() {
  const { guard, prompt } = useSecretPaste();
  useEffect(() => {
    function paste(e: ClipboardEvent) {
      const field = e.target;
      if (
        !(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) ||
        !field.closest(".oc-side-input,.dsp,.oc-helper-input,.oc-request,.board-question") ||
        field.closest(".oc-secret,.oc-composer") ||
        field.type === "password" ||
        field.disabled ||
        field.readOnly
      )
        return;
      const from = field.selectionStart ?? field.value.length;
      const to = field.selectionEnd ?? from;
      if (
        !guard(e.clipboardData?.getData("text/plain") ?? "", field, (value) => {
          field.focus({ preventScroll: true });
          field.setSelectionRange(from, to);
          if (!document.execCommand("insertText", false, value)) {
            field.setRangeText(value, from, to, "end");
            field.dispatchEvent(
              new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }),
            );
          }
        })
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    document.addEventListener("paste", paste, true);
    return () => document.removeEventListener("paste", paste, true);
  }, [guard]);
  return prompt;
}

import type { SecretRequest, Task } from "@olivercode/contracts";
import { useEffect, useRef } from "react";
import { agentName } from "../../app/agents.ts";
import { useClient } from "../../app/client.tsx";
import { useAction } from "../../composer/actions.ts";
import { Button, Icon, Spinner } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { h } from "./Helpers/text.ts";
import { looksLikeSecret } from "./SecretPaste.ts";
import { visible } from "./schema.ts";
import "./Secret.css";

export function SecretPasteGuard() {
  const toast = useToast();
  useEffect(() => {
    function paste(e: ClipboardEvent) {
      if (
        !(e.target instanceof HTMLElement) ||
        !e.target.closest(
          ".oc-composer,.oc-side-input,.dsp,.oc-helper-input,.oc-request,.board-question",
        ) ||
        e.target.closest(".oc-secret")
      )
        return;
      if (!looksLikeSecret(e.clipboardData?.getData("text/plain") ?? "")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      toast(h.paste);
    }
    document.addEventListener("paste", paste, true);
    return () => document.removeEventListener("paste", paste, true);
  }, [toast]);
  return null;
}

export function Secret({ task, request }: { task: Task; request: SecretRequest }) {
  const { secrets } = useClient();
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const { pending, run } = useAction();
  const { taskId, turnId, requestId, service, field, purpose } = request;
  useEffect(() => {
    const el = input.current;
    return () => {
      if (el) el.value = "";
    };
  }, []);
  function respond(give: boolean) {
    const el = input.current;
    if (!el || pending) return;
    if (give && !el.value.trim()) {
      toast(h.invalid);
      el.focus();
      return;
    }
    void run(async () => {
      const ticket = { taskId, turnId, requestId };
      let result: Promise<unknown>;
      try {
        result = give ? secrets.submit({ ...ticket, value: el.value }) : secrets.decline(ticket);
      } finally {
        el.value = "";
      }
      await result;
    }, h.expired);
  }
  return (
    <section className="need oc-request oc-secret" aria-label={h.secret} aria-busy={pending}>
      <div className="oc-request-body">
        <div className="nh">
          <span className="am">
            <Icon name="lock" />
          </span>
          <b>{h.secretTitle(agentName(task.agentId), visible(service))}</b>
          <span className="sp" />
          <span className="k3 t12">{h.private}</span>
        </div>
        <div className="k2 t12 oc-secret-about">
          <bdi>{visible(purpose)}</bdi> · {h.once}
        </div>
        <label className="note">
          <bdi className="k2 t12 el">{visible(field)}</bdi>
          <input
            id={`secret-${taskId}`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            ref={input}
            disabled={pending}
            placeholder={h.placeholder}
            aria-label={h.secret}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.repeat) {
                e.preventDefault();
                respond(true);
              }
            }}
          />
        </label>
      </div>
      <div className="bs">
        {pending && <Spinner />}
        <Button disabled={pending} onClick={() => respond(false)}>
          {h.decline}
        </Button>
        <Button disabled={pending} kind="primary" onClick={() => respond(true)}>
          {h.submit}
        </Button>
      </div>
    </section>
  );
}

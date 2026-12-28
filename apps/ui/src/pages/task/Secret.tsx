import type { SecretRequest, Task } from "@olivercode/contracts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { agentName } from "../../app/agents.ts";
import { useClient } from "../../app/client.tsx";
import { useAction } from "../../composer/actions.ts";
import { Button, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import { shared } from "../settings/text.ts";
import { type Choice, detail, useSources, VaultPicker } from "../settings/vaults/Picker.tsx";
import { v, vaultError } from "../settings/vaults/text.ts";
import { h } from "./Helpers/text.ts";
import { type Alias, aliasesFor, taskOwner } from "./SecretAliases.ts";
import { matchingSecrets } from "./SecretChoices.ts";
import { visible } from "./schema.ts";
import "./Secret.css";

export { SecretPasteGuard } from "./SecretPasteGuard.tsx";

export function Secret({ task, request }: { task: Task; request: SecretRequest }) {
  const client = useClient();
  const { secrets } = client;
  const aliases = aliasesFor(client);
  const owner = taskOwner(task);
  const pasted = useSyncExternalStore(aliases.subscribe, aliases.get).filter(
    (x) => x.owner === owner,
  );
  const input = useRef<HTMLInputElement>(null);
  const { result, retry } = useSources();
  const sources = result?.sources ?? [];
  const [choice, setChoice] = useState<Choice | Alias>();
  const [remember, allow] = useState(false);
  const automation =
    choice &&
    "reference" in choice &&
    sources.some(
      (s) => s.sourceId === choice.reference.sourceId && s.kind === "connect" && s.unattended,
    )
      ? request.automation
      : undefined;
  const [filled, setFilled] = useState(false);
  const [pick, setPick] = useState<"saved" | "match" | "items" | "pasted">();
  const matches = matchingSecrets(result?.saved ?? [], request);
  const matchingPastes = pasted.filter(
    (x) =>
      x.code === request.field ||
      (!!x.name &&
        x.name.toLowerCase().replace(/[ _-]/g, "") ===
          request.field.toLowerCase().replace(/[ _-]/g, "")),
  );
  const automatic = [...matchingPastes, ...matches];
  const options = pick === "match" ? automatic : pick === "pasted" ? pasted : (result?.saved ?? []);
  const [error, setError] = useState("");
  const toast = useToast();
  const { pending, run } = useAction();
  const cancel = useAction();
  const { taskId, turnId, requestId, service, field, purpose } = request;
  useEffect(() => {
    const el = input.current;
    return () => {
      if (el) el.value = "";
    };
  }, []);
  useEffect(() => {
    if (choice && "code" in choice && !pasted.includes(choice)) {
      setChoice(undefined);
      setError(h.aliasExpired);
    }
    if (
      choice &&
      "reference" in choice &&
      result &&
      !result.sources.some((s) => s.sourceId === choice.reference.sourceId)
    ) {
      setChoice(undefined);
      setError(v.stale);
    }
  }, [choice, result, pasted]);
  function choose(next: Choice | Alias) {
    if (input.current?.value) return toast(v.replace);
    allow(false);
    setChoice(next);
    setError("");
    setPick(undefined);
  }
  function respond(give: boolean) {
    const el = input.current;
    if (!el || pending) return;
    if (give && !choice && !el.value) {
      toast(h.invalid);
      el.focus();
      return;
    }
    void run(async () => {
      const ticket = { taskId, turnId, requestId };
      let result: Promise<unknown>;
      try {
        setError("");
        if (!give) result = secrets.decline(ticket);
        else if (choice && "reference" in choice)
          result = secrets.submitReference({
            ...ticket,
            reference: choice.reference,
            remember: !!automation && remember,
          });
        else {
          const value = choice ? aliases.take(owner, choice) : el.value;
          if (choice) setChoice(undefined);
          if (!value) {
            setError(h.aliasExpired);
            return;
          }
          result = secrets.submit({ ...ticket, value });
        }
      } finally {
        el.value = "";
        setFilled(false);
      }
      try {
        await result;
      } catch (e) {
        setError(vaultError(e));
      }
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
          <bdi>{visible(purpose)}</bdi>
          {!remember || !automation ? ` · ${h.once}` : ""}
        </div>
        <div className="note">
          <bdi className="k2 t12 el">{visible(field)}</bdi>
          <input
            id={choice ? undefined : `secret-${taskId}`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            ref={input}
            disabled={pending}
            hidden={!!choice}
            onChange={(e) => setFilled(!!e.currentTarget.value)}
            placeholder={h.placeholder}
            aria-label={h.secret}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.repeat) {
                e.preventDefault();
                respond(true);
              }
            }}
          />
          {choice && (
            <div className="oc-secret-selection t12">
              <Icon name="lock" size="s" />
              <span className="el">
                {choice.name && (
                  <>
                    <bdi>{choice.name}</bdi> ·{" "}
                  </>
                )}
                {"code" in choice
                  ? `${choice.code} · ${h.aliasLine(choice.line)}`
                  : detail(choice, sources, result?.saved)}
              </span>
              <IconButton
                id={`secret-${taskId}`}
                icon="x"
                size="sm"
                disabled={pending}
                label={v.clear}
                onClick={() => {
                  setChoice(undefined);
                  setError("");
                  requestAnimationFrame(() => input.current?.focus());
                }}
              />
            </div>
          )}
        </div>
        {automation && (
          <label className="oc-secret-tools t12">
            <input
              type="checkbox"
              disabled={pending}
              checked={remember}
              onChange={(e) => allow(e.target.checked)}
            />
            {v.remember(automation)}
          </label>
        )}
        {error && (
          <div className="oc-secret-tools t12" role="alert">
            {error}
          </div>
        )}
        {!choice && !filled && (sources.length || pasted.length) ? (
          <div className="oc-secret-tools">
            {!!automatic.length && (
              <Button
                size="sm"
                disabled={pending}
                onClick={() =>
                  automatic.length === 1 && automatic[0] ? choose(automatic[0]) : setPick("match")
                }
              >
                {v.auto}
              </Button>
            )}
            {!!pasted.length && (
              <Button
                size="sm"
                disabled={pending}
                onClick={() =>
                  pasted.length === 1 && pasted[0] ? choose(pasted[0]) : setPick("pasted")
                }
              >
                {h.pasted}
              </Button>
            )}
            {!!result?.saved.length && (
              <Button size="sm" disabled={pending} onClick={() => setPick("saved")}>
                {v.saved}
              </Button>
            )}
            {!!sources.length && (
              <Button size="sm" disabled={pending} onClick={() => setPick("items")}>
                <Icon name="lock" size="s" />
                {v.pick}
              </Button>
            )}
          </div>
        ) : result === null ? (
          <div className="oc-secret-tools t12">
            {v.loadError}
            <Button size="sm" onClick={() => void retry()}>
              {shared.retry}
            </Button>
          </div>
        ) : null}
        {pick === "items" && !!sources.length && (
          <VaultPicker sources={sources} close={() => setPick(undefined)} choose={choose} />
        )}
        {(pick === "saved" || pick === "match" || pick === "pasted") && (
          <Sheet label={v.saved} className="oc-vault-sheet" onClose={() => setPick(undefined)}>
            <h3>
              {pick === "match"
                ? matches.length === automatic.length
                  ? v.duplicate
                  : h.aliasDuplicate
                : pick === "pasted"
                  ? h.pasted
                  : v.saved}
            </h3>
            <div className="gp oc-vault-list">
              {options.map((s) => (
                <button
                  type="button"
                  className="sr"
                  key={"code" in s ? s.code : s.id}
                  onClick={() => choose(s)}
                >
                  <Icon name="key" />
                  <span>
                    <bdi>{s.name}</bdi>
                    <small>
                      {"code" in s
                        ? `${s.code} · ${h.aliasLine(s.line)}`
                        : detail(s, sources, result?.saved)}
                    </small>
                  </span>
                </button>
              ))}
            </div>
            <div className="bs">
              <Button onClick={() => setPick(undefined)}>{shared.cancel}</Button>
              {!!sources.length && <Button onClick={() => setPick("items")}>{v.another}</Button>}
            </div>
          </Sheet>
        )}
      </div>
      <div className="bs">
        {pending && <Spinner />}
        <Button
          disabled={cancel.pending || (pending && !(choice && "reference" in choice))}
          onClick={() => {
            if (pending)
              void cancel.run(() => secrets.decline({ taskId, turnId, requestId }), h.expired);
            else respond(false);
          }}
        >
          {h.decline}
        </Button>
        <Button disabled={pending} kind="primary" onClick={() => respond(true)}>
          {h.submit}
        </Button>
      </div>
    </section>
  );
}

import {
  type IssueAccount,
  type IssueRef,
  type IssueScope,
  type IssueStatus,
  issueId,
} from "@olivercode/contracts";
import { accountOf, same, scopeOf } from "@olivercode/issues/core";
import {
  cloneElement,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import { useClient } from "../../app/client.tsx";
import { command } from "../../app/commands.ts";
import { Dialog } from "../../app/Dialog.tsx";
import { folderName } from "../../app/list.ts";
import { go } from "../../app/route.ts";
import { useApp } from "../../app/store.ts";
import { Button, Empty, IconButton, Spinner } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import { checkProject } from "../start/NewProject.ts";
import { errorText, platform, issueText as t } from "./text.ts";
import "./issues.css";

export function useRead<T>(key: string, read: () => Promise<T>, watch: boolean | "remote" = true) {
  const { issues } = useClient();
  const [state, set] = useState<{ key: string; value?: T; error?: string }>();
  const [seq, bump] = useState(0);
  const refresh = useCallback(() => bump((n) => n + 1), []);
  const load = useEffectEvent(read);
  const requestKey = key && JSON.stringify([key, seq]);
  useEffect(() => {
    let live = true;
    if (requestKey)
      void load().then(
        (value) => {
          if (live) set({ key, value });
        },
        (error) => {
          if (live) set({ key, error: errorText(error) });
        },
      );
    return () => {
      live = false;
    };
  }, [key, requestKey]);
  useEffect(
    () =>
      watch
        ? issues.subscribe(({ reload }) => {
            if (watch !== "remote" || reload) refresh();
          })
        : undefined,
    [issues, watch, refresh],
  );
  return {
    value: state?.key === key ? state.value : undefined,
    error: state?.key === key ? state.error : undefined,
    refresh,
  };
}
export function useStatus() {
  const { issues } = useClient();
  return useRead("status", () => issues.status({}));
}
export function useAction() {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const toast = useToast();
  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await fn();
    } catch (error) {
      toast(errorText(error));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { busy, run };
}
export function Loading({ error, refresh }: { error?: string; refresh: () => void }) {
  return (
    <Empty>
      {error ? (
        <>
          <p role="alert">{error}</p>
          <Button size="sm" onClick={refresh}>
            {t.retry}
          </Button>
        </>
      ) : (
        <>
          <Spinner /> {t.loading}
        </>
      )}
    </Empty>
  );
}
export function Modal({
  title,
  busy,
  close,
  children,
}: {
  title: string;
  busy: boolean;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <Sheet
      className="iss-modal"
      width={530}
      label={title}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="f">
        <h3>{title}</h3>
        <span className="sp" />
        <IconButton size="sm" icon="x" label={t.close} onClick={close} disabled={busy} />
      </div>
      {children}
    </Sheet>
  );
}
export function Buttons({
  busy,
  close,
  submit,
  ok,
  cancel = t.cancel,
  disabled,
}: {
  busy: boolean;
  close: () => void;
  submit: () => void;
  ok: string;
  cancel?: string;
  disabled?: boolean;
}) {
  return (
    <div className="bs">
      <Button size="lg" onClick={close} disabled={busy}>
        {cancel}
      </Button>
      <Button size="lg" kind="primary" disabled={busy || disabled} onClick={submit}>
        {busy && <Spinner />}
        {ok}
      </Button>
    </div>
  );
}
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactElement<{ id?: string }>;
}) {
  const id = useId();
  return (
    <label htmlFor={id} className="iss-field">
      <span>{label}</span>
      {cloneElement(children, { id })}
    </label>
  );
}
export function keyLabel(ref: IssueRef) {
  return ref.tracker !== "jira" && ref.tracker !== "linear" ? `#${ref.key}` : ref.key;
}
export function accountLabel(status: IssueStatus, account: IssueAccount) {
  const conn = status.connections.find((c) => same(c, account));
  const duplicate =
    conn &&
    status.connections.some(
      (c) =>
        c.tracker === conn.tracker &&
        c.host === conn.host &&
        c.label === conn.label &&
        c.account !== conn.account,
    );
  const label = conn?.label ?? account.account;
  return [
    platform[account.tracker],
    account.host,
    duplicate ? `${label}（${account.account}）` : label,
  ].join(" · ");
}
export function locationLabel(status: IssueStatus, scope: IssueScope) {
  const entry = status.connections
    .find((c) => same(c, scope))
    ?.scopes.find((x) => x.id === scope.scope);
  return `${accountLabel(status, scope)} · ${entry?.code ?? scope.scope}`;
}
export function scopes(status: IssueStatus) {
  return status.connections.flatMap((c) =>
    c.scopes.map((item) => ({ ...accountOf(c), scope: item.id })),
  );
}
export function projectsFor(status: IssueStatus, target: IssueScope) {
  const conn = status.connections.find((c) => same(c, target));
  if (
    !conn ||
    conn.storage === "missing" ||
    !conn.scopes.find((s) => s.id === target.scope)?.writable
  )
    return [];
  return status.bindings
    .filter(
      (b) =>
        same(b, target) &&
        b.scopes.includes(target.scope) &&
        (b.tracker !== "linear" || b.defaultScope === target.scope),
    )
    .map((b) => b.projectDir);
}
export function ScopeSelect({
  status,
  choices,
  value,
  onChange,
  all = false,
}: {
  status: IssueStatus;
  choices: IssueScope[];
  value?: IssueScope;
  onChange: (value?: IssueScope) => void;
  all?: boolean;
}) {
  return (
    <select
      aria-label={t.scope}
      value={value ? issueId(scopeOf(value)) : ""}
      onChange={(e) => onChange(choices.find((c) => issueId(c) === e.target.value))}
    >
      <option value="" disabled={!all}>
        {all ? t.all : t.select}
      </option>
      {choices.map((c) => (
        <option value={issueId(c)} key={issueId(c)}>
          {locationLabel(status, c)}
        </option>
      ))}
    </select>
  );
}
export function Folder({
  value,
  set,
  dirs,
}: {
  value: string;
  set: (v: string) => void;
  dirs?: string[];
}) {
  const client = useClient();
  const projects = useApp((s) => s.projects);
  const { busy, run } = useAction();
  const [pending, confirm] = useState("");
  const choices =
    dirs ?? [...projects.values()].filter((p) => p.trusted && !p.missing).map((p) => p.projectDir);
  function pick() {
    void run(async () => {
      const { path } = await client.shell.pickFolder({});
      if (!path) return;
      const p = await checkProject(client, projects, path);
      if (p.trusted) set(p.path);
      else confirm(p.path);
    });
  }
  return (
    <>
      <Field label={t.project}>
        <select
          disabled={busy}
          value={value}
          onChange={(e) => (e.target.value === "pick" ? pick() : set(e.target.value))}
        >
          <option value="" disabled>
            {t.select}
          </option>
          {Array.from(new Set([...choices, ...(value ? [value] : [])])).map((path) => (
            <option key={path} value={path}>
              {folderName(path)} · {path}
            </option>
          ))}
          {!dirs && <option value="pick">{t.folderPicker}</option>}
        </select>
      </Field>
      {pending && (
        <Dialog
          title={t.trust}
          body={t.trustHelp}
          busy={busy}
          confirm={t.trustNow}
          onClose={() => confirm("")}
          onConfirm={() =>
            void run(async () => {
              await command(client.engine, { type: "trust", projectDir: pending });
              set(pending);
              confirm("");
            })
          }
        >
          <div className="path">{pending}</div>
        </Dialog>
      )}
    </>
  );
}
export const openSettings = () => go({ page: "settings", section: "issues" });
export function SettingsButton() {
  return (
    <Button size="sm" onClick={openSettings}>
      {t.settings}
    </Button>
  );
}

export function useConnected() {
  const { issues } = useClient();
  return !!useRead("connected", () => issues.status({}), "remote").value?.connections.length;
}

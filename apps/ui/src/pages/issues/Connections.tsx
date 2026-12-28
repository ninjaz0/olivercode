import type { IssueConnection, IssueStatus, IssueTracker } from "@olivercode/contracts";
import { accountOf, same } from "@olivercode/issues/core";
import { useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Dialog } from "../../app/Dialog.tsx";
import { go } from "../../app/route.ts";
import { Button, Icon, IconButton, Segmented } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import type { Group } from "../settings/catalog.ts";
import { Buttons, Field, Folder, Loading, Modal, useAction, useStatus } from "./shared.tsx";
import { platform, storageLabel, issueText as t } from "./text.ts";

type Direct = Extract<IssueTracker, "linear" | "jira" | "github">;
export function issueGroups(): Group[] {
  return [
    {
      label: t.connectionTitle,
      rows: [{ id: "issues", text: t.searchTerms, content: <Connections /> }],
    },
  ];
}
function Connect({ status, close }: { status: IssueStatus; close: () => void }) {
  const { issues } = useClient();
  const { busy, run } = useAction();
  const toast = useToast();
  const [tracker, setTracker] = useState<Direct>("linear");
  const secret = useRef<HTMLInputElement>(null);
  const [site, setSite] = useState("");
  const [email, setEmail] = useState("");
  const [host, setHost] = useState("github.com");
  const [account, setAccount] = useState("");
  const [repository, setRepo] = useState("");
  function save() {
    void run(async () => {
      const value = secret.current?.value ?? "";
      if (secret.current) secret.current.value = "";
      const info = await issues.connect(
        tracker === "github"
          ? { tracker, host, account, repository }
          : tracker === "jira"
            ? { tracker, site, email, secret: value }
            : { tracker, secret: value },
      );
      toast(`${t.connected} · ${info.label} · ${storageLabel[info.storage]}`);
      close();
    });
  }
  const trackers: Direct[] = status.githubAvailable
    ? ["linear", "jira", "github"]
    : ["linear", "jira"];
  return (
    <Modal busy={busy} title={t.addAccount} close={close}>
      <fieldset className="iss-form" disabled={busy}>
        <Segmented
          value={tracker}
          label={t.platform}
          wide
          options={trackers.map((value) => ({ value, label: platform[value] }))}
          onChange={setTracker}
        />
        {tracker === "jira" && (
          <>
            <Field label={t.site}>
              <input
                type="url"
                autoComplete="off"
                value={site}
                placeholder={t.onlyHttps}
                onChange={(e) => setSite(e.target.value)}
              />
            </Field>
            <Field label={t.email}>
              <input
                type="email"
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>
          </>
        )}
        {tracker !== "github" ? (
          <>
            <Field label={tracker === "jira" ? t.token : t.key}>
              <input
                key={tracker}
                type="password"
                ref={secret}
                spellCheck={false}
                maxLength={8192}
                autoComplete="off"
              />
            </Field>
            <p>{window.olivercode ? t.secretHelp : t.demo}</p>
          </>
        ) : (
          <>
            <Field label={t.host}>
              <input value={host} onChange={(e) => setHost(e.target.value)} />
            </Field>
            <Field label={t.account}>
              <input value={account} onChange={(e) => setAccount(e.target.value)} />
            </Field>
            <Field label={t.repository}>
              <input value={repository} onChange={(e) => setRepo(e.target.value)} />
            </Field>
            <p>{t.githubTip}</p>
          </>
        )}
      </fieldset>
      <Buttons busy={busy} close={close} submit={save} ok={t.connect} />
    </Modal>
  );
}
function Bind({
  status,
  conn,
  dir,
  close,
}: {
  status: IssueStatus;
  conn: IssueConnection;
  dir: string;
  close: () => void;
}) {
  const { issues } = useClient();
  const { busy, run } = useAction();
  const initial = status.bindings.find((b) => same(b, conn) && b.projectDir === dir);
  const [projectDir, set] = useState(dir);
  const [selected, choose] = useState(initial?.scopes ?? []);
  const [defaultScope, setDefault] = useState(initial?.defaultScope ?? "");
  function folder(value: string) {
    set(value);
    const existing = status.bindings.find((b) => same(b, conn) && b.projectDir === value);
    choose(existing?.scopes ?? []);
    setDefault(existing?.defaultScope ?? "");
  }
  function save() {
    void run(async () => {
      await issues.bind({
        revision: status.revision,
        binding: { ...accountOf(conn), projectDir, scopes: selected, defaultScope },
      });
      close();
    });
  }
  return (
    <Modal busy={busy} title={t.bind} close={close}>
      <p>
        {conn.label} · {conn.host}
      </p>
      <Folder value={projectDir} set={folder} />
      <fieldset className="iss-checks">
        <legend>{t.chooseScope}</legend>
        {conn.scopes.map((s) => (
          <label key={s.id}>
            <input
              type="checkbox"
              checked={selected.includes(s.id)}
              onChange={(e) => {
                const ids = e.target.checked
                  ? [...selected, s.id]
                  : selected.filter((id) => id !== s.id);
                choose(ids);
                if (!ids.includes(defaultScope))
                  setDefault(conn.tracker === "linear" ? "" : (ids[0] ?? ""));
              }}
            />
            {s.code} · {s.name}
          </label>
        ))}
        {!conn.scopes.length && <p>{t.noScope}</p>}
      </fieldset>
      <Field label={conn.tracker === "linear" ? t.chooseDefault : t.defaultScope}>
        <select value={defaultScope} onChange={(e) => setDefault(e.target.value)}>
          <option disabled value="">
            {t.select}
          </option>
          {conn.scopes
            .filter((s) => selected.includes(s.id))
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} · {s.code}
              </option>
            ))}
        </select>
      </Field>
      {conn.tracker === "linear" && <p>{t.defaultTip}</p>}
      <Buttons
        busy={busy}
        disabled={!projectDir || !defaultScope}
        close={close}
        submit={save}
        ok={t.save}
      />
    </Modal>
  );
}
function Connections() {
  const { issues } = useClient();
  const current = useStatus();
  const { busy, run } = useAction();
  const [adding, add] = useState(false);
  const [action, open] = useState<{
    status: IssueStatus;
    conn: IssueConnection;
    kind: "bind" | "disconnect" | "unbind";
    dir: string;
  }>();
  const status = current.value;
  if (!status) return <Loading {...current} />;
  const close = () => open(undefined);
  function remove() {
    if (!action) return;
    const { status, conn, dir, kind } = action;
    const input = { revision: status.revision, account: accountOf(conn) };
    void run(async () => {
      if (kind === "unbind") await issues.unbind({ ...input, projectDir: dir });
      else await issues.disconnect(input);
      close();
    });
  }
  return (
    <>
      {status.connections.map((conn) => (
        <div className="sr iss-connection" key={JSON.stringify(accountOf(conn))}>
          <div className="f">
            <Icon name="issue" />
            <b>{platform[conn.tracker]}</b>
            <span>{conn.label}</span>
            <span className="sp" />
            <span className="tag X">{storageLabel[conn.storage]}</span>
            <Button size="sm" onClick={() => open({ status, conn, kind: "bind", dir: "" })}>
              {t.bind}
            </Button>
            <IconButton
              size="sm"
              icon="trash"
              label={t.disconnect}
              onClick={() => open({ status, conn, kind: "disconnect", dir: "" })}
            />
          </div>
          <span className="k2 t12">
            {conn.host} · {conn.workspace ?? conn.account}
          </span>
          {status.bindings
            .filter((b) => same(b, conn))
            .map((b) => (
              <div className="f iss-binding" key={b.projectDir}>
                <button
                  type="button"
                  className="el bl"
                  onClick={() => open({ status, conn, kind: "bind", dir: b.projectDir })}
                >
                  {b.projectDir}
                </button>
                <span className="sp" />
                <span className="k2">
                  {conn.scopes
                    .filter((s) => b.scopes.includes(s.id))
                    .map(
                      (s) =>
                        s.code +
                        (s.id !== b.defaultScope && conn.tracker === "linear"
                          ? `（${t.readonly}）`
                          : ""),
                    )
                    .join("、")}
                </span>
                <IconButton
                  size="sm"
                  icon="x"
                  label={t.unbind}
                  onClick={() => open({ status, conn, kind: "unbind", dir: b.projectDir })}
                />
              </div>
            ))}
        </div>
      ))}
      <div className="sr">
        <Button size="sm" kind="primary" onClick={() => add(true)}>
          <Icon name="plus" size="xs" />
          {t.addAccount}
        </Button>
        <span className="sp" />
        <Button size="sm" onClick={() => go({ page: "issues" })}>
          {t.open}
        </Button>
      </div>
      {adding && <Connect status={status} close={() => add(false)} />}
      {action?.kind === "bind" && <Bind {...action} close={close} />}
      {action && action.kind !== "bind" && (
        <Dialog
          busy={busy}
          title={action.kind === "disconnect" ? t.disconnectAsk : t.unbind}
          body={action.kind === "disconnect" ? t.affected : t.unlinkHint}
          confirm={action.kind === "disconnect" ? t.disconnect : t.unbind}
          danger
          onConfirm={remove}
          onClose={close}
        >
          <p>
            {action.conn.label} · {action.conn.host}
          </p>
          {action.status.bindings
            .filter((b) => same(b, action.conn) && (!action.dir || b.projectDir === action.dir))
            .map((b) => (
              <div key={b.projectDir} className="path">
                {b.projectDir}
              </div>
            ))}
        </Dialog>
      )}
    </>
  );
}

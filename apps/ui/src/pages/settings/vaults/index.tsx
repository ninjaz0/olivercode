import {
  AddSource,
  type SavedSecret,
  type SecretSource,
  type VaultSettings,
} from "@olivercode/contracts";
import { useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button, Icon, IconButton, Spinner } from "../../../kit/basic.tsx";
import { Sheet, useToast } from "../../../kit/overlay.tsx";
import { Confirm } from "../Confirm.tsx";
import { group, item } from "../Controls.tsx";
import { shared } from "../text.ts";
import { detail, sourceLabel, useSources, VaultPicker } from "./Picker.tsx";
import { v, vaultError } from "./text.ts";

function EditSource({ source, close }: { source?: SecretSource; close: () => void }) {
  const { vaults } = useClient();
  const [name, setName] = useState(source?.name ?? v.provider);
  const [kind, type] = useState<SecretSource["kind"]>(source?.kind ?? "onepassword");
  const [address, url] = useState("");
  const [token, key] = useState("");
  const [unattended, enable] = useState(false);
  const [account, setAccount] = useState(source?.account ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const title = source ? v.rename : v.add;
  async function submit() {
    if (busy) return;
    const parsed = AddSource.safeParse(
      !source && kind === "connect"
        ? { kind, name, address, token, unattended, account: "" }
        : { kind: "onepassword", name, account },
    );
    if (!parsed.success) return setError(kind === "connect" ? v.invalidConnect : v.invalid);
    setBusy(true);
    try {
      if (source) await vaults.rename({ sourceId: source.sourceId, name: parsed.data.name });
      else await vaults.add(parsed.data);
      close();
    } catch (e) {
      setError(vaultError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet
      label={title}
      className="oc-vault-sheet"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <h3>{title}</h3>
      {!source && (
        <label className="fg">
          <span>{v.type}</span>
          <select
            className="fld"
            value={kind}
            onChange={(e) => {
              const k = e.target.value === "connect" ? "connect" : "onepassword";
              type(k);
              key("");
              if (name === v.provider || name === v.connect)
                setName(k === "connect" ? v.connect : v.provider);
            }}
          >
            <option value="connect">{v.connect}</option>
            <option value="onepassword">{v.provider}</option>
          </select>
        </label>
      )}
      <label className="fg">
        <span>{v.name}</span>
        <input
          className="fld"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={160}
        />
      </label>
      {!source && kind === "connect" && (
        <>
          <label className="fg">
            <span>{v.address}</span>
            <input
              className="fld"
              spellCheck={false}
              autoComplete="off"
              value={address}
              onChange={(e) => url(e.target.value)}
            />
          </label>
          <label className="fg">
            <span>{v.token}</span>
            <input
              type="password"
              className="fld"
              autoComplete="new-password"
              value={token}
              onChange={(e) => key(e.target.value)}
            />
          </label>
          <label className="f t12">
            <input
              type="checkbox"
              checked={unattended}
              onChange={(e) => enable(e.target.checked)}
            />
            {v.dedicated}
          </label>
        </>
      )}
      {!source && kind === "onepassword" && (
        <label className="fg">
          <span>{v.account}</span>
          <input
            className="fld"
            autoComplete="off"
            spellCheck={false}
            value={account}
            placeholder={v.optional}
            onChange={(e) => setAccount(e.target.value)}
          />
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="bs">
        <Button disabled={busy} onClick={close}>
          {shared.cancel}
        </Button>
        <Button disabled={busy} kind="primary" onClick={() => void submit()}>
          {busy && <Spinner />}
          {v.save}
        </Button>
      </div>
    </Sheet>
  );
}

function Check({ run }: { run: () => Promise<unknown> }) {
  const [status, setStatus] = useState<string>();
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  async function check() {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    try {
      await run();
      setStatus(v.ok);
    } catch (e) {
      setStatus(vaultError(e));
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <span role="status" className="oc-vault-state k2 t12">
        {busy ? <Spinner /> : (status ?? v.unchecked)}
      </span>
      <Button size="sm" disabled={busy} onClick={() => void check()}>
        {v.check}
      </Button>
    </>
  );
}

function Remove({
  data,
  source,
  saved,
  close,
}: {
  data: VaultSettings;
  source?: SecretSource;
  saved?: SavedSecret;
  close: () => void;
}) {
  const { vaults } = useClient();
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const affected = data.saved.filter((x) => x.reference.sourceId === source?.sourceId);
  async function confirm() {
    if (busy) return;
    setBusy(true);
    try {
      if (source) await vaults.remove({ sourceId: source.sourceId, revision: data.revision });
      else if (saved) await vaults.forget({ id: saved.id });
      close();
    } catch (e) {
      toast(vaultError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Confirm
      info={{
        title: v.removeTitle(
          source ? sourceLabel(data.sources, source.sourceId) : (saved?.name ?? ""),
        ),
        body: v.removeBody(affected.length),
        detail: saved
          ? detail(saved, data.sources, data.saved)
          : affected.map((x) => `${x.name} · ${detail(x, [], affected)}`).join("\n"),
        confirm: v.remove,
        danger: true,
      }}
      busy={busy}
      onClose={close}
      onConfirm={() => void confirm()}
    />
  );
}

function Sources({ data }: { data: VaultSettings }) {
  const { vaults } = useClient();
  const toast = useToast();
  const [edit, setEdit] = useState<SecretSource | "new">();
  const [remove, setRemove] = useState<SecretSource>();
  return (
    <>
      {data.grants?.map(({ scope: g, grantId, reference }) => (
        <div key={grantId} className="sr">
          <Icon name="key" />
          <span>
            {g.title} · {g.service} · {g.field}
            <small>
              {g.purpose} · {g.projectDir} · {g.agentId} ·{" "}
              {sourceLabel(data.sources, reference.sourceId)} · {v.number(reference.itemId)}
            </small>
          </span>
          <span className="v">
            <Button
              size="sm"
              onClick={() => void vaults.revoke({ grantId }).catch((e) => toast(vaultError(e)))}
            >
              {v.revoke}
            </Button>
          </span>
        </div>
      ))}
      {data.sources.map((s) => (
        <div key={s.sourceId} className="sr">
          <Icon name="lock" />
          <span>
            <bdi>{s.name}</bdi>
            <small>
              {s.kind === "connect" ? (
                <>
                  {v.connect} · {s.address}
                  {s.unattended && v.enabled}
                  {s.storage === "memory" && v.memory}
                </>
              ) : (
                <>
                  {v.provider} · {s.account || v.defaultAccount}
                </>
              )}
            </small>
          </span>
          <span className="v">
            <Check run={() => vaults.probe({ sourceId: s.sourceId })} />
            <Button size="sm" onClick={() => setEdit(s)}>
              {v.rename}
            </Button>
            <IconButton
              size="sm"
              icon="trash"
              label={`${v.remove} ${s.name}`}
              onClick={() => setRemove(s)}
            />
          </span>
        </div>
      ))}
      <div className="sr">
        {!data.sources.length && (
          <>
            <span className="k2">{v.empty}</span>
            <span className="sp" />
          </>
        )}
        <Button size="sm" kind="primary" onClick={() => setEdit("new")}>
          <Icon name="plus" size="xs" />
          {v.add}
        </Button>
      </div>
      {edit && (
        <EditSource source={edit === "new" ? undefined : edit} close={() => setEdit(undefined)} />
      )}
      {remove && <Remove data={data} source={remove} close={() => setRemove(undefined)} />}
    </>
  );
}
function Saved({ data }: { data: VaultSettings }) {
  const { vaults } = useClient();
  const [adding, add] = useState(false);
  const [remove, setRemove] = useState<SavedSecret>();
  return (
    <>
      {data.saved.map((s) => (
        <div className="sr" key={s.id}>
          <Icon name="key" />
          <span>
            <bdi>{s.name}</bdi>
            <small>{detail(s, data.sources, data.saved)}</small>
          </span>
          <span className="v">
            <Check run={() => vaults.check(s.reference)} />
            <IconButton
              size="sm"
              icon="trash"
              label={`${v.remove} ${s.name}`}
              onClick={() => setRemove(s)}
            />
          </span>
        </div>
      ))}
      <div className="sr">
        {!data.saved.length && (
          <>
            <span className="k2">{v.nothing}</span>
            <span className="sp" />
          </>
        )}
        <Button size="sm" onClick={() => add(true)}>
          <Icon name="plus" size="xs" />
          {v.pin}
        </Button>
      </div>
      {adding && (
        <VaultPicker
          pin
          sources={data.sources}
          close={() => add(false)}
          choose={async (entry) => {
            await vaults.save(entry);
          }}
        />
      )}
      {remove && <Remove data={data} saved={remove} close={() => setRemove(undefined)} />}
    </>
  );
}
export function useVaultGroups(active: boolean) {
  const { result, retry } = useSources(active);
  const sources = group(
    v.sources,
    item(
      "vaults",
      result ? (
        <Sources data={result} />
      ) : (
        <div className="sr">
          {result === null ? (
            <>
              {v.loadError}
              <Button size="sm" onClick={() => void retry()}>
                {shared.retry}
              </Button>
            </>
          ) : (
            <>
              <Spinner />
              {shared.loading}
            </>
          )}
        </div>
      ),
      v.searchSource,
      ...(result?.sources.flatMap((s) => [s.name, s.account]) ?? []),
      ...(!result?.sources.length ? [v.searchSaved] : []),
    ),
  );
  if (!result?.sources.length) return [sources];
  return [
    sources,
    group(
      v.saved,
      item(
        "saved-secrets",
        <Saved data={result} />,
        v.searchSaved,
        ...result.saved.flatMap((s) => [s.name, s.vault, s.reference.field]),
      ),
    ),
  ];
}

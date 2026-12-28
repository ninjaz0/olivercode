import {
  type SavedSecret,
  SecretReference,
  type SecretSource,
  SourceConfig,
  type VaultItem,
} from "@olivercode/contracts";
import { useCallback, useEffect, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button, Icon, Spinner } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { shared } from "../text.ts";
import { useRead } from "../useAction.ts";
import { v, vaultError } from "./text.ts";
import "./vaults.css";

export type Choice = Omit<SavedSecret, "id">;
export function useSources(active = true) {
  const { vaults } = useClient();
  const read = useRead(
    useCallback(() => vaults.list({}), [vaults]),
    active,
  );
  const { retry } = read;
  useEffect(
    () => (active ? vaults.subscribe(() => void retry()) : undefined),
    [active, retry, vaults],
  );
  return read;
}
export function sourceLabel(sources: SecretSource[], id: string) {
  const source = sources.find((s) => s.sourceId === id);
  if (!source) return "";
  return sources.some((s) => s.sourceId !== id && s.name === source.name)
    ? `${source.name} · ${source.account || v.defaultAccount}`
    : source.name;
}
export function detail(item: Choice, sources: SecretSource[], saved: SavedSecret[] = []) {
  const { sourceId, itemId, field } = item.reference;
  const name = sourceLabel(sources, sourceId);
  const duplicate = saved.some(
    (x) =>
      x.name === item.name &&
      x.vault === item.vault &&
      x.reference.field === field &&
      x.reference.itemId !== itemId &&
      x.reference.sourceId === sourceId,
  );
  return [name, item.vault, v.fieldName(field), duplicate ? v.number(itemId) : ""]
    .filter(Boolean)
    .join(" · ");
}

export function VaultPicker({
  sources,
  close,
  choose,
  pin = false,
}: {
  sources: SecretSource[];
  close: () => void;
  choose: (item: Choice) => Promise<void> | void;
  pin?: boolean;
}) {
  const { vaults } = useClient();
  const [id, setId] = useState(sources[0]?.sourceId ?? "");
  const [query, search] = useState("");
  const [limit, setLimit] = useState(60);
  const [selected, select] = useState<VaultItem>();
  const [field, setField] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { result, retry } = useRead(
    useCallback(async () => {
      try {
        return { items: await vaults.items({ sourceId: id }) };
      } catch (e) {
        return { error: vaultError(e) };
      }
    }, [vaults, id]),
  );
  const matches = result?.items?.filter(
    (x) =>
      x.sourceId === id &&
      [x.title, x.vault, x.itemId].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  const names = new Map<string, number>();
  for (const item of result?.items ?? []) {
    const key = JSON.stringify([item.title, item.vault]);
    names.set(key, (names.get(key) ?? 0) + 1);
  }
  function vaultLabel(x: VaultItem) {
    return names.get(JSON.stringify([x.title, x.vault])) === 1
      ? x.vault
      : `${x.vault} · ${v.number(x.itemId)}`;
  }
  const title = pin ? v.pin : v.choose;
  async function confirm() {
    if (!selected || busy) return;
    const { sourceId, itemId, vaultId, vault } = selected;
    const parsed = SecretReference.safeParse({ sourceId, itemId, vaultId, field });
    if (!parsed.success) return setError(v.badField);
    if (pin && !SourceConfig.shape.name.safeParse(name).success) return setError(v.badName);
    setBusy(true);
    try {
      await choose({ name: name.trim(), reference: parsed.data, vault });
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
      width={460}
      className="oc-vault-sheet"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <h3>{title}</h3>
      {selected ? (
        <>
          <button
            type="button"
            className="sr gp"
            onClick={() => {
              select(undefined);
              setError("");
            }}
            disabled={busy}
          >
            <Icon name="lock" />
            <span className="el">
              <bdi>{selected.title}</bdi>
              <small>
                {sourceLabel(sources, id)} · {vaultLabel(selected)}
              </small>
            </span>
            <span className="v bl">{v.change}</span>
          </button>
          {pin && (
            <label className="fg">
              <span>{v.alias}</span>
              <input
                className="fld"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={160}
              />
            </label>
          )}
          <label className="fg">
            <span>{v.field}</span>
            <input
              className="fld"
              autoComplete="off"
              spellCheck={false}
              value={field}
              onChange={(e) => setField(e.target.value)}
            />
          </label>
          {error && <p role="alert">{error}</p>}
        </>
      ) : (
        <>
          {sources.length > 1 && (
            <label className="fg">
              <span>{v.manager}</span>
              <select
                className="fld"
                value={id}
                onChange={(e) => {
                  setId(e.target.value);
                  setLimit(60);
                }}
              >
                {sources.map((s) => (
                  <option value={s.sourceId} key={s.sourceId}>
                    {s.name} · {s.account || v.defaultAccount}
                  </option>
                ))}
              </select>
            </label>
          )}
          <input
            className="fld"
            type="search"
            autoComplete="off"
            aria-label={v.search}
            placeholder={v.search}
            value={query}
            onChange={(e) => {
              search(e.target.value);
              setLimit(60);
            }}
          />
          <div className="gp oc-vault-list">
            {result === undefined ? (
              <div className="sr">
                <Spinner />
                {shared.loading}
              </div>
            ) : !matches ? (
              <div className="sr" role="alert">
                {result?.error ?? v.loadError}
                <Button size="sm" onClick={() => void retry()}>
                  {shared.retry}
                </Button>
              </div>
            ) : !matches.length ? (
              <div className="sr k2">{query ? v.noResults : v.noItems}</div>
            ) : (
              <>
                {matches.slice(0, limit).map((x) => (
                  <button
                    key={x.itemId}
                    className="sr"
                    type="button"
                    onClick={() => {
                      select(x);
                      setField(x.field);
                      setName(x.title);
                    }}
                  >
                    <Icon name="lock" size="s" />
                    <bdi className="el">{x.title}</bdi>
                    <span className="v t12">
                      <bdi className="el">{vaultLabel(x)}</bdi>
                    </span>
                  </button>
                ))}
                {limit < matches.length && (
                  <button type="button" className="sr bl" onClick={() => setLimit(limit + 60)}>
                    {v.more}
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
      <div className="bs">
        <Button disabled={busy} onClick={close}>
          {shared.cancel}
        </Button>
        {selected && (
          <Button disabled={busy} kind="primary" onClick={() => void confirm()}>
            {busy && <Spinner />}
            {pin ? v.save : v.use}
          </Button>
        )}
      </div>
    </Sheet>
  );
}

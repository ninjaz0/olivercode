import {
  type BalanceDraft,
  BalanceKind,
  type BalanceRow,
  type BalanceStatus,
  type PriceRule,
  PriceRules,
  serviceAddress,
} from "@olivercode/contracts";
import { useEffect, useRef, useState } from "react";
import { agentName } from "../../app/agents.ts";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useApp } from "../../app/store.ts";
import { Button, Spinner } from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import { Select } from "../settings/Controls.tsx";
import { useAction } from "../settings/useAction.ts";
import { balanceText as s } from "./text.ts";
import "./balances.css";

function useBalances() {
  const { balances } = useClient();
  const [data, set] = useState<BalanceStatus | null>();
  const refresh = useRef(() => {});
  useEffect(() => {
    let seq = 0;
    const read = () => {
      const id = ++seq;
      void balances.list({}).then(
        (data) => {
          if (id === seq) set(data);
        },
        () => {
          if (id === seq) set(null);
        },
      );
    };
    refresh.current = read;
    const off = balances.subscribe(read);
    read();
    return () => {
      seq++;
      off();
    };
  }, [balances]);
  return { data, balances, refresh: () => refresh.current() };
}
function value(row: BalanceRow) {
  if (row.remaining !== undefined)
    return `${Number(row.remaining.toFixed(4))} ${row.unit ?? ""}`.trim();
  return `${Number(row.percent?.toFixed(1))}%`;
}
export function BalanceTile() {
  const { data } = useBalances();
  const row = data?.rows.find((r) => r.percent === 0 || r.remaining === 0) ?? data?.rows[0];
  if (!row) return null;
  const failed = data?.sources.find((s) => s.sourceId === row.sourceId)?.error;
  return (
    <button
      type="button"
      className="oc-balance-tile f"
      title={data?.rows.map((r) => `${r.name} · ${r.window}　${value(r)}`).join("\n")}
      onClick={() => go({ page: "usage", tab: "quota" })}
    >
      <span className="el">{row.name}</span>
      <b>
        {failed ? s.stale : s.left} {value(row)}
      </b>
    </button>
  );
}
type Source = BalanceStatus["sources"][number];
function AgentSelect({ id, set }: { id: string; set: (id: string) => void }) {
  const agents = useApp((st) => st.agents);
  const choices = [...agents.keys()].map((value) => ({
    label: agentName(value),
    value,
    key: value,
  }));
  return (
    <Select label={s.agent} value={id ? agentName(id) : s.agent} options={choices} onChange={set} />
  );
}
export function Sources() {
  const { data, balances, refresh } = useBalances();
  const { busy, run } = useAction(balances, s.failed);
  const [edit, set] = useState<Source | "add">();
  if (!data) return data === null ? <Button onClick={refresh}>{s.retry}</Button> : <Spinner />;
  return (
    <section className="oc-balances">
      <div className="f">
        <h3>{s.sources}</h3>
        <span className="sp" />
        <Button size="sm" onClick={() => set("add")}>
          {s.add}
        </Button>
      </div>
      {data.sources.map((src) => {
        const id = { sourceId: src.sourceId };
        const rows = data.rows.filter((r) => r.sourceId === src.sourceId);
        return (
          <div className="gp" key={src.sourceId}>
            <div className="sr">
              <div className="oc-balance-description">
                <b>{src.name}</b> · {s.kinds[src.kind]}
                <small>
                  {src.error
                    ? (s.errors[src.error] ?? s.failed)
                    : src.busy
                      ? s.busy
                      : src.enabled && !rows.length
                        ? s.duplicate
                        : src.address || agentName(src.agentId ?? "")}
                </small>
                {src.storage === "memory" && <small>{s.memory}</small>}
              </div>
              <span className="v f">
                {src.enabled && (
                  <Button
                    size="sm"
                    disabled={src.busy || busy}
                    onClick={() => void run(() => balances.refresh(id))}
                  >
                    {src.busy ? <Spinner /> : s.refresh}
                  </Button>
                )}
                <Button size="sm" onClick={() => set(src)}>
                  {s.edit}
                </Button>
                <button
                  type="button"
                  role="switch"
                  className="sw"
                  aria-label={src.name}
                  aria-checked={src.enabled}
                  disabled={busy}
                  onClick={() => void run(() => balances.enable({ ...id, enabled: !src.enabled }))}
                />
              </span>
            </div>
            {rows.map((r) => (
              <div
                key={JSON.stringify([r.account, r.window, r.unit, r.remaining === undefined])}
                className="sr"
              >
                <span>
                  {r.window} {r.uncertain ? s.uncertain : ""}
                  <small>
                    {new Date(r.at).toLocaleString()}
                    {r.reset && s.reset(new Date(r.reset).toLocaleString())}
                  </small>
                </span>
                <b className="v">
                  {s.left} {value(r)}
                </b>
              </div>
            ))}
          </div>
        );
      })}
      {edit && (
        <SourceEditor src={edit === "add" ? undefined : edit} close={() => set(undefined)} />
      )}
    </section>
  );
}
function SourceEditor({ src, close }: { src?: Source; close: () => void }) {
  const { balances } = useClient();
  const { run, busy } = useAction(balances, s.failed);
  const [kind, change] = useState<BalanceKind>(src?.kind ?? "http");
  const [name, rename] = useState(src?.name ?? "");
  const [agentId, agent] = useState(src?.agentId ?? "");
  const [address, url] = useState(src?.address ?? "");
  const [value, token] = useState("");
  const [userId, user] = useState(src?.userId ?? "");
  const official = kind === "official";
  const ok = official
    ? !!agentId
    : serviceAddress.safeParse(address.trim()).success &&
      (kind !== "newapi" || /^\d+$/.test(userId));
  const moved =
    !official &&
    src?.storage &&
    (src.address !== address.trim() ||
      src.kind !== kind ||
      src.userId !== (kind === "newapi" ? userId : undefined));
  function save() {
    const draft: BalanceDraft = {
      kind,
      name: name.trim(),
      enabled: src?.enabled ?? true,
      ...(official
        ? { agentId }
        : { address: address.trim(), userId: kind === "newapi" ? userId : undefined }),
    };
    void run(async () => {
      await balances.save({
        sourceId: src?.sourceId,
        draft,
        value: official ? undefined : value || undefined,
      });
      close();
    });
  }
  return (
    <Sheet
      label={s.sources}
      width={480}
      onClose={() => {
        if (!busy) close();
      }}
      className="oc-balance-edit"
    >
      <h3>{src ? s.editSource : s.add}</h3>
      <Select
        label={s.kind}
        value={s.kinds[kind]}
        options={BalanceKind.options.map((value) => ({ value, label: s.kinds[value] }))}
        onChange={(v) => {
          change(v);
          token("");
        }}
      />
      <label className="fg">
        <span>{s.name}</span>
        <input
          className="fld"
          value={name}
          maxLength={120}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      {official ? (
        <AgentSelect id={agentId} set={agent} />
      ) : (
        <>
          <label className="fg">
            <span>{s.address}</span>
            <input
              className="fld"
              spellCheck={false}
              value={address}
              placeholder={s.addressHint}
              onChange={(e) => url(e.target.value)}
            />
          </label>
          {kind === "newapi" && (
            <label className="fg">
              <span>{s.user}</span>
              <input
                className="fld"
                inputMode="numeric"
                value={userId}
                onChange={(e) => user(e.target.value)}
              />
            </label>
          )}
          <label className="fg">
            <span>{s.token}</span>
            <input
              className="fld"
              autoComplete="new-password"
              type="password"
              value={value}
              onChange={(e) => token(e.target.value)}
              placeholder={moved ? s.refill : src?.storage ? s.keep : s.optional}
            />
          </label>
          {address && !ok && <span className="am t12">{s.addressError}</span>}
        </>
      )}
      <div className="bs">
        {src && (
          <Button
            disabled={busy}
            kind="danger"
            onClick={() =>
              void run(async () => {
                await balances.remove({ sourceId: src.sourceId });
                close();
              })
            }
          >
            {s.remove}
          </Button>
        )}
        <span className="sp" />
        <Button disabled={busy} onClick={close}>
          {s.cancel}
        </Button>
        <Button
          kind="primary"
          disabled={busy || !ok || !name.trim() || !!(moved && !value)}
          onClick={save}
        >
          {s.save}
        </Button>
      </div>
    </Sheet>
  );
}
export function Prices() {
  const {
    settings: { usage },
    update,
  } = useSettings();
  const { busy, run } = useAction(usage, s.failed);
  const rules = usage.pricing ?? [];
  const [show, open] = useState(false);
  const [edit, choose] = useState<PriceRule>();
  const [agentId, agent] = useState("");
  const [name, rename] = useState("");
  const [aliases, alias] = useState("");
  const [rates, price] = useState(["", "", "", ""]);
  function pick(r?: PriceRule) {
    choose(r);
    agent(r?.agentId ?? "");
    rename(r?.model ?? "");
    alias(r?.aliases.join("，") ?? "");
    price(r?.rates?.map(String) ?? ["", "", "", ""]);
  }
  const rest = rules.filter((r) => r !== edit);
  const hasRate = rates.some(Boolean);
  const next = PriceRules.safeParse([
    ...rest,
    {
      agentId,
      model: name.trim(),
      aliases: aliases
        .split(/[,，\n]/)
        .map((v) => v.trim())
        .filter(Boolean),
      rates: hasRate ? rates.map(Number) : undefined,
    },
  ]);
  const valid =
    agentId && next.success && (hasRate ? rates.every((v) => !!v.trim()) : !!aliases.trim());
  function save(pricing: PriceRule[]) {
    void run(async () => {
      await update({ usage: { ...usage, pricing } });
      pick();
      open(false);
    });
  }
  return (
    <>
      <Button size="sm" onClick={() => open(true)}>
        {s.prices}
      </Button>
      {show && (
        <Sheet label={s.prices} width={520} onClose={() => open(false)} className="oc-balance-edit">
          <h3>{s.prices}</h3>
          {!!rules.length && (
            <Select
              label={s.model}
              value={edit?.model ?? s.newRule}
              options={[
                { value: undefined, label: s.newRule },
                ...rules.map((r) => ({
                  key: r.agentId + r.model,
                  value: r,
                  label: `${agentName(r.agentId)} · ${r.model}`,
                })),
              ]}
              onChange={pick}
            />
          )}
          <AgentSelect id={agentId} set={agent} />
          <label className="fg">
            <span>{s.model}</span>
            <input className="fld" value={name} onChange={(e) => rename(e.target.value)} />
          </label>
          <label className="fg">
            <span>{s.aliases}</span>
            <input
              className="fld"
              value={aliases}
              placeholder={s.aliasHint}
              onChange={(e) => alias(e.target.value)}
            />
          </label>
          <b className="t12">{s.priceUnit}</b>
          <div className="oc-price-grid">
            {s.rates.map((label, i) => (
              <label className="fg" key={label}>
                <span>{label}</span>
                <input
                  className="fld"
                  type="number"
                  step="any"
                  min={0}
                  value={rates[i]}
                  onChange={(e) => price(rates.map((r, j) => (i === j ? e.target.value : r)))}
                />
              </label>
            ))}
          </div>
          {agentId && name && !next.success && <span className="am t12">{s.priceError}</span>}
          <div className="bs">
            {edit && (
              <Button disabled={busy} kind="danger" onClick={() => save(rest)}>
                {s.remove}
              </Button>
            )}
            <span className="sp" />
            <Button onClick={() => open(false)}>{s.cancel}</Button>
            <Button
              kind="primary"
              disabled={!valid || busy}
              onClick={() => {
                if (next.success) save(next.data);
              }}
            >
              {s.save}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}

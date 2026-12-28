import { type CatalogItem, SetupAgent } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button, IconButton } from "../../../kit/basic.tsx";
import {
  AccountButtons,
  Avatar,
  ErrorLine,
  InstallButton,
  iconOf,
  Loading,
  Progress,
} from "./controls.tsx";
import { copy, problem } from "./text.ts";
import type { View } from "./useSetup.ts";

export function Catalog({
  view,
  back,
  select,
}: {
  view: View;
  back?: () => void;
  select?: (id: string) => void;
}) {
  const { setup, shell } = useClient();
  const compact = !back;
  const source = compact ? "vendors" : "registry";
  const [search, setSearch] = useState({ query: "" });
  const [items, setItems] = useState<CatalogItem[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setItems(undefined);
    setError("");
    void setup.catalog({ source, query: search.query }).then(
      (r) => {
        if (alive) setItems(r.items);
      },
      (e) => {
        if (alive) setError(problem(e, copy.failedRegistry));
      },
    );
    return () => {
      alive = false;
    };
  }, [source, search, setup]);
  async function add(item: CatalogItem) {
    await view.act(item.sourceId, copy.checking, copy.failedSave, async () => {
      const a = await setup.addAccount({ name: item.name, driverId: item.sourceId });
      void view.inspect(a);
      if (select) select(a.agentId);
    });
  }
  const rows = (
    <>
      <ErrorLine message={error} retry={() => setSearch({ ...search })} />
      {!items && !error && <Loading>{copy.loading}</Loading>}
      {items?.length === 0 && <div className="pk k3">{copy.noneFound}</div>}
      {items?.map((item) => {
        const id = item.sourceId;
        const current = view.agents?.find((a) => a.agentId === id || a.driverId === id);
        const disabled = view.busy.has(id);
        const manual = item.action === "manual" || item.action === "unsupported";
        return (
          <div key={id}>
            <div className={compact ? "pk" : "pk ai-catalog"}>
              <Avatar icon={iconOf(id)} />
              <div className={compact ? "ai-limit sp" : "ai-limit"} title={item.command}>
                <b>
                  {item.name} {item.version}
                </b>
                {(!compact || !item.command) && (
                  <small className="k3 m">
                    {item.command ?? (id === "pi" ? copy.noAcp : item.platform)}
                  </small>
                )}
                {manual && id !== "pi" && (
                  <small className="k3">
                    {item.action === "manual" ? copy.manual : copy.unsupported}
                  </small>
                )}
              </div>
              {(!compact || item.action === "local" || manual) && (
                <IconButton
                  size="sm"
                  label={copy.docs(item.name)}
                  icon="web"
                  onClick={() =>
                    void shell
                      .openUrl({ url: item.homepage })
                      .catch(() => view.error(id, copy.failedRegistry))
                  }
                />
              )}
              {view.installs.has(id) ? (
                <Progress id={id} view={view} />
              ) : current ? (
                select && (current.state !== "missing" || item.action === "local") ? (
                  <Button size="sm" onClick={() => select?.(current.agentId)}>
                    {copy.settings}
                  </Button>
                ) : (
                  <AccountButtons view={view} agent={current} />
                )
              ) : item.action === "local" ? (
                <Button
                  size="sm"
                  disabled={disabled}
                  title={copy.local}
                  onClick={() => void add(item)}
                >
                  {disabled ? copy.checking : copy.add}
                </Button>
              ) : (
                item.action === "install" && (
                  <InstallButton
                    view={view}
                    items={[
                      SetupAgent.parse({
                        agentId: id,
                        registryVersions: item.registryVersions,
                        state: "missing",
                        name: item.name,
                        source: "custom",
                        enabled: true,
                      }),
                    ]}
                  />
                )
              )}
            </div>
            <ErrorLine message={view.errors.get(id)} />
          </div>
        );
      })}
    </>
  );
  if (compact) return rows;
  return (
    <>
      <div className="f ai-nav">
        <IconButton label={copy.back} icon="cl" onClick={back} />
        <h3>{copy.catalog}</h3>
      </div>
      <input
        type="search"
        className="fld ai-search"
        value={search.query}
        placeholder={copy.search}
        aria-label={copy.search}
        onChange={(e) => setSearch({ query: e.target.value })}
      />
      <div className="ai-rows">
        <div className="k3 t12 ai-note">{copy.manualHint}</div>
        {rows}
      </div>
    </>
  );
}

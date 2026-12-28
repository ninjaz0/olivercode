import { ForgeConnect, ForgeKind, type ForgeRepo, SiteTracker } from "@olivercode/contracts";
import { useCallback, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useResource } from "../../diff/queries.ts";
import { Button, Segmented, Toggle } from "../../kit/basic.tsx";
import { Dialog, Pending, useAction } from "./shared.tsx";
import { problem, sites, siteText as t } from "./text.ts";

export function Sites({
  choose,
  changed,
}: {
  choose?: (repo: ForgeRepo) => void;
  changed?: () => void;
}) {
  const { forge, issues } = useClient();
  const status = useResource(useCallback(() => issues.status({}), [issues]));
  const query = useResource(useCallback(() => forge.sites({}), [forge]));
  const [adding, show] = useState(false);
  const [remove, setRemove] = useState<string>();
  const { busy, run, error } = useAction();
  return (
    <>
      {query.data?.sites.map(({ repo, account, auth }) => (
        <div className="sr" key={repo.site.id}>
          <span className="sp">
            <b>
              {sites[repo.site.kind].label} · {repo.owner}/{repo.name}
            </b>
            <small className="m">
              {repo.site.origin} · {account} ·{" "}
              {auth === "token" ? t.token : sites[repo.site.kind].cli}
            </small>
          </span>
          {!choose &&
            SiteTracker.safeParse(repo.site.kind).success &&
            (status.data?.connections.some((c) => c.account === repo.site.id) ? (
              <span className="m">{t.added}</span>
            ) : (
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await issues.connect({
                      tracker: SiteTracker.parse(repo.site.kind),
                      siteId: repo.site.id,
                    });
                    status.retry();
                  })
                }
              >
                {t.include}
              </Button>
            ))}
          {choose ? (
            <Button size="sm" onClick={() => choose(repo)}>
              {t.open}
            </Button>
          ) : (
            <Button size="sm" disabled={busy} onClick={() => setRemove(repo.site.id)}>
              {t.remove}
            </Button>
          )}
        </div>
      ))}
      {!remove && error != null && <p role="alert">{problem(error)}</p>}
      {query.error != null && <Pending {...query} />}
      <div className="sr">
        <Button size="sm" onClick={() => show(true)}>
          {t.add}
        </Button>
      </div>
      {adding && (
        <Connect
          close={() => show(false)}
          done={(repo) => {
            show(false);
            query.retry();
            changed?.();
            choose?.(repo);
          }}
        />
      )}
      {remove && (
        <Dialog label={t.remove} close={() => setRemove(undefined)}>
          <p>{t.removeNote}</p>
          {error != null && <p role="alert">{problem(error)}</p>}
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const current = await issues.status({});
                const row = current.connections.find(
                  (c) => c.account === remove && SiteTracker.safeParse(c.tracker).success,
                );
                if (row)
                  await issues.disconnect({
                    account: { tracker: row.tracker, host: row.host, account: row.account },
                    revision: current.revision,
                  });
                await forge.forgetSite({ id: remove });
                query.retry();
                setRemove(undefined);
                changed?.();
              })
            }
          >
            {t.remove}
          </Button>
        </Dialog>
      )}
    </>
  );
}
function Connect({ close, done }: { close: () => void; done: (repo: ForgeRepo) => void }) {
  const { forge } = useClient();
  const [kind, set] = useState<ForgeKind>("gitlab");
  const [origin, address] = useState(sites.gitlab.origin);
  const [path, edit] = useState("");
  const [token, enter] = useState("");
  const [auth, mode] = useState<"cli" | "token">("cli");
  const [write, allow] = useState(false);
  const [publish, setPublish] = useState(false);
  const [issues, setIssues] = useState(false);
  const { busy, run, error } = useAction();
  const current = sites[kind];
  const comments =
    kind !== "gitcafe" && kind !== "origin" && (kind !== "tanstack" || auth === "token");
  const i = path.lastIndexOf("/");
  const input = ForgeConnect.safeParse({
    kind,
    origin,
    owner: i < 0 ? "" : path.slice(0, i),
    name: path.slice(i + 1),
    write: comments && write,
    publish,
    issues: current.tracker && issues,
    secret: auth === "token" ? token.trim() : undefined,
  });
  return (
    <Dialog label={t.add} close={close}>
      <div className="pr-picker">
        <label className="sr">
          <span className="sp">{t.site}</span>
          <select
            className="fld pr-site-kind"
            disabled={busy}
            value={kind}
            onChange={(e) => {
              const k = ForgeKind.parse(e.target.value);
              set(k);
              address(sites[k].origin);
              mode(sites[k].cli ? "cli" : "token");
              enter("");
              allow(false);
              setIssues(false);
              setPublish(false);
            }}
          >
            {ForgeKind.options.map((k) => (
              <option key={k} value={k}>
                {sites[k].label}
              </option>
            ))}
          </select>
        </label>
        <input
          className="fld"
          aria-label={t.origin}
          placeholder={t.origin}
          disabled={busy || current.fixed}
          value={origin}
          onChange={(e) => {
            address(e.target.value);
            enter("");
          }}
        />
        <input
          className="fld"
          aria-label={current.path}
          placeholder={current.path}
          disabled={busy}
          value={path}
          onChange={(e) => edit(e.target.value)}
        />
        {kind === "origin" ? (
          <small className="m">{t.originCli}</small>
        ) : (
          current.cli && (
            <Segmented<"cli" | "token">
              label={t.auth}
              value={auth}
              options={[
                { value: "cli", label: t.cli + current.cli },
                { value: "token", label: t.token },
              ]}
              onChange={(value) => {
                mode(value);
                enter("");
              }}
            />
          )
        )}
        {auth === "token" && (
          <input
            type="password"
            autoComplete="off"
            className="fld"
            placeholder={kind === "bitbucket" ? t.bitbucketToken : t.secret}
            aria-label={t.secret}
            value={token}
            disabled={busy}
            onChange={(e) => enter(e.target.value)}
          />
        )}
        {comments && (
          <div className="sr">
            <span className="sp">{t.comment}</span>
            <Toggle checked={write} onChange={allow} label={t.comment} />
          </div>
        )}
        {!["gitcafe", "origin", "tanstack"].includes(kind) && (
          <div className="sr">
            <span className="sp">{kind === "gitlab" ? t.publishAndOpen : t.publish}</span>
            <Toggle
              checked={publish}
              onChange={setPublish}
              label={kind === "gitlab" ? t.publishAndOpen : t.publish}
            />
          </div>
        )}
        {current.tracker && (
          <div className="sr">
            <span className="sp">{t.issues}</span>
            <Toggle checked={issues} onChange={setIssues} label={t.issues} />
          </div>
        )}
        {error != null && <p role="alert">{problem(error)}</p>}
        <Button
          kind="primary"
          disabled={busy || !input.success}
          onClick={() =>
            void run(async () => {
              if (input.success)
                try {
                  done((await forge.connectSite(input.data)).repo);
                } finally {
                  enter("");
                }
            })
          }
        >
          {t.connect}
        </Button>
      </div>
    </Dialog>
  );
}

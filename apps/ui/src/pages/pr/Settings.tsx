import { ForgeHost, ForgeRepo, type ForgeSetupPlan } from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useResource } from "../../diff/queries.ts";
import { Button, Icon, IconButton } from "../../kit/basic.tsx";
import { Dialog, Pending, repository, useAction } from "./shared.tsx";
import { api, git, t } from "./text.ts";

export function Settings({ repo, changed }: { repo?: ForgeRepo; changed?: () => void }) {
  const { forge, shell } = useClient();
  const [host, setHost] = useState(repo?.host ?? "github.com"),
    [address, setAddress] = useState(host),
    [domain, setDomain] = useState(false);
  const [plan, setPlan] = useState<ForgeSetupPlan>(),
    [code, setCode] = useState(""),
    [actionId, setId] = useState("");
  // Known before the request leaves: the code can arrive before the next render.
  const current = useRef("");
  const { busy, run, error } = useAction();
  const q = useResource(useCallback(() => forge.connection({ host, repo }), [forge, host, repo]));
  const status = q.data;
  useEffect(
    () =>
      forge.subscribe((e) => {
        if (e.type === "device" && current.current === e.actionId) setCode(e.code);
      }),
    [forge],
  );
  const start = (kind: ForgeSetupPlan["kind"], account?: string) =>
    run(async () => {
      setCode("");
      setPlan(await forge.setupPlan({ host, kind, account }));
    });
  const exec = () =>
    run(async () => {
      if (!plan) return;
      const id = crypto.randomUUID();
      current.current = id;
      setId(id);
      try {
        await forge.setup({ actionId: id, version: plan.version, planId: plan.planId });
        q.retry();
        changed?.();
      } finally {
        setCode("");
        setPlan(undefined);
      }
    });
  return (
    <div className="pr-settings">
      <div className="fr">
        <Icon name="merge" />
        <b className="sp el">{repo ? repository(repo) : host}</b>
        {!repo && (
          <Button size="sm" onClick={() => setDomain(!domain)}>
            {t.host}
          </Button>
        )}
        <IconButton icon="reload" size="sm" label={t.reload} onClick={q.retry} />
      </div>
      {domain && (
        <div className="pr-row">
          <input
            className="fld sp"
            value={address}
            aria-label={t.host}
            onChange={(e) => setAddress(e.target.value.toLowerCase())}
          />
          <Button
            disabled={!ForgeHost.safeParse(address).success}
            onClick={() => {
              setHost(address);
              setDomain(false);
            }}
          >
            {t.ok}
          </Button>
        </div>
      )}
      {!status ? (
        <Pending {...q} />
      ) : (
        <>
          <div className="fr">
            <span className="sp">GitHub CLI</span>
            <span className="k2">{status.version}</span>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => start(status.installed ? "login" : "install")}
            >
              {status.installed ? t.login : t.install}
            </Button>
          </div>
          <div className="fr">
            {t.api}
            <span className="sp" />
            <span className={status.api === "ok" ? "gr" : "am"}>{api[status.api]}</span>
          </div>
          <div className="fr">
            {t.git}
            <span className="sp" />
            {git[status.git]}
          </div>
          {status.accounts.map((a) => (
            <div className="pr-account" key={a.login}>
              <div className="pr-row">
                <b>@{a.login}</b>
                {a.active && <span className="tag A">{t.active}</span>}
                {status.selected === a.login && <span className="tag">{t.selected}</span>}
                <span className="sp" />
                {!a.active && a.valid && (
                  <Button size="sm" onClick={() => start("switch", a.login)} disabled={busy}>
                    {t.switch}
                  </Button>
                )}
                {repo &&
                  a.valid &&
                  [false, true].map((org) => (
                    <Button
                      key={String(org)}
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await forge.select({ repo, account: a.login, organization: org });
                          q.retry();
                          changed?.();
                        })
                      }
                    >
                      {org ? t.organization : t.choose}
                    </Button>
                  ))}
              </div>
              <div className={a.storage === "plaintext" ? "rd" : "k2"}>{t[a.storage]}</div>
            </div>
          ))}
        </>
      )}
      {error != null && !plan && <Pending error={error} />}
      {plan && (
        <Dialog label={t[plan.kind]} close={() => setPlan(undefined)} busy={busy} error={error}>
          <p>
            {plan.kind === "login"
              ? t.loginHint
              : plan.kind === "switch"
                ? t.switchHint
                : t.installHint}
          </p>
          <div className="path">
            {plan.url ?? plan.host} {plan.account} {plan.release}
          </div>
          {code && (
            <div className="pr-row">
              <span className="k2">{t.device}</span>
              <b className="pr-code sp">{code}</b>
              <Button
                kind="primary"
                size="sm"
                onClick={() => {
                  // gh only prints the address when it runs without a terminal.
                  void navigator.clipboard.writeText(code).catch(() => {});
                  void shell.openUrl({ url: `https://${host}/login/device` }).catch(() => {});
                }}
              >
                {t.openLogin}
              </Button>
            </div>
          )}
          <div className="bs">
            <Button
              onClick={() =>
                busy ? void forge.cancel({ actionId }).catch(() => {}) : setPlan(undefined)
              }
            >
              {t.cancel}
            </Button>
            <Button kind="primary" disabled={busy} onClick={exec}>
              {t[plan.kind]}
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
export function parseAddress(value: string, current?: ForgeRepo) {
  const simple = /^#?([1-9]\d*)$/.exec(value.trim());
  if (simple && current && Number.isSafeInteger(Number(simple[1])))
    return { repo: current, number: Number(simple[1]) };
  const match =
    /^https:\/\/([\w.-]+)\/([\w-]+)\/([\w.-]+?)(?:\.git)?(?:\/pull\/([1-9]\d*))?\/?$/i.exec(
      value.trim(),
    );
  if (!match) return;
  const repo = ForgeRepo.safeParse({
    host: match[1]?.toLowerCase(),
    owner: match[2],
    name: match[3],
  }).data;
  const number = match[4] ? Number(match[4]) : undefined;
  if (repo && (!number || Number.isSafeInteger(number))) return { repo, number };
}

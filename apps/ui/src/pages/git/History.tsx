import type { GitChanges, GitSource } from "@olivercode/contracts";
import { useCallback, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Check } from "../../diff/shared.tsx";
import { Button, Icon, IconButton, Segmented } from "../../kit/basic.tsx";
import { Branches, Pages } from "./Branch.tsx";
import { clean, Pending, short, useRead, Window } from "./shared.tsx";
import { gitText as t } from "./text.ts";

export function History({
  workDir,
  main,
  head,
  choose,
  close,
}: {
  workDir: string;
  main?: string;
  head?: string;
  choose: (s: GitSource) => void;
  close: () => void;
}) {
  const { git } = useClient();
  const [page, setPage] = useState(0);
  const [unique, setUnique] = useState(false);
  const read = useRead(
    useCallback(
      () =>
        git.commits({
          workDir,
          head,
          offset: page * 30,
          limit: 30,
          uniqueTo: unique ? main : undefined,
        }),
      [git, workDir, head, main, page, unique],
    ),
  );
  const { data } = read;
  return (
    <Window title={t.history} close={close}>
      {main && (
        <Check
          checked={unique}
          onChange={() => {
            setUnique(!unique);
            setPage(0);
          }}
        >
          {t.unique}
          <span className="m el k3">{clean(main.replace(/^refs\/(?:heads|remotes)\//, ""))}</span>
        </Check>
      )}
      {!data ? (
        <Pending {...read} />
      ) : (
        <>
          <div className="gp oc-git-files">
            {data.commits.length ? (
              data.commits.map((c) => (
                <button
                  type="button"
                  key={c.oid}
                  className="sr"
                  onClick={() => choose({ kind: "commit", oid: c.oid })}
                >
                  <span className="sp">
                    <b>{clean(c.subject)}</b>
                    <small>
                      {clean(c.author)} · {new Date(c.at).toLocaleDateString()}
                    </small>
                  </span>
                  <span className="m t12 k2">{short(c.oid)}</span>
                </button>
              ))
            ) : (
              <div className="sr k2">{t.noHistory}</div>
            )}
          </div>
          <Pages page={page} setPage={setPage} more={data.more} />
        </>
      )}
    </Window>
  );
}
export function Compare({
  workDir,
  root,
  source,
  view,
  change,
  history,
  reload,
}: {
  workDir: string;
  root?: string;
  source: GitSource;
  view?: GitChanges;
  change: (s: GitSource) => void;
  history: () => void;
  reload: () => void;
}) {
  const [select, setSelect] = useState(false);
  const base = view?.base ?? (source.kind === "main" ? source.base : undefined);
  return (
    <div className="f oc-git-compare k2">
      {root && workDir !== root && <span className="oc-git-point m">{clean(root)}</span>}
      {source.kind === "commit" ? (
        <>
          <Button size="sm" onClick={history}>
            {short(source.oid)}
            <Icon name="cd" size="xs" />
          </Button>
          {view && (
            <span>
              {view.left ? t.first : t.initial} {short(view.left)}
            </span>
          )}
        </>
      ) : source.kind === "working" ? (
        <span>
          {t.workingHint} · {short(view?.left)}
        </span>
      ) : (
        <>
          <button type="button" className="pl f" onClick={() => setSelect(true)}>
            <Icon name="branch" size="s" />
            <span className="el">
              {base ? clean(base.replace(/^refs\/(?:heads|remotes)\//, "")) : t.selectBase}
            </span>
            <Icon name="cd" size="xs" />
          </button>
          {view && (
            <span>
              {t.fork} · <span className="m">{short(view.left)}</span>
            </span>
          )}
          <Segmented
            label={t.main}
            size="sm"
            value={source.includeWorking ? "include" : "exclude"}
            options={[
              { value: "include", label: t.include },
              { value: "exclude", label: t.exclude },
            ]}
            onChange={(value) => change({ ...source, includeWorking: value === "include" })}
          />
          {select && (
            <Branches
              workDir={workDir}
              choose={(b) => {
                change({ ...source, base: b.ref });
                setSelect(false);
              }}
              close={() => setSelect(false)}
            />
          )}
        </>
      )}
      {view?.truncated && <span className="am">{t.truncated}</span>}
      <span className="sp" />
      <IconButton size="sm" label={t.reload} icon="reload" onClick={reload} />
    </div>
  );
}

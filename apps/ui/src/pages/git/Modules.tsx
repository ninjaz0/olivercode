import { useCallback, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { useConnection } from "./Connection.tsx";
import { clean, Pending, short, useAction, useRead, version, Window } from "./shared.tsx";
import { gitText as t } from "./text.ts";

export function Modules({ workDir, close }: { workDir: string; close: () => void }) {
  const { git } = useClient();
  const query = useRead(useCallback(() => git.submodules({ workDir }), [git, workDir]));
  const action = useAction();
  const [depth, setDepth] = useState("");
  const [path, pick] = useState("");
  const modules = query.data?.modules;
  const selected = modules?.find((m) => m.path === path && !m.exists);
  const connection = useConnection(selected?.url ?? "", action.busy);
  return (
    <Window
      title="下载附属仓库"
      close={close}
      busy={action.busy}
      stop={action.stop}
      info={action.message}
      error={action.error}
      confirm={action.error ? t.reload : t.download}
      disabled={!action.error && (!selected || connection.blocked)}
      onConfirm={() => {
        if (action.error) {
          action.setError(undefined);
          connection.reset();
          query.retry();
          return;
        }
        if (!selected) return;
        void action.run(async (actionId) => {
          const access = await connection.ask(actionId);
          if (access === null) return;
          await git.downloadModule({
            ...version(selected),
            depth: Number(depth) || undefined,
            workDir,
            access,
            actionId,
          });
          pick("");
          query.retry();
        });
      }}
    >
      {!modules ? (
        <Pending {...query} />
      ) : !modules.length ? (
        <p>当前版本没有可下载的附属仓库</p>
      ) : (
        <div className="gp oc-git-files">
          {modules.map((m) => (
            <button
              type="button"
              key={m.path}
              className="sr"
              disabled={m.exists || action.busy}
              aria-pressed={m === selected}
              onClick={() => {
                connection.reset();
                pick(m.path);
              }}
            >
              <span className="sp">
                {clean(m.path)} · {short(m.commit)}
                <small className="m">{clean(m.url)}</small>
              </span>
              {m.exists ? "已有文件" : m === selected ? "已选" : ""}
            </button>
          ))}
        </div>
      )}
      {selected && (
        <input
          type="number"
          className="fld"
          min={1}
          max={1000000}
          aria-label={t.moduleDepth}
          placeholder={t.allDepth}
          value={depth}
          onChange={(e) => setDepth(e.target.value)}
        />
      )}
      {connection.prompt}
    </Window>
  );
}

import {
  type AppClient,
  credential,
  type GitPreferences,
  type NativeEnginePort,
} from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button } from "../../kit/basic.tsx";
import { useConnection } from "./Connection.tsx";
import { clean, Pending, useAction, useRead, version, Window } from "./shared.tsx";
import { branchWord, validStem } from "./start.ts";
import { gitText as t } from "./text.ts";

type Choice = {
  workDir: string;
  online: boolean;
  base?: string;
  text: string;
  prefs: GitPreferences;
};
type Start = { base?: string; baseCommit?: string; branchStem?: string };
type Plan = Awaited<ReturnType<AppClient["git"]["startPlan"]>>;
export function useCopyStart() {
  const [pending, set] = useState<Choice>();
  const resolve = useRef<((value?: Start) => void) | undefined>(undefined);
  useEffect(() => () => resolve.current?.(), []);
  function finish(value?: Start) {
    resolve.current?.(value);
    resolve.current = undefined;
    set(undefined);
  }
  return {
    request: (choice: Choice) =>
      new Promise<Start | undefined>((done) => {
        resolve.current?.();
        resolve.current = done;
        set(choice);
      }),
    dialog: pending && <CopyStart {...pending} finish={finish} />,
  };
}
function CopyStart({
  workDir,
  online,
  base,
  text,
  prefs,
  finish,
}: Choice & { finish: (value?: Start) => void }) {
  const { git, engine } = useClient();
  const remoteRef = online && base ? `refs/remotes/${base}` : undefined;
  const read = useRead<Plan | null>(
    useCallback(
      async () => (online ? git.startPlan({ workDir, remoteRef }) : null),
      [git, workDir, online, remoteRef],
    ),
  );
  const plan = read.data;
  const action = useAction();
  const login = useConnection(plan?.url ?? "", action.busy);
  const prefix = prefs.prefix ?? "";
  const custom = !!prefix || (!!prefs.naming && prefs.naming !== "random");
  const [name, setName] = useState(prefix + (prefs.naming === "task" ? branchWord(text) : "task"));
  const [notice, setNotice] = useState("");
  const nameIt = () =>
    void action.run(async () => {
      const input = [prefs.branchAdvice, t.taskMaterial, Array.from(text).slice(0, 380).join("")]
        .filter(Boolean)
        .join("\n");
      if (!credential.test(input)) {
        const writer: NativeEnginePort = engine;
        const r = await writer.request({
          type: "generate_text",
          requestId: crypto.randomUUID(),
          projectDir: workDir,
          purpose: "branch",
          input,
        });
        if (
          r.type === "generate_text" &&
          r.source === "model" &&
          validStem(prefix + r.text) &&
          !credential.test(r.text)
        ) {
          setName(prefix + r.text);
          setNotice("");
          return;
        }
      }
      setNotice(t.nameFallback);
      setName(prefix + branchWord(text));
    });
  const apply = () =>
    void action.run(async (actionId) => {
      const access = plan ? await login.ask(actionId) : undefined;
      if (access === null) return;
      const start = plan
        ? await git.fetchStart({ workDir, actionId, ...version(plan), access })
        : { base };
      finish({ ...start, branchStem: custom ? name : undefined });
    });
  return (
    <Window
      title={t.copyStart}
      close={() => finish()}
      busy={action.busy}
      info={action.message}
      error={action.error}
      stop={action.stop}
      confirm={action.error ? t.reload : t.startCopy}
      disabled={
        !action.error && ((online && !plan) || login.blocked || (custom && !validStem(name)))
      }
      onConfirm={
        action.error
          ? () => {
              login.reset();
              read.retry();
              action.setError(undefined);
            }
          : apply
      }
    >
      {online &&
        (!plan ? (
          <Pending {...read} />
        ) : (
          <div className="path m">
            {clean(plan.url)}
            <div>
              {t.latest} · {clean(plan.remote)}/{clean(plan.branch)}
            </div>
          </div>
        ))}
      {custom && (
        <>
          <div className="f">
            <input
              className="fld m"
              aria-label={t.branchName}
              maxLength={128}
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={action.busy}
            />
            {prefs.naming === "model" && (
              <Button size="sm" disabled={action.busy} onClick={nameIt}>
                {t.nameIt}
              </Button>
            )}
          </div>
          <p className="t12 k2">{validStem(name) ? t.nameSuffix : t.nameInvalid}</p>
          {notice && <p role="status">{notice}</p>}
        </>
      )}
      {login.prompt}
    </Window>
  );
}

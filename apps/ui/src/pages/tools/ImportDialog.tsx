import { type AppClient, blankNames, type Tool } from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { Button, Icon, Spinner } from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import { demoPickers, pickers } from "./actions.ts";
import { Badge, sizeLabel } from "./common.tsx";
import { errorText, t } from "./text.ts";

type Review = Awaited<ReturnType<AppClient["tools"]["inspect"]>>;
function Contents({ review }: { review: Review }) {
  const { manifest, files } = review;
  const runnable = files.filter((f) => f.runnable).map((f) => f.path);
  const commands = review.commands.filter(
    (command) => manifest.commands.includes(command) || !runnable.includes(command),
  );
  return (
    <>
      <div className="f tools-review">
        <Badge manifest={manifest} large />
        <div>
          <h3>{manifest.name}</h3>
          <span className="k3">
            {manifest.author ? t.author(manifest.author) : t.unknownAuthor}
          </span>
        </div>
      </div>
      <div className="gp tools-review-list">
        <details>
          <summary>
            {t.prompts}
            <span>
              {t.reviewCount(manifest.prompts.length, blankNames(manifest.prompts).length)}
            </span>
          </summary>
          <pre>{manifest.prompts.join("\n\n")}</pre>
        </details>
        <details>
          <summary>
            {t.files}
            <span>{t.filesCount(files.length)}</span>
          </summary>
          <pre>{files.map((f) => `${f.path}   ${sizeLabel(f.size)}`).join("\n") || t.none}</pre>
        </details>
        <div>
          {t.commands}
          <span className="am b">{t.cmdCount(commands.length)}</span>
          {commands.map((command) => (
            <pre key={command}>{command}</pre>
          ))}
        </div>
        {!!runnable.length && (
          <div>
            {t.executables}
            <span className="am b">{t.filesCount(runnable.length)}</span>
            {runnable.map((path) => (
              <pre key={path}>{path}</pre>
            ))}
          </div>
        )}
      </div>
      <p className="t12">
        {t.risk}
        {t.importPermission}
      </p>
    </>
  );
}

export function ImportDialog({
  close,
  installed,
  demo,
}: {
  close: () => void;
  installed: (tool: Tool) => void;
  demo?: boolean;
}) {
  const client = useClient();
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<string>(undefined);
  const locked = useRef(false);
  const alive = useRef(true);
  const inspect = useCallback(
    async (folder: boolean) => {
      if (locked.current) return;
      locked.current = true;
      setBusy(true);
      setError("");
      try {
        const dialog = pickers(client);
        const source = folder
          ? (await dialog.pickFolder({})).path
          : (await dialog.pickFiles({ multiple: false })).paths[0];
        if (!source || !alive.current) return;
        const result = await client.tools.inspect({ source });
        if (!alive.current) {
          await client.tools.cancelImport({ importId: result.importId });
          return;
        }
        active.current = result.importId;
        setReview(result);
      } catch (error) {
        setError(errorText(error, t.inspectError));
      } finally {
        locked.current = false;
        setBusy(false);
      }
    },
    [client],
  );
  useEffect(() => {
    alive.current = true;
    if (demo && demoPickers.has(client.tools)) void inspect(false);
    return () => {
      alive.current = false;
      if (active.current)
        void client.tools.cancelImport({ importId: active.current }).catch(() => {});
    };
  }, [client, demo, inspect]);
  async function accept() {
    if (locked.current || !review) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      const tool = await client.tools.import({ importId: review.importId });
      active.current = undefined;
      installed(tool);
    } catch (error) {
      setError(errorText(error, t.inspectError));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return (
    <Sheet
      label={review ? t.review : t.import}
      width={review ? 460 : 440}
      className="tools-sheet"
      onClose={() => {
        if (!busy) close();
      }}
    >
      {review ? (
        <Contents review={review} />
      ) : (
        <>
          <h3>{t.import}</h3>
          <button
            type="button"
            className="drop"
            aria-label={t.importFile}
            disabled={busy}
            onClick={() => inspect(false)}
          >
            {busy ? <Spinner /> : <Icon name="ext" />}
            <b>{t.importFile}</b>
            <span className="k3 t12">{t.importHint}</span>
          </button>
          <Button
            kind="outline"
            className="tools-whole"
            disabled={busy}
            onClick={() => inspect(true)}
          >
            <Icon name="folder" size="s" />
            {t.importFolder}
          </Button>
        </>
      )}
      {error && (
        <p className="rd" role="alert">
          {error}
        </p>
      )}
      <div className="bs">
        <Button size="lg" disabled={busy} onClick={close}>
          {review ? t.decline : t.cancel}
        </Button>
        {review && (
          <Button size="lg" kind="primary" disabled={busy} onClick={accept}>
            {busy ? <Spinner /> : null}
            {t.install}
          </Button>
        )}
      </div>
    </Sheet>
  );
}

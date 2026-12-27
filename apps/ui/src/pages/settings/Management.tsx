import type { AppClient, Response, Task } from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { go } from "../../app/route.ts";
import { useStore } from "../../app/store.ts";
import { Button, Empty, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import { group, item, row, toggle } from "./Controls.tsx";
import { bytes } from "./catalog.ts";
import { baseName, issue } from "./operations.ts";
import type { Ask } from "./Preferences.tsx";
import { shared, words as w } from "./text.ts";
import { useAction, type usePreferences } from "./useAction.ts";

type Storage = Extract<Response, { type: "storage" }>;
type Info = Awaited<ReturnType<AppClient["shell"]["info"]>>;

function useRead<T>(query: () => Promise<T>, active = true) {
  const [result, setResult] = useState<T | null>();
  const generation = useRef(0);
  const retry = useCallback(async () => {
    const id = ++generation.current;
    setResult(undefined);
    try {
      const data = await query();
      if (id === generation.current) setResult(data);
    } catch {
      if (id === generation.current) setResult(null);
    }
  }, [query]);
  useEffect(() => {
    if (active) void retry();
    return () => {
      generation.current++;
    };
  }, [active, retry]);
  return { result, retry };
}
function retry(label: string, onClick: () => void) {
  return (
    <>
      <span className="rd">{label}</span>
      <Button size="sm" onClick={onClick}>
        {shared.retry}
      </Button>
    </>
  );
}

const repo = "https://github.com/ninjaz0/olivercode";
const dependencies = [
  ["react", "MIT"],
  ["react-dom", "MIT"],
  ["react-markdown", "MIT"],
  ["rehype-sanitize", "MIT"],
  ["remark-gfm", "MIT"],
  ["@tanstack/react-virtual", "MIT"],
  ["@xterm/xterm", "MIT"],
  ["@xterm/addon-fit", "MIT"],
  ["diff", "BSD-3-Clause"],
  ["highlight.js", "BSD-3-Clause"],
  ["zod", "MIT"],
] as const;

export function useManagement(
  { settings: s, save }: ReturnType<typeof usePreferences>,
  ask: Ask,
  tasks: ReadonlyMap<string, Task>,
  readSpace: boolean,
) {
  const { shell, engine } = useClient();
  const toast = useToast();
  const store = useStore();
  const [licenses, setLicenses] = useState(false);
  const shellAction = useAction(shell, w.shellFailed);
  const archive = useAction(engine, w.archiveFailed);
  const cleanup = useAction(engine, w.cleanFailed);
  const info = useRead<Info>(useCallback(() => shell.info({}), [shell]));
  const storage = useRead<Storage>(
    useCallback(async () => {
      const data = await engine.request({ type: "storage" });
      if (data.type !== "storage") throw new Error("storage_unavailable");
      return data;
    }, [engine]),
    readSpace,
  );
  const clean = () =>
    ask({ title: w.cleanTitle, body: w.cleanBody, confirm: w.confirmClean, danger: true }, () =>
      cleanup.run(async () => {
        try {
          await issue(engine, { type: "cleanup" });
          toast(w.cleaned);
        } finally {
          storage.retry();
        }
      }),
    );
  const storageValue = (kind: "databaseBytes" | "snapshotBytes") =>
    storage.result === null ? (
      retry(w.storageError, storage.retry)
    ) : storage.result ? (
      <span className="n">{bytes(storage.result[kind])}</span>
    ) : (
      <Spinner />
    );
  const space = row(
    w.storage,
    <>
      {storageValue("snapshotBytes")}
      <Button size="sm" onClick={clean}>
        {w.clean}
      </Button>
    </>,
    "",
    w.clean,
  );
  const archived = [...tasks.values()]
    .filter((t) => t.box === "archived")
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const archiveRows = archived.map((task) => {
    const { taskId, projectDir } = task;
    const title = task.title || shared.untitled;
    const command = (remove: boolean) =>
      archive.run(async () => {
        const latest = store.get().tasks.get(taskId);
        if (latest?.box !== "archived" || latest.turnId !== task.turnId)
          throw new Error("archive_changed");
        await issue(
          engine,
          remove ? { type: "delete", taskId } : { type: "set_box", box: "active", taskId },
        );
        toast(remove ? w.deleted : w.restored);
      });
    const remove = () => {
      if (s.confirmDelete)
        ask(
          {
            title: w.deleteTitle,
            body: w.deleteBody,
            detail: title,
            confirm: w.delete,
            danger: true,
          },
          () => command(true),
        );
      else void command(true);
    };
    return item(
      taskId,
      <div className="sr">
        <span>
          {title}
          <small>
            {baseName(projectDir)}，
            {new Date(task.updatedAt).toLocaleDateString("zh-CN", {
              month: "long",
              day: "numeric",
            })}
          </small>
        </span>
        <span className="v">
          <Button size="sm" onClick={() => void command(false)}>
            {w.restore}
          </Button>
          <IconButton size="sm" label={w.delete} icon="trash" onClick={remove} />
        </span>
      </div>,
      title,
      projectDir,
      w.restore,
      w.delete,
    );
  });
  const open = (url: string) => void shellAction.run(() => shell.openUrl({ url }));
  const link = (label: string, onClick: () => void, external = true) =>
    item(
      label,
      <button type="button" className="sr" onClick={onClick}>
        <span>{label}</span>
        <span className="v">
          <Icon name={external ? "ext" : "cr"} size="s" />
        </span>
      </button>,
    );
  const exportLogs = () =>
    void shellAction.run(async () => {
      const { path } = await shell.exportLogs({});
      if (path) toast(w.exported);
    });
  return {
    busy: shellAction.busy || archive.busy,
    mod: info.result?.platform === "darwin" ? w.mac : w.windows,
    space,
    arc: [
      group(
        "",
        ...(archiveRows.length ? archiveRows : [item(w.noArchive, <Empty>{w.noArchive}</Empty>)]),
      ),
    ],
    mnt: [
      group(
        "",
        toggle(w.awake, s.keepAwake, (v) => void save({ keepAwake: v })),
        toggle(
          w.resume,
          s.resumeAfterRestart,
          (v) => void save({ resumeAfterRestart: v }),
          w.manualResume,
        ),
      ),
      group(w.space, row(w.database, storageValue("databaseBytes")), row(w.shots, w.unknown)),
      group(
        w.problems,
        row(
          w.logs,
          <Button size="sm" onClick={exportLogs}>
            {w.export}
          </Button>,
          "",
          w.export,
        ),
      ),
    ],
    about: [
      group(
        "",
        row(
          w.app,
          info.result === null ? retry(w.infoFailed, info.retry) : info.result ? null : <Spinner />,
          info.result?.version,
        ),
        row(
          w.welcome,
          <Button size="sm" onClick={() => go({ page: "welcome" })}>
            {w.open}
          </Button>,
          "",
          w.open,
        ),
      ),
      group(
        w.other,
        link(w.source, () => open(repo)),
        link(w.licenses, () => setLicenses(true), false),
        link(w.feedback, () => open(`${repo}/issues/new`)),
      ),
    ],
    dialog: licenses && (
      <Sheet label={w.licenses} width={480} onClose={() => setLicenses(false)}>
        <div className="ph">
          <b>{w.licenses}</b>
          <span className="sp" />
          <IconButton icon="x" label={shared.cancel} onClick={() => setLicenses(false)} />
        </div>
        {dependencies.map(([name, license]) => (
          <button
            type="button"
            className="sr"
            key={name}
            disabled={shellAction.busy}
            onClick={() => open(`https://www.npmjs.com/package/${name}`)}
          >
            <span>{name}</span>
            <span className="v">
              {license}
              <Icon name="ext" size="s" />
            </span>
          </button>
        ))}
      </Sheet>
    ),
  };
}

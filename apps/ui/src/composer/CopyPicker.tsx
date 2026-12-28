import { gitPreferences } from "@olivercode/contracts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useClient } from "../app/client.tsx";
import { useSettings } from "../app/settings.tsx";
import { MenuItems } from "../app/shared.tsx";
import { useApp } from "../app/store.ts";
import { Button, Icon, Spinner } from "../kit/basic.tsx";
import { type Anchor, anchorOf, hasLayer, Popover } from "../kit/overlay.tsx";
import { Branches } from "../pages/git/Branch.tsx";
import { RepoLabel, RepositoryPicker, useRepositories } from "../pages/git/Repositories.tsx";
import { startOnline } from "../pages/git/start.ts";
import { gitText as git, repoText } from "../pages/git/text.ts";
import { pathKey } from "../pages/settings/operations.ts";
import { visible } from "../pages/task/schema.ts";
import { useKeys } from "../shortcuts/useKeys.ts";
import { copyChoice, draftFor } from "./draft.ts";
import { type CopyOptions, copyOptions, copyReason } from "./launch.ts";
import { words } from "./text.ts";

export function CopyPicker({
  dir,
  suggested,
  groupId,
}: {
  groupId?: string;
  dir: string;
  suggested?: "folder" | "copy";
}) {
  const client = useClient();
  const repos = useRepositories(dir);
  const [manage, setManage] = useState(false);
  const { settings } = useSettings();
  const draft = draftFor(client, undefined, false, groupId);
  const state = useSyncExternalStore(draft.subscribe, draft.get);
  const tasks = useApp((s) => s.tasks);
  const { fromTaskId: shared, separate: copy, base } = copyChoice(state, dir, settings.copies);
  const prefs = gitPreferences(settings, dir);
  const online = startOnline(prefs, dir, state);
  const [selectRemote, setRemote] = useState(false);
  const available = new Map(
    [...tasks.values()]
      .filter(
        (t) =>
          !t.sideOf &&
          t.delegate?.copy !== false &&
          t.workspace.kind === "copy" &&
          t.workspace.state === "ready" &&
          !t.folderMissing &&
          pathKey(t.projectDir) === pathKey(dir),
      )
      .map((t) => [pathKey(t.workDir), t]),
  );
  const [options, setOptions] = useState<CopyOptions | null>();

  const [prepared, mark] = useState<string>();
  const early =
    copy &&
    !base &&
    !online &&
    !prefs.prefix &&
    (!prefs.naming || prefs.naming === "random") &&
    !state.editing &&
    settings.copies.prepareWhileTyping &&
    !repos.some((r) => r.path) &&
    options?.available &&
    !!state.text.trim();
  useEffect(() => () => draft.leaveFolder(dir), [dir, draft]);
  useEffect(() => {
    if (!early) {
      mark(undefined);
      return;
    }
    let live = true;
    let cancel: (() => void) | undefined;
    const timer = setTimeout(() => {
      mark(words.early);
      const request = draft.prepareCopy(client.engine, dir);
      cancel = request.cancel;
      void request.ready.then(
        (r) => {
          if (live) mark(r.status === "done" ? words.prepared : words.prepareFailed);
        },
        () => {
          if (live) mark(words.prepareFailed);
        },
      );
    }, 650);
    return () => {
      live = false;
      clearTimeout(timer);
      cancel?.();
    };
  }, [early, client, dir, draft]);
  const [menu, show] = useState<{ branches: boolean; anchor: Anchor }>();
  const place = useRef<HTMLButtonElement>(null);
  const branch = useRef<HTMLButtonElement>(null);
  const keys = useKeys();
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        hasLayer() ||
        e.defaultPrevented ||
        (e.target instanceof Element && e.target.closest(".xterm"))
      )
        return;
      const target = keys.match(e, "branch")
        ? branch.current
        : keys.match(e, "workspace")
          ? place.current
          : null;
      if (target) {
        e.preventDefault();
        target.click();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [keys]);
  useEffect(() => {
    if (options !== undefined) return;
    let active = true;
    void copyOptions(client.engine, dir).then(
      (result) => {
        if (active) setOptions(result);
      },
      () => {
        if (active) setOptions(null);
      },
    );
    return () => {
      active = false;
    };
  }, [client, dir, options]);
  useEffect(() => {
    if (draft.get().startMenu === "place" && place.current) {
      draft.patch({ startMenu: undefined });
      show({ branches: false, anchor: anchorOf(place.current) });
    }
  }, [draft]);
  const choose = (next: "folder" | "copy") => {
    draft.patch({ place: next, placeDir: dir, existingCopy: undefined });
    show(undefined);
  };
  const reason = options && !options.available ? copyReason(options) : undefined;
  const label = shared ? words.existing : copy ? words.copy : words.here;
  return (
    <>
      {state.multi ? (
        <span className="pl">
          <Icon name="fork" size="s" />
          {words.copy}
        </span>
      ) : (
        <button
          ref={place}
          type="button"
          className="pl"
          title={shared ? visible(tasks.get(shared)?.title ?? words.copyMissing) : prepared}
          aria-expanded={!!menu && !menu.branches}
          onClick={(e) => show({ branches: false, anchor: anchorOf(e.currentTarget) })}
        >
          <Icon name={copy ? "fork" : "folder"} size="s" />
          {label}
          <Icon name="cd" size="xs" />
        </button>
      )}
      {repos.some((r) => r.path) && !shared && (
        <RepoLabel count={repos.length} open={() => setManage(true)} />
      )}
      {manage && (
        <RepositoryPicker
          projectDir={dir}
          close={() => setManage(false)}
          onSave={() => choose("copy")}
        />
      )}
      {early && prepared && (
        <span className="k3 t12 el" role="status">
          {prepared}
        </span>
      )}
      {shared ? null : options === undefined ? (
        <Spinner />
      ) : options === null ? (
        <Button
          size="sm"
          onClick={() => {
            setOptions(undefined);
          }}
        >
          {words.copyFailed}
        </Button>
      ) : reason ? (
        <span className="am t12">{reason}</span>
      ) : (
        copy &&
        options.git &&
        !!options.branches.length && (
          <button
            type="button"
            ref={branch}
            className="pl oc-copy-base"
            title={online ? (base ?? git.autoBase) : (base ?? words.currentHint)}
            aria-expanded={menu?.branches ?? false}
            onClick={(e) => show({ branches: true, anchor: anchorOf(e.currentTarget) })}
          >
            <Icon name="branch" size="s" />
            <span className="el">
              {online ? `${git.latest} · ${base ?? git.autoBase}` : words.base(base)}
            </span>
            <Icon name="cd" size="xs" />
          </button>
        )
      )}
      {selectRemote && (
        <Branches
          workDir={dir}
          remoteOnly
          byName={async (name) => {
            const { remotes } = await client.git
              .remotes({ workDir: dir })
              .catch(() => ({ remotes: [] }));
            const named = remotes.some((r) => name.startsWith(`${r.name}/`));
            const fallback = remotes.length === 1 ? remotes[0]?.name : "origin";
            draft.patch({
              base: { dir, branch: named ? name : `${fallback ?? "origin"}/${name}`, remote: true },
              localStart: undefined,
            });
            setRemote(false);
          }}
          close={() => setRemote(false)}
          choose={(b) => {
            draft.patch({ base: { dir, branch: b.name, remote: true }, localStart: undefined });
            setRemote(false);
          }}
        />
      )}
      {menu && (
        <Popover
          anchor={menu.anchor}
          width={338}
          label={menu.branches ? words.branchBaseHint : label}
          onClose={() => show(undefined)}
        >
          <MenuItems label={label}>
            {menu.branches ? (
              <>
                <button
                  type="button"
                  className="mi oc-permission"
                  aria-pressed={!base && !online}
                  onClick={() => {
                    draft.patch({ base: undefined, localStart: dir });
                    show(undefined);
                  }}
                >
                  <span>
                    <b>{words.current}</b>
                    <small className="k3 t12">{words.currentHint}</small>
                  </span>
                  <span className="sp" />
                  {!base && !online && <Icon name="check" />}
                </button>
                <button
                  type="button"
                  className="mi"
                  onClick={() => {
                    show(undefined);
                    setRemote(true);
                  }}
                >
                  <Icon name="branch" />
                  {git.online}
                  <span className="sp" />
                  {online && <Icon name="check" />}
                </button>
                <div className="sep" />
                <div className="lab">{words.branchBaseHint}</div>
                {options?.branches.map((branch) => (
                  <button
                    type="button"
                    className="mi"
                    key={branch}
                    title={branch}
                    aria-pressed={!online && branch === base}
                    onClick={() => {
                      draft.patch({ base: { dir, branch } });
                      show(undefined);
                    }}
                  >
                    <Icon name="branch" size="s" />
                    <bdi className="el">{branch}</bdi>
                    <span className="sp" />
                    {!online && branch === base && <Icon name="check" />}
                  </button>
                ))}
              </>
            ) : (
              <>
                {options?.available && (
                  <button
                    className="mi oc-permission"
                    type="button"
                    aria-pressed={copy}
                    onClick={() => choose("copy")}
                  >
                    <span>
                      <b>
                        {words.copy}
                        {suggested === "copy" && words.suggestedPlace}
                      </b>
                      <small className="k3 t12">{words.copyHint}</small>
                    </span>
                    <span className="sp" />
                    {copy && <Icon name="check" />}
                  </button>
                )}
                <button
                  className="mi oc-permission"
                  type="button"
                  aria-pressed={!copy && !shared}
                  onClick={() => choose("folder")}
                >
                  <span>
                    <b>
                      {words.here}
                      {suggested === "folder" && words.suggestedPlace}
                    </b>
                    <small className="k3 t12">{words.hereHint}</small>
                  </span>
                  <span className="sp" />
                  {!copy && !shared && <Icon name="check" />}
                </button>
                <button
                  type="button"
                  className="mi"
                  onClick={() => {
                    show(undefined);
                    setManage(true);
                  }}
                >
                  <Icon name="branch" />
                  {repoText.title}
                </button>
                {!!available.size && (
                  <>
                    <div className="sep" />
                    <div className="lab">{words.existing}</div>
                    {Array.from(available.values(), (t) => (
                      <button
                        key={t.workDir}
                        type="button"
                        className="mi oc-permission"
                        aria-pressed={t.taskId === shared}
                        title={visible(t.workDir)}
                        onClick={() => {
                          draft.patch({ existingCopy: { dir, taskId: t.taskId }, base: undefined });
                          show(undefined);
                        }}
                      >
                        <span>
                          <bdi className="el">{visible(t.title || t.taskId)}</bdi>
                          <small className="k3 t12">{words.existingHint}</small>
                        </span>
                        {shared === t.taskId && <Icon name="check" />}
                      </button>
                    ))}
                  </>
                )}
              </>
            )}
          </MenuItems>
        </Popover>
      )}
    </>
  );
}

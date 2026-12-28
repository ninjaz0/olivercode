import {
  downloadFolders,
  effectiveSettings,
  type ForgeRepo,
  siteGitUrl,
} from "@olivercode/contracts";
import { useCallback, useState, useSyncExternalStore } from "react";
import { useClient } from "../../app/client.tsx";
import { go, useRoute } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useApp } from "../../app/store.ts";
import { copyChoice, draftFor } from "../../composer/draft.ts";
import { Button, Icon, Segmented, Toggle } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { useConnection } from "./Connection.tsx";
import { useAutoUpdates } from "./Preferences.tsx";
import { LinkDialog } from "./RepoLinks.tsx";
import { SitePicker } from "./SitePicker.tsx";
import { clean, Pending, useAction, useRead, version, Window } from "./shared.tsx";
import { gitText as t } from "./text.ts";

type Mode = "newproj" | "clone";
const listeners = new Set<() => void>();
let active: Mode | undefined;
let prefill: { url: string; branch?: string } | undefined;
export function openDownload(url: string, branch?: string) {
  if (active) return false;
  prefill = { url, branch };
  display("clone");
  return true;
}
function display(next?: Mode) {
  if (!next) prefill = undefined;
  active = next;
  for (const f of listeners) f();
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
function current() {
  return active;
}
export function ProjectActions({ close }: { close?: () => void }) {
  const inProgress = useSyncExternalStore(subscribe, current);
  return (
    <>
      {(["newproj", "clone"] as const).map((mode) => (
        <button
          type="button"
          className={close ? "mi" : "pl f oc-git-action"}
          key={mode}
          disabled={!!inProgress}
          onClick={() => {
            close?.();
            display(active ?? mode);
          }}
        >
          <Icon name={mode === "clone" ? "ext" : "spark"} size="s" />
          {t[mode]}
        </button>
      ))}
    </>
  );
}
export function ProjectDialogs() {
  useAutoUpdates();
  const mode = useSyncExternalStore(subscribe, current);
  const [scene, setScene] = useState(() => {
    const value = new URLSearchParams(location.search).get("scene");
    return value === "clone" || value === "newproj" ? (value as Mode) : undefined;
  });
  const show = mode ?? scene;
  return (
    <>
      <LinkDialog download={openDownload} />
      {show ? (
        <ProjectForm
          mode={show}
          close={() => {
            setScene(undefined);
            display();
          }}
        />
      ) : null}
    </>
  );
}
function ProjectForm({ mode, close }: { mode: Mode; close: () => void }) {
  const { git, shell } = useClient();
  const action = useAction();
  const [selected, setSelected] = useState<ForgeRepo>();
  const clone = mode === "clone" || !!selected;
  const [parent, setParent] = useState("");
  const { settings } = useSettings();
  const [url, setUrl] = useState(prefill?.url ?? "");
  const [sparse, setSparse] = useState("");
  const [depth, setDepth] = useState("");
  const validDepth = (value: string) =>
    !value || (Number.isInteger(Number(value)) && Number(value) > 0 && Number(value) <= 1000000);
  const [moduleDepth, setModuleDepth] = useState("");
  const [modules, setModules] = useState<"none" | "direct" | "recursive">("none");
  const invalidDepth = !validDepth(depth) || (modules !== "none" && !validDepth(moduleDepth));
  const [skipped, setSkipped] = useState<string[]>([]);
  const [organized, setOrganized] = useState(settings.git?.organized ?? false);
  const branch = url === prefill?.url ? prefill.branch : undefined;
  const connection = useConnection(url, action.busy);
  const [name, setName] = useState<string>();
  const [track, setTrack] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [done, setDone] = useState<string>();
  const [picking, setPicking] = useState(false);
  const folder =
    name ??
    (clone && /^(?:https:\/\/[^@?#\s]+\/|ssh:\/\/|[\w.-]+@[\w.-]+:)[^?#]+$/i.test(url)
      ? (url
          .replace(/\/$/, "")
          .split("/")
          .at(-1)
          ?.replace(/\.git$/i, "") ?? "")
      : "");
  const pick = async () => {
    setPicking(true);
    try {
      const { path } = await shell.pickFolder({});
      if (path) setParent(path);
    } catch {
      action.setError(t.chooseFolder);
    } finally {
      setPicking(false);
    }
  };
  function open(dir: string) {
    close();
    go({ page: "new", projectDir: dir });
  }
  const submit = () =>
    void action.run(async (actionId) => {
      if (clone && (/[?#]/.test(url) || (/^https:/i.test(url) && url.includes("@")))) {
        action.setError(t.badURL);
        return;
      }
      const access = clone ? await connection.ask(actionId) : undefined;
      if (access === null) {
        setHidden(false);
        return;
      }
      const input = { parent, name: folder, actionId };
      const result = clone
        ? await git.clone({
            ...input,
            url,
            access,
            organized,
            branch,
            modules,
            sparse: sparse
              .split("\n")
              .map((x) => x.trim())
              .filter(Boolean),
            depth: Number(depth) || undefined,
            moduleDepth: modules === "none" ? undefined : Number(moduleDepth) || undefined,
          })
        : await git.create({ ...input, git: track });
      setSkipped(result.skipped ?? []);
      setDone(result.projectDir);
      if (!clone) open(result.projectDir);
    });
  if (hidden)
    return (
      <button type="button" className="g oc-git-bar" onClick={() => setHidden(false)}>
        <Icon name="ext" size="s" />
        {done ? t.done : action.busy ? action.message : t.show}
      </button>
    );
  return (
    <Window
      width={clone ? 460 : 440}
      title={clone ? t.cloneTitle : t.newproj}
      close={close}
      busy={action.busy}
      error={action.error}
      info={action.message}
      stop={action.stop}
      confirm={done ? t.open : clone ? t.download : t.make}
      disabled={
        !done &&
        (connection.blocked ||
          picking ||
          !parent ||
          !folder.trim() ||
          (clone && (!url.trim() || invalidDepth)))
      }
      onConfirm={done ? () => open(done) : submit}
    >
      {done ? (
        <>
          <p>{t.done}</p>
          {!!skipped.length && (
            <p>
              {t.skippedModules}
              {clean(skipped.join("、"))}
            </p>
          )}
          <div className="path m">{clean(done)}</div>
        </>
      ) : (
        <>
          {!prefill && (
            <SitePicker
              selected={selected}
              busy={action.busy}
              choose={(repo) => {
                setSelected(repo);
                setUrl(repo ? (siteGitUrl(repo) ?? "") : "");
                setName(repo?.name);
              }}
            />
          )}
          {clone && (
            <input
              className="fld"
              placeholder={t.urlHint}
              aria-label={t.url}
              autoComplete="off"
              disabled={action.busy || !!selected}
              value={selected ? decodeURI(url) : url}
              maxLength={2048}
              onChange={(e) => setUrl(e.target.value.trim())}
            />
          )}
          <input
            className="fld"
            placeholder={t.name}
            aria-label={t.name}
            value={folder}
            disabled={action.busy}
            maxLength={150}
            onChange={(e) => setName(e.target.value)}
          />
          <div className="gp">
            <div className="sr">
              <span className="sp">
                {t.folder}
                <small className="m">{clean(parent)}</small>
              </span>
              <Button size="sm" disabled={action.busy || picking} onClick={() => void pick()}>
                {t.chooseFolder}
              </Button>
            </div>
            {clone && (
              <div className="sr">
                <span className="sp">
                  按网站和所有者整理
                  <small className="m">
                    {clean([...(organized ? downloadFolders(url) : []), folder].join("/"))}
                    {branch && ` · ${clean(branch)}`}
                  </small>
                </span>
                <Toggle
                  label="按网站和所有者整理"
                  checked={organized}
                  onChange={(v) => {
                    if (!action.busy) setOrganized(v);
                  }}
                />
              </div>
            )}
            {!clone && (
              <div className="sr">
                {t.track}
                <span className="sp" />
                <Toggle
                  label={t.track}
                  checked={track}
                  onChange={(v) => {
                    if (!action.busy) setTrack(v);
                  }}
                />
              </div>
            )}
          </div>
          {connection.prompt}
          {clone && (
            <details>
              <summary>{t.partialDownload}</summary>
              <fieldset disabled={action.busy} className="oc-download-options">
                <textarea
                  className="fld"
                  rows={2}
                  aria-label={t.paths}
                  placeholder={t.paths}
                  value={sparse}
                  onChange={(e) => setSparse(e.target.value)}
                />
                <label className="sr">
                  <span className="sp">{t.depth}</span>
                  <input
                    type="number"
                    min={1}
                    max={1000000}
                    className="fld"
                    placeholder={t.allDepth}
                    value={depth}
                    onChange={(e) => setDepth(e.target.value)}
                  />
                </label>
                <div className="sr">
                  <span className="sp">{t.modulesLabel}</span>
                  <Segmented<"none" | "direct" | "recursive">
                    label={t.modulesLabel}
                    value={modules}
                    options={[
                      { label: t.noneModules, value: "none" },
                      { label: t.direct, value: "direct" },
                      { label: t.recursive, value: "recursive" },
                    ]}
                    onChange={setModules}
                  />
                </div>
                {modules !== "none" && (
                  <>
                    <label className="sr">
                      <span className="sp">{t.moduleDepth}</span>
                      <input
                        type="number"
                        min={1}
                        max={1000000}
                        className="fld"
                        placeholder={t.allDepth}
                        value={moduleDepth}
                        onChange={(e) => setModuleDepth(e.target.value)}
                      />
                    </label>
                    <small className="m">{t.sameSite}</small>
                  </>
                )}
                {invalidDepth && <small role="alert">{t.invalidDepth}</small>}
              </fieldset>
            </details>
          )}
          {clone && <p className="t12">{t.trusted}</p>}
          {clone && action.busy && (
            <Button
              size="sm"
              onClick={() => {
                display(mode);
                setHidden(true);
              }}
            >
              {t.background}
            </Button>
          )}
        </>
      )}
    </Window>
  );
}
export function PreparationButton({
  workDir,
  direct = false,
}: {
  workDir: string;
  direct?: boolean;
}) {
  const client = useClient(),
    draft = draftFor(client);
  const state = useSyncExternalStore(draft.subscribe, draft.get);
  const { settings } = useSettings();
  const route = useRoute();
  const task = useApp((s) =>
    direct && route.page === "task" ? s.tasks.get(route.taskId) : undefined,
  );
  const defaults = effectiveSettings(settings, task?.projectDir ?? workDir, task?.taskId);
  const { separate, fromTaskId } = copyChoice(state, workDir, settings.copies);
  const copy = !direct && separate;
  const [open, setOpen] = useState(false);
  if (!direct && fromTaskId) return null;
  const chosen = state.setup?.dir === workDir && copy;
  return (
    <>
      <button
        type="button"
        className="pl f oc-git-action"
        aria-pressed={chosen}
        onClick={() => setOpen(true)}
      >
        <Icon name={chosen ? "check" : "term"} size="s" />
        {chosen ? t.queued : t.preparations}
      </button>
      {open && (
        <Preparation
          workDir={workDir}
          preferred={defaults.prepareCommand}
          copy={copy}
          invalid={!!state.multi || !!state.plan}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}
function Preparation({
  preferred,
  workDir,
  copy,
  invalid,
  close,
}: {
  workDir: string;
  preferred: string;
  copy: boolean;
  invalid: boolean;
  close: () => void;
}) {
  const client = useClient(),
    draft = draftFor(client);
  const read = useRead(
    useCallback(() => client.git.preparations({ workDir, copy }), [client, workDir, copy]),
  );
  const action = useAction(),
    toast = useToast();
  const [picked, setIndex] = useState<number>();
  const index =
    picked ?? Math.max(0, read.data?.candidates.findIndex((p) => p.command === preferred) ?? 0);
  const plan = read.data?.candidates[index];
  const chosen = draft.get().setup;
  const submit = () =>
    void action.run(async (actionId) => {
      if (!plan) return;
      if (copy) {
        draft.patch({ setup: { dir: workDir, planId: plan.planId, command: plan.command } });
        toast(t.queued);
      } else {
        const result = await client.git.prepare({ workDir, actionId, ...version(plan) });
        if (result.exitCode !== 0) {
          action.setError(t.failed);
          return;
        }
        toast(t.prepared);
      }
      close();
    });
  return (
    <Window
      title={t.preparations}
      close={close}
      busy={action.busy}
      stop={action.stop}
      info={action.message}
      error={action.error}
      confirm={action.error ? t.reload : !plan ? undefined : copy ? t.prepareCopy : t.prepareHere}
      disabled={copy && invalid}
      onConfirm={
        action.error
          ? () => {
              action.setError(undefined);
              read.retry();
            }
          : submit
      }
    >
      <div className="path m">
        {clean(workDir)}
        {copy && <div>{t.before}</div>}
      </div>
      {copy && chosen?.dir === workDir && (
        <div className="f">
          <span className="sp">
            {t.queued} · {clean(chosen.command)}
          </span>
          <Button
            size="sm"
            onClick={() => {
              draft.patch({ setup: undefined });
              close();
            }}
          >
            {t.remove}
          </Button>
        </div>
      )}
      {!read.data ? (
        <Pending {...read} />
      ) : !plan ? (
        <p>{t.noScript}</p>
      ) : (
        <>
          <div className="gp oc-git-files">
            {read.data.candidates.map((p, i) => (
              <button
                type="button"
                key={p.planId}
                className="sr"
                disabled={action.busy}
                aria-pressed={index === i}
                onClick={() => setIndex(i)}
              >
                <span className="sp">
                  {p.source} · {t.runWith(p.shell)}
                  <small className="m oc-git-command">{clean(p.command)}</small>
                </span>
                {index === i && <Icon name="check" size="s" />}
              </button>
            ))}
          </div>
          <p className="am">{t.prepareHint}</p>
          {copy && <p>{invalid ? t.copyPlan : t.copyHint}</p>}
        </>
      )}
    </Window>
  );
}

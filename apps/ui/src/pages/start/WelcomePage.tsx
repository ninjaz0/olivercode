import { useEffect, useState } from "react";
import { go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { Button, Empty, Icon } from "../../kit/basic.tsx";
import { AddDialog } from "../settings/ai/AddAiDialog.tsx";
import {
  AccountButtons,
  Avatar,
  ErrorLine,
  iconOf,
  Loading,
  summary,
} from "../settings/ai/controls.tsx";
import { copy } from "../settings/ai/text.ts";
import { usable, useSetup } from "../settings/ai/useSetup.ts";
import "./Welcome.css";

export default function WelcomePage() {
  const view = useSetup();
  const { settings, update } = useSettings();
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const ready =
    view.agents?.filter(
      (a) =>
        !view.busy.has(a.agentId) &&
        !view.installs.has(a.agentId) &&
        !view.errors.get(a.agentId) &&
        usable(a, view.engineAgents.get(a.agentId)?.status, view.completed.has(a.agentId)),
    ) ?? [];
  const [selection, setSelection] = useState(settings.newTask.agentId);
  const initial = ready[0]?.agentId;
  useEffect(() => {
    if (!selection && initial) setSelection(initial);
  }, [selection, initial]);
  const chosen = ready.find((a) => a.agentId === selection);
  async function start() {
    if (!chosen || saving) return;
    setSaving(true);
    setError("");
    try {
      const previous = settings.newTask;
      const { modelId: _model, ...common } = previous;
      const newTask =
        previous.agentId === chosen.agentId
          ? previous
          : {
              ...common,
              agentId: chosen.agentId,

              options: {},
            };
      await update({ welcomed: true, newTask });
      go({ page: "new" });
    } catch {
      setError(copy.failedSave);
    } finally {
      setSaving(false);
    }
  }
  return (
    <main className="mid pn ai-setup">
      <div className="ctr">
        <div className="welcome-body">
          <div className="welcome-logo">
            <Avatar icon="logo" large />
          </div>
          <h1 className="hi">{copy.welcome}</h1>
          <div className="gp">
            {view.loading && !view.agents && (
              <div className="sr">
                <Loading>{copy.loading}</Loading>
              </div>
            )}
            <ErrorLine message={view.loadError} retry={() => void view.load(true)} />
            {view.agents?.length === 0 && <Empty>{copy.empty}</Empty>}
            {view.agents
              ?.filter(
                (a) =>
                  !(
                    ["buddy", "trae"].includes(a.agentId) &&
                    a.state === "missing" &&
                    !view.installs.has(a.agentId)
                  ),
              )
              .map((a) => {
                const id = a.agentId;
                const progress = view.installs.get(id);
                return (
                  <div className="sr welcome-row" key={id}>
                    <Avatar icon={iconOf(a.driverId ?? id)} />
                    <span className="sp">
                      <b>{a.name}</b>
                      <small className="n">
                        {progress
                          ? progress.phase === "downloading"
                            ? copy.downloading
                            : copy.installing
                          : summary(a, view.engineAgents.get(id)?.status)}
                      </small>
                      {view.errors.get(id) && (
                        <small className="welcome-error" role="alert">
                          {view.errors.get(id)}
                        </small>
                      )}
                    </span>
                    <span className="v">
                      {ready.includes(a) && chosen !== a ? (
                        <Button
                          size="sm"
                          aria-label={copy.use(a.name)}
                          onClick={() => setSelection(id)}
                        >
                          {copy.select}
                        </Button>
                      ) : (
                        <AccountButtons view={view} agent={a} />
                      )}
                    </span>
                  </div>
                );
              })}
            <button className="sr" type="button" onClick={() => setAdding(true)}>
              <Avatar icon="plus" />
              {copy.other}
              <span className="v k3">
                <Icon name="cr" size="s" />
              </span>
            </button>
          </div>
          <ErrorLine message={error} />
          <div className="welcome-start">
            <Button
              kind="primary"
              size="lg"
              disabled={!chosen || saving}
              onClick={() => void start()}
            >
              {saving ? copy.saving : copy.start}
            </Button>
          </div>
        </div>
      </div>
      {adding && <AddDialog view={view} onClose={() => setAdding(false)} />}
    </main>
  );
}

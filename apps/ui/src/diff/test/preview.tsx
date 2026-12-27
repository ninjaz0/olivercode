import { AppSettings } from "@olivercode/contracts";
import { type CSSProperties, StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../styles/prototype.css";
import "../../styles/app.css";
import { ClientProvider } from "../../app/client.tsx";
import { SettingsProvider } from "../../app/settings.tsx";
import { AppStore, StoreContext, useTaskDetail } from "../../app/store.ts";
import { Button, Icon } from "../../kit/basic.tsx";
import { ToastHost } from "../../kit/overlay.tsx";
import { createMockClient } from "../../mock/client.ts";
import {
  ChangesPanel,
  type LineNote,
  RecoveryBanner,
  RedoButton,
  UndoDialog,
} from "../../panels/ChangesPanel.tsx";
import { DiffView } from "../DiffView.tsx";
import { visiblePath, visibleText } from "../display.ts";
import { FixtureEngine } from "./fixture.ts";

const params = new URLSearchParams(location.search);
const scene = params.get("scene") ?? "diff";
const engine = new FixtureEngine(scene);
const { task } = engine;
const client = { ...createMockClient(), engine };
const store = new AppStore(client);
const settings = AppSettings.parse({
  diff: { layout: scene === "split" ? "split" : "unified", collapsed: params.has("collapsed") },
  theme: params.get("theme") ?? "light",
});
const width = innerWidth - (innerWidth < 1260 ? 0 : 272);
const style = {
  "--rw":
    Math.max(480, Math.min(width - 420, Math.round(width * (scene === "split" ? 0.6 : 0.52)))) +
    "px",
  fontSize: 13 * Number(params.get("scale") ?? 1),
} as CSSProperties;

function Stream() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let i = 0;
    const interval = setInterval(() => {
      setCount(++i);
      if (i === 200) clearInterval(interval);
    }, 5);
    return () => clearInterval(interval);
  }, []);
  return (
    <DiffView
      path="价目.js"
      layout="unified"
      after={Array.from({ length: count }, (_, i) => `const item${i + 1} = ${i + 1};`).join("\n")}
      tail={6}
    />
  );
}
function Preview() {
  const [open, setOpen] = useState(scene === "undo");
  const [visible, setVisible] = useState(!["undo", "undone", "recover"].includes(scene));
  const [notes, setNotes] = useState<LineNote[]>([]);
  const turn = useTaskDetail(task.taskId)?.turns[0];
  const [error, setError] = useState(params.has("fail"));
  return (
    <div
      style={style}
      className={innerWidth < 1260 ? "win noside" : "win"}
      data-theme={settings.theme}
      data-os={params.get("os") ?? "win"}
    >
      <header className="hd">
        <b className="brand">OliverCode</b>
      </header>
      <main className="mid pn">
        <div className="ph">
          <b>{task.title}</b>
        </div>
        <div style={{ padding: 14 }}>
          {!visible && <RecoveryBanner projectDir={task.projectDir} />}
          <div className="end">
            {turn?.canRedo ? (
              <>
                <Icon name="undo" size="s" />
                <b>{turn.undone ? "已撤回" : `撤回了 ${turn.undonePaths.length} 个文件`}</b>
                <span className="sp" />
                <RedoButton task={task} />
              </>
            ) : (
              <>
                <b>做完了</b>
                <span className="sp" />
                <Button size="sm" onClick={() => setOpen(true)}>
                  撤回
                </Button>
              </>
            )}
            <Button size="sm" onClick={() => setVisible(!visible)}>
              {visible ? "收起" : "看改动"}
            </Button>
          </div>
          {open && <UndoDialog task={task} onClose={() => setOpen(false)} />}
          {notes.map((n) => (
            <p key={JSON.stringify(n)}>
              {visiblePath(n.path)} · {n.number} · {visibleText(n.text)}
            </p>
          ))}
          {scene === "stream" && <Stream />}
          {scene === "tail" && (
            <DiffView path="价目.js" layout="unified" after={engine.files[1]?.after} tail={6} />
          )}
        </div>
      </main>
      {visible && (
        <aside className="right">
          <div className="pn" style={{ flex: 1 }}>
            <div className="ph">
              <b>改动</b>
              <span className="k3">{engine.files.length}</span>
            </div>
            <ChangesPanel
              task={task}
              path={params.get("path") ?? undefined}
              onNotes={(batch) => {
                if (error) {
                  setError(false);
                  return false;
                }
                setNotes(batch);
                return true;
              }}
            />
          </div>
        </aside>
      )}
    </div>
  );
}
function start() {
  const root = document.getElementById("root");
  if (!root) return;
  createRoot(root).render(
    <StrictMode>
      <ClientProvider client={client}>
        <StoreContext.Provider value={store}>
          <SettingsProvider initial={settings} client={client}>
            <ToastHost>
              <Preview />
            </ToastHost>
          </SettingsProvider>
        </StoreContext.Provider>
      </ClientProvider>
    </StrictMode>,
  );
}
start();

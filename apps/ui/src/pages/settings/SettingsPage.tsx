import { Fragment, useCallback, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { go, useRoute } from "../../app/route.ts";
import { useApp } from "../../app/store.ts";
import { errorCode } from "../../composer/text.ts";
import { Button, Empty, Icon, IconButton, Spinner } from "../../kit/basic.tsx";
import { cx } from "../../kit/cx.ts";
import { deviceGroups } from "../../panels/Devices/Settings.tsx";
import { issueGroups } from "../issues/Connections.tsx";
import { Settings as GitHubSettings } from "../pr/Settings.tsx";
import { Sites } from "../pr/Sites.tsx";
import { useAiResults } from "./AiSearch.tsx";
import { AiSettings, ImportDialog } from "./ai";
import { Confirm, type Confirmation } from "./Confirm.tsx";
import { group, toggle } from "./Controls.tsx";
import { useCopyGroups } from "./Copies.tsx";
import { type Catalog, navigation, type SettingRow, search, sectionOf } from "./catalog.ts";
import { useHealthGroups } from "./health/index.tsx";
import { useManagement } from "./Management.tsx";
import { type Ask, usePreferenceGroups } from "./Preferences.tsx";
import { useProjectGroups } from "./Projects.tsx";
import { projectGroups } from "./project";
import { RemoteSettings } from "./remote";
import { keywords } from "./remote/text.ts";
import { copySettings, sections, shared, words as w } from "./text.ts";
import { ConnectSettings } from "./tools";
import { useAction, usePreferences, useRead } from "./useAction.ts";
import { useVaultGroups } from "./vaults";
import { useVoiceGroups } from "./voice";
import { browserGroups } from "./web";
import "./settings.css";

function Rows({ rows }: { rows: SettingRow[] }) {
  return (
    <div className="gp">
      {rows.map((r) => (
        <Fragment key={r.id}>{r.content}</Fragment>
      ))}
    </div>
  );
}

function useAIMode(active: boolean) {
  const { shell } = useClient();
  const { result } = useRead(
    useCallback(() => shell.info({}), [shell]),
    active,
  );
  const { busy, run } = useAction(shell, "没能切换 AI，请稍后再试。");
  const enabled = result?.realAI;
  if (enabled === undefined) return;
  return toggle(
    "使用我电脑上的 AI",
    enabled,
    (next) => {
      void run(async () => {
        try {
          await shell.setRealAI({ enabled: next });
        } catch (error) {
          if (errorCode(error) !== "cancelled") throw error;
        }
      });
    },
    busy
      ? "正在切换…"
      : enabled
        ? "正在使用你自己的账号和额度。关掉后会回到模拟任务。"
        : "当前是模拟模式。打开后使用你自己的账号和额度，任务分开保存。",
  );
}

export default function SettingsPage() {
  const route = useRoute();
  const section = route.page === "settings" ? route.section : undefined;
  const key = sectionOf(section);
  const [searchBox, setSearchBox] = useState(() => ({
    route,
    value: section === "sfind" ? w.sampleQuery : "",
  }));
  const input = searchBox.route === route ? searchBox.value : "";
  const setInput = (value: string) => setSearchBox({ route, value });
  const [importing, setImporting] = useState(false);
  const query = input.trim();
  const [confirm, setConfirm] = useState<{ info: Confirmation; apply: () => Promise<boolean> }>();
  const ask: Ask = (info, apply) => setConfirm({ info, apply });
  const ready = useApp((s) => s.ready);
  const tasks = useApp((s) => s.tasks);
  const agents = useApp((s) => s.agents);
  const preferences = usePreferences();
  const { saving } = preferences;
  const management = useManagement(
    preferences,
    ask,
    tasks,
    !!query || key === "back" || key === "mnt",
  );
  const projects = useProjectGroups(ask, tasks, query, () => setImporting(true));
  const groups = usePreferenceGroups({
    ...preferences,
    ask,
    agents: [...agents.values()].map((a) => a.status),
    mac: management.mac,
    loginAvailable: management.loginAvailable,
    space: management.space,
    showSteps: key === "back" || !!query,
    trusted: projects.trusted,
  });
  const copies = useCopyGroups(preferences, ask, tasks, key === "wt" || !!query);
  const health = useHealthGroups(
    preferences,
    ask,
    management.platform,
    key === "health" || !!query,
  );
  const busy = health.busy || saving || management.busy || copies.busy;
  const mode = useAIMode(key === "ai" || !!query);
  const open = (section: string) => {
    setInput("");
    go({ page: "settings", section });
  };
  const catalog: Catalog = {
    ...groups,
    wt: copies.groups,
    remote: [
      {
        label: "",
        rows: [
          {
            id: "remote",
            text: keywords,
            target: "remote",
            content: (
              <button type="button" className="sr" onClick={() => open("remote")}>
                {sections.remote}
              </button>
            ),
          },
        ],
      },
    ],
    issues: issueGroups(),
    vaults: useVaultGroups(key === "vaults" || !!query),
    mcp: [
      {
        label: "",
        rows: [
          {
            id: "connect",
            text: "MCP 外接工具 技能 登录 提醒 插件 环境变量 让别的 AI 用 外部 AI 连接 配置 期限 只读 撤销 调用记录 小应用",
            target: "mcp",
            content: (
              <button type="button" className="sr" onClick={() => open("mcp")}>
                {sections.mcp}
              </button>
            ),
          },
        ],
      },
    ],
    voice: useVoiceGroups(preferences, key === "voice" || !!query),
    web: browserGroups(preferences, ask),
    dev: deviceGroups(preferences),
    project: projectGroups(preferences, ask),
    proj: projects.proj,
    git: [
      {
        label: "",
        rows: [
          { id: "github", text: "GitHub", content: <GitHubSettings /> },
          {
            id: "code-sites",
            text: "代码网站 GitLab TanStack Source src Cursor Origin origin GitCafe cafe Azure DevOps az Bitbucket Data Center Bitbucket Cloud Forgejo Gitea glab 访问令牌 合并请求 发布目标 远程工单 评论",
            content: <Sites />,
          },
        ],
      },
    ],
    health: health.groups,
    arc: management.arc,
    mnt: management.mnt,
    about: management.about,
    ai: [...(mode ? [group("", mode)] : []), ...useAiResults(!!query, open)],
  };
  const matches = query ? search(catalog, query) : [];
  const agentId =
    section === "saic"
      ? "codex"
      : section?.startsWith("ai/agent/")
        ? section.slice("ai/agent/".length)
        : undefined;
  const back = () => go({ page: "new" });

  return (
    <>
      <aside className="side pn settings-side">
        <div className="st1">
          <Button onClick={back}>
            <Icon name="cl" size="s" />
            {w.back}
          </Button>
        </div>
        <div className="settings-search">
          <div className="srch">
            <Icon name="search" size="s" />
            <input
              aria-label={w.search}
              placeholder={w.search}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Escape" && input) {
                  e.preventDefault();
                  e.stopPropagation();
                  setInput("");
                }
                const match = matches.length === 1 && matches[0];
                if (e.key === "Enter" && match)
                  open((match.rows.length === 1 && match.rows[0]?.target) || match.key);
              }}
            />
            {input && (
              <IconButton label={shared.cancel} size="sm" icon="x" onClick={() => setInput("")} />
            )}
          </div>
        </div>
        <nav className="lst">
          {navigation.map(({ group, items }) => (
            <Fragment key={group}>
              <div className="gh">{group}</div>
              {items.map(([id, icon]) => {
                const selected = key === id && !query;
                return (
                  <button
                    type="button"
                    className={cx("nav", selected && "on")}
                    aria-current={selected ? "page" : undefined}
                    key={id}
                    onClick={() => open(id)}
                  >
                    <Icon name={icon} />
                    {sections[id]}
                  </button>
                );
              })}
            </Fragment>
          ))}
        </nav>
      </aside>
      <main className="mid pn settings-main">
        <div className="scr" key={query ? "search" : key}>
          <div className="set">
            {busy && (
              <div className="settings-busy k2" role="status">
                <Spinner />
                {saving ? shared.saving : shared.working}
              </div>
            )}
            {!ready ? (
              <Empty>{shared.loading}</Empty>
            ) : key === "ai" && !query ? (
              <>
                <AiSettings
                  key={section}
                  initialAgentId={agentId}
                  initialAdd={section === "addai"}
                />
                {mode && !agentId && (
                  <div className="settings-content" style={{ marginTop: 16 }}>
                    <Rows rows={[mode]} />
                  </div>
                )}
              </>
            ) : (
              <fieldset
                className="settings-content"
                aria-busy={busy}
                aria-disabled={busy}
                onClickCapture={(e) => {
                  // Native disabled drops keyboard focus during even a short disk write.
                  if (busy) {
                    e.preventDefault();
                    e.stopPropagation();
                  }
                }}
              >
                <h2>{query ? w.searchTitle(query) : sections[key]}</h2>
                {!query && key === "wt" && (
                  <p className="k2" style={{ margin: "-8px 0 14px" }}>
                    {copySettings.intro}
                  </p>
                )}
                {query ? (
                  matches.length ? (
                    matches.map((match) => (
                      <Fragment key={match.key}>
                        <h5>
                          <button type="button" className="bl" onClick={() => open(match.key)}>
                            {sections[match.key]}
                          </button>
                        </h5>
                        <Rows rows={match.rows} />
                      </Fragment>
                    ))
                  ) : (
                    <Empty>{w.notFound}</Empty>
                  )
                ) : key === "remote" ? (
                  <RemoteSettings />
                ) : key === "mcp" ? (
                  <ConnectSettings />
                ) : (
                  catalog[key].map(({ label, rows }) => (
                    <Fragment key={label || rows[0]?.id}>
                      {label && <h5>{label}</h5>}
                      <Rows rows={rows} />
                    </Fragment>
                  ))
                )}
              </fieldset>
            )}
          </div>
        </div>
      </main>
      {(importing || section === "ai/import") && (
        <ImportDialog
          onClose={() => {
            setImporting(false);
            if (section === "ai/import") open("proj");
          }}
        />
      )}
      {projects.dialog}
      {management.dialog}
      {health.dialog}
      {confirm && (
        <Confirm
          info={confirm.info}
          busy={busy}
          onClose={() => setConfirm(undefined)}
          onConfirm={() =>
            void confirm.apply().then((ok) => {
              if (ok) setConfirm(undefined);
            })
          }
        />
      )}
    </>
  );
}

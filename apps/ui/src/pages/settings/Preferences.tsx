import type { AgentStatus, AppSettings, PermissionMode } from "@olivercode/contracts";
import { type NoticeKind, type NoticeMode, noticeMode } from "@olivercode/contracts";
import { agentName } from "../../app/agents.ts";
import { taskBeforeSettings } from "../../app/route.ts";
import { shortcutKeys, shortcuts } from "../../app/shortcuts.ts";
import { useApp } from "../../app/store.ts";
import { Icon, Key } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import type { Confirmation } from "./Confirm.tsx";
import { choice, group, item, row, Select, toggle } from "./Controls.tsx";
import { type Catalog, type Group, type SettingRow, shorter } from "./catalog.ts";
import { useStepRetention } from "./StepRetention.tsx";
import { permissionLabels, shared, words as w } from "./text.ts";
import type { usePreferences } from "./useAction.ts";

export type Ask = (info: Confirmation, apply: () => Promise<boolean>) => void;
type Preferences = ReturnType<typeof usePreferences>;
type Days = AppSettings["keepBackupsDays"];
interface Props extends Preferences {
  mac: boolean;
  showSteps: boolean;
  agents: AgentStatus[];
  space: SettingRow;
  trusted: Group;
  ask: Ask;
}

function modelRow({ agents, settings: { newTask }, save }: Props) {
  const options = [{ label: w.lastUsed, value: {} as Pick<typeof newTask, "agentId" | "modelId"> }];
  for (const a of agents) {
    if (a.installed === false) continue;
    const name = agentName(a.agentId);
    options.push({ label: name, value: { agentId: a.agentId } });
    for (const m of a.models)
      options.push({ label: `${name} · ${m.name}`, value: { agentId: a.agentId, modelId: m.id } });
  }
  const selected = options.find(
    (o) => o.value.agentId === newTask.agentId && o.value.modelId === newTask.modelId,
  );
  const current = selected?.label ?? newTask.modelId ?? agentName(newTask.agentId ?? "");
  return row(
    w.defaultAgent,
    <Select
      label={w.defaultAgent}
      value={current}
      options={options}
      onChange={(value) => {
        if (value.agentId === newTask.agentId && value.modelId === newTask.modelId) return;
        const { agentId, modelId: _old, ...rest } = newTask;
        void save({
          newTask: { ...rest, ...value, options: agentId === value.agentId ? newTask.options : {} },
        });
      }}
    />,
    "",
    current,
    ...options.map((o) => o.label),
  );
}

export function usePreferenceGroups(
  props: Props,
): Omit<Catalog, "proj" | "ai" | "wt" | "voice" | "arc" | "mnt" | "about"> {
  const { settings: s, save, agents, mac, ask, space, trusted } = props;
  const toast = useToast();
  const steps = useStepRetention(props, props.showSteps);
  const previous = taskBeforeSettings();
  const previousAgent = useApp((s) => (previous ? s.tasks.get(previous)?.agentId : undefined));
  const compact = agents.find((a) => a.agentId === previousAgent)?.capabilities.compact;
  const { notify: n, diff: d, newTask } = s;
  const notify = (key: "system" | "inApp", label: string) =>
    toggle(label, n[key], (value) => void save({ notify: { ...n, [key]: value } }));
  const eventMode = (key: NoticeKind, label: string) =>
    choice<NoticeMode>(
      label,
      noticeMode(n, key),
      [
        ["off", w.noNotice],
        ["show", w.showOnly],
        ["sound", w.soundOnly],
        ["both", w.both],
      ],
      (v) => void save({ notify: { ...n, modes: { ...n.modes, [key]: v } } }),
    );
  const setPermission = (permission: PermissionMode) => {
    if (permission === newTask.permission) return;
    if (
      permission === "auto" &&
      !agents.some(
        (a) =>
          (!newTask.agentId || a.agentId === newTask.agentId) &&
          a.installed !== false &&
          a.capabilities.autoReview,
      )
    )
      return toast(shared.unavailable);
    const apply = () => save({ newTask: { ...newTask, permission } });
    if (permission === "all")
      ask(
        {
          title: shared.allowAll,
          body: shared.allowAllBody,
          confirm: permissionLabels.all[0],
          danger: true,
        },
        apply,
      );
    else void apply();
  };
  const modes = (Object.keys(permissionLabels) as PermissionMode[]).map((mode) => {
    const [label, hint] = permissionLabels[mode];
    const current = newTask.permission === mode;
    return item(
      label,
      <button
        type="button"
        className="sr"
        aria-pressed={current}
        onClick={() => setPermission(mode)}
      >
        <span>
          {label}
          <small>{hint}</small>
        </span>
        <span className="v">{current && <Icon name="check" />}</span>
      </button>,
      hint,
    );
  });
  const retain = (days: Days) => {
    const apply = () => save({ keepBackupsDays: days });
    if (shorter(s.keepBackupsDays, days))
      ask(
        {
          title: w.shorter(days),
          body: w.shorterBody(days),
          confirm: w.confirmShorter,
          danger: true,
        },
        apply,
      );
    else void apply();
  };
  const keys = Object.entries(Object.groupBy(shortcuts, (item) => item.group)).map(
    ([label, entries]) =>
      group(
        label,
        ...(entries ?? []).map((entry) => {
          const keys = shortcutKeys(entry.id, mac);
          return row(
            entry.label,
            keys.map((k) => <Key key={k}>{k}</Key>),
            "",
            keys.join(" + "),
            entry.keys.join(" + "),
          );
        }),
      ),
  );
  const themes = ["light", "dark", "system"] as const;
  const fonts = ["Cascadia Mono", "Consolas", "JetBrains Mono"];
  if (s.codeFont && !fonts.includes(s.codeFont)) fonts.push(s.codeFont);
  return {
    general: [
      group(
        "",
        row(w.language, w.chinese, "", w.chinese),
        toggle(w.launch, s.launchAtLogin, (v) => void save({ launchAtLogin: v })),
        toggle(w.tray, s.keepInTray, (v) => void save({ keepInTray: v })),
        toggle(w.last, s.openAtLastPrompt, (v) => void save({ openAtLastPrompt: v })),
      ),
      group(
        w.sidebar,
        choice(
          w.folders,
          s.folderOrder,
          [
            ["recent", w.recent],
            ["manual", w.manual],
          ],
          (v) => void save({ folderOrder: v }),
        ),
      ),
      group(
        w.ask,
        toggle(w.beforeDelete, s.confirmDelete, (v) => void save({ confirmDelete: v })),
        toggle(
          w.beforeClose,
          s.confirmCloseTerminal,
          (v) => void save({ confirmCloseTerminal: v }),
        ),
        choice(
          w.quit,
          s.quitShortcut,
          [
            ["hold", w.hold],
            ["twice", w.twice],
            ["once", w.once],
          ],
          (v) => void save({ quitShortcut: v }),
        ),
      ),
    ],
    look: [
      group(
        "",
        item(
          w.theme,
          <div className="md">
            {themes.map((theme) => (
              <button
                type="button"
                key={theme}
                aria-pressed={s.theme === theme}
                onClick={() => {
                  if (theme !== s.theme) void save({ theme });
                }}
              >
                <div className="pv" data-sample={theme}>
                  <i />
                  <i />
                  <i />
                </div>
                {w[theme]}
              </button>
            ))}
          </div>,
          w.light,
          w.dark,
          w.system,
        ),
      ),
      group(
        w.text,
        choice(
          w.size,
          s.textSize,
          [
            ["small", w.small],
            ["normal", w.normal],
            ["large", w.large],
          ],
          (v) => void save({ textSize: v }),
        ),
        choice(
          w.font,
          s.codeFont || fonts[0] || "",
          fonts.map((name) => [name, name]),
          (v) => void save({ codeFont: v }),
        ),
        toggle(w.wrap, s.wrapCode, (v) => void save({ wrapCode: v })),
      ),
      group(
        w.layout,
        choice(
          w.animation,
          s.motion,
          [
            ["off", w.off],
            ["fast", w.fast],
            ["normal", w.normal],
          ],
          (v) => void save({ motion: v }),
        ),
        choice(
          w.time,
          s.clock,
          [
            ["local", w.localTime],
            ["24", w.hour24],
            ["12", w.hour12],
          ],
          (v) => void save({ clock: v }),
        ),
        choice(
          w.quota,
          s.quotaDisplay,
          [
            ["left", w.left],
            ["used", w.used],
          ],
          (v) => void save({ quotaDisplay: v }),
        ),
      ),
    ],
    noti: [
      group(
        "",
        eventMode("waiting", w.waiting),
        eventMode("finished", w.finished),
        eventMode("failed", w.failed),
        eventMode("quota", w.quotaBack),
      ),
      group(w.how, notify("system", w.systemNotify), notify("inApp", w.inApp)),
    ],
    keys,
    chat: [
      group(
        "",
        choice(
          w.followUp,
          s.followUp,
          [
            ["next_step", w.next],
            ["next_turn", w.nextTurn],
            ["now", w.now],
          ],
          (v) => void save({ followUp: v }),
        ),
        choice(
          w.sendKey,
          s.sendKey,
          [
            ["enter", w.enter],
            ["mod_enter", w.modEnter(mac ? w.mac : w.windows)],
          ],
          (v) => void save({ sendKey: v }),
        ),
        toggle(
          w.compactRestart,
          s.compactQueueOnRestart,
          (v) => void save({ compactQueueOnRestart: v }),
          previousAgent && !compact ? w.noCompact : w.compactHint,
        ),
        toggle(w.shrink, s.shrinkImages, (v) => void save({ shrinkImages: v })),
      ),
      group(
        w.process,
        choice(
          w.tools,
          s.toolCalls,
          [
            ["all", w.all],
            ["failed", w.errors],
            ["folded", w.folded],
            ["result", w.result],
          ],
          (v) => void save({ toolCalls: v }),
        ),
        choice(
          w.files,
          s.openFilesIn,
          [
            ["dialog", w.dialog],
            ["panel", w.panel],
          ],
          (v) => void save({ openFilesIn: v }),
        ),
      ),
    ],
    threads: [
      group("", modelRow(props)),
      group(
        w.later,
        toggle(
          w.autoResume,
          s.autoResumeQuota,
          (v) => void save({ autoResumeQuota: v }),
          w.manualResume,
        ),
      ),
    ],
    perm: [group(w.newTask, ...modes), trusted],
    back: [
      group(
        "",
        choice<Days>(
          w.duration,
          s.keepBackupsDays,
          [
            [7, w.days(7)],
            [30, w.days(30)],
            [0, w.forever],
          ],
          retain,
        ),
        ...steps,
        space,
      ),
      group(
        w.excluded,
        row("node_modules", null),
        choice<AppSettings["maxFileMegabytes"]>(
          w.largeFiles,
          s.maxFileMegabytes,
          [
            ...(s.maxFileMegabytes === 16 ? [[16, w.limit(16)] as [16, string]] : []),
            [100, w.limit(100)],
            [500, w.limit(500)],
          ],
          (v) => void save({ maxFileMegabytes: v }),
        ),
      ),
    ],
    diff: [
      group(
        "",
        choice(
          w.view,
          d.layout,
          [
            ["unified", w.unified],
            ["split", w.split],
          ],
          (v) => void save({ diff: { ...d, layout: v } }),
        ),
        choice(
          w.colors,
          d.colors,
          [
            ["standard", w.standard],
            ["colorblind", w.colorblind],
          ],
          (v) => void save({ diff: { ...d, colors: v } }),
        ),
        toggle(
          w.ignore,
          d.ignoreWhitespace,
          (v) => void save({ diff: { ...d, ignoreWhitespace: v } }),
        ),
        choice(
          w.collapse,
          d.collapsed ? 1 : 0,
          [
            [0, w.expanded],
            [1, w.collapsed],
          ],
          (v) => void save({ diff: { ...d, collapsed: v === 1 } }),
        ),
      ),
    ],
  };
}

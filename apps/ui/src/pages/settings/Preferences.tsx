import type { AgentStatus, AppSettings, PermissionMode } from "@olivercode/contracts";
import {
  limitPermission,
  type NoticeKind,
  type NoticeMode,
  noticeMode,
} from "@olivercode/contracts";
import { useCallback } from "react";
import { agentName } from "../../app/agents.ts";
import { useClient } from "../../app/client.tsx";
import { taskBeforeSettings } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useApp } from "../../app/store.ts";
import { flow } from "../../app/workflows.ts";
import { captureGroup } from "../../capture/preferences.tsx";
import { Button, Icon } from "../../kit/basic.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { writingGroup } from "../../writing/Preferences.tsx";
import { useFlowPreferences } from "../auto/flows/Preferences.tsx";
import { HelperGrants } from "../task/Helpers/Grants.tsx";
import { h } from "../task/Helpers/text.ts";
import type { Confirmation } from "./Confirm.tsx";
import { choice, group, item, row, Select, toggle } from "./Controls.tsx";
import { type Catalog, type Group, type SettingRow, shorter } from "./catalog.ts";
import { useKeyGroups } from "./keys";
import { lookGroups } from "./look";
import { soundGroup } from "./look/Sounds.tsx";
import { policies, words as project } from "./project/text.ts";
import { useStepRetention } from "./StepRetention.tsx";
import { TextLimits } from "./TextLimits.tsx";
import { permissionLabels, shared, words as w } from "./text.ts";
import { useAction, type usePreferences, useRead } from "./useAction.ts";
import { taskPreferences } from "./Workflows.tsx";

export type Ask = (info: Confirmation, apply: () => Promise<boolean>) => void;
type Preferences = ReturnType<typeof usePreferences>;
type Days = AppSettings["keepBackupsDays"];
interface Props extends Preferences {
  mac: boolean;
  loginAvailable: boolean;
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
): Omit<
  Catalog,
  | "git"
  | "web"
  | "dev"
  | "issues"
  | "vaults"
  | "remote"
  | "project"
  | "proj"
  | "ai"
  | "wt"
  | "mcp"
  | "voice"
  | "arc"
  | "health"
  | "mnt"
  | "about"
> {
  const { settings: s, save, agents, ask, space, trusted } = props;
  const flowPreferences = useFlowPreferences();
  const toast = useToast();
  const { permissionCeiling, policy } = useSettings();
  const { shell } = useClient();
  const { result: info, retry: refresh } = useRead(useCallback(() => shell.info({}), [shell]));
  const protocol = useAction(shell, w.linkFailed);
  const links = info?.promptLinks;
  const { result: cli, retry: refreshCli } = useRead(
    useCallback(() => shell.terminalCommand({}), [shell]),
  );
  const terminal = useAction(shell, "没能更改终端命令，请检查文件夹和终端配置能否写入。");
  const installed = cli?.state === "installed";
  const changeCommand = () => {
    if (!cli) return;
    const apply = () =>
      terminal.run(async () => {
        try {
          await shell.setTerminalCommand({ enabled: !installed });
          await refreshCli();
          toast(
            installed ? "已移除 olivercode" : "已安装，打开新终端后输入 olivercode help 查看命令",
          );
        } catch (error) {
          if (error instanceof Error && error.message === "command_conflict") {
            toast("已有同名命令，请先移走或改名。现有命令已保留。");
            await refreshCli();
            return;
          }
          throw error;
        }
      });
    if (!cli.profile) return void apply();
    const where = cli.profile === "PATH" ? "当前用户的 PATH" : `终端配置文件 ${cli.profile}`;
    ask(
      {
        title: installed ? "移除 olivercode 命令？" : "安装 olivercode 命令？",
        body: installed
          ? `会移除命令，并从${where}撤回安装时添加的路径。其他设置会保留。`
          : `会在${where}中添加命令所在的文件夹。新开终端后生效，随时可以在这里移除。`,
        detail: cli.path,
        confirm: installed ? "移除" : "安装",
      },
      apply,
    );
  };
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
  const modes = (Object.keys(permissionLabels) as PermissionMode[])
    .filter((v) => limitPermission(v, permissionCeiling) === v)
    .map((mode) => {
      const [label, hint] = permissionLabels[mode];
      const current = limitPermission(newTask.permission, permissionCeiling) === mode;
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
  const { groups: keys, send, capture } = useKeyGroups(props, ask);
  return {
    general: [
      group(
        "",
        row(w.language, w.chinese, "", w.chinese),
        ...(props.loginAvailable
          ? [toggle(w.launch, s.launchAtLogin, (v) => void save({ launchAtLogin: v }))]
          : []),
        toggle(w.tray, s.keepInTray, (v) => void save({ keepInTray: v })),
        toggle(project.tabs, s.showTabs, (v) => void save({ showTabs: v }), project.tabsHint),
        ...(links === undefined
          ? []
          : [
              toggle(
                w.promptLinks,
                links,
                (enabled) =>
                  void protocol.run(async () => {
                    await shell.setPromptLinks({ enabled });
                    await refresh();
                  }),
                w.protocolHint,
              ),
            ]),
        ...(cli
          ? [
              row(
                "终端命令 olivercode",
                cli.state === "conflict" ? (
                  <span>已有同名命令</span>
                ) : (
                  <Button size="sm" disabled={terminal.busy} onClick={changeCommand}>
                    {installed ? "移除" : "安装"}
                  </Button>
                ),
                cli.state === "conflict"
                  ? "现有文件已保留，移走或改名后再试。"
                  : "输入 olivercode 文件夹打开项目，输入 olivercode help 查看命令。",
                "命令行 CLI PATH 安装 移除 run doctor",
              ),
            ]
          : []),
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
        toggle(w.beforeArchive, s.confirmArchive, (v) => void save({ confirmArchive: v })),
        toggle(w.beforeUnpin, s.confirmUnpin, (v) => void save({ confirmUnpin: v })),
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
    look: lookGroups(props, policy),
    noti: [
      group(
        "",
        choice(
          project.notice,
          s.noticePolicy,
          policies,
          (noticePolicy) => void save({ noticePolicy }),
        ),
        eventMode("waiting", w.waiting),
        eventMode("finished", w.finished),
        eventMode("failed", w.failed),
        eventMode("quota", w.quotaBack),
      ),
      group(w.how, notify("system", w.systemNotify), notify("inApp", w.inApp)),
      soundGroup(props),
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
        send,
        toggle(
          w.compactRestart,
          s.compactQueueOnRestart,
          (v) => void save({ compactQueueOnRestart: v }),
          previousAgent && !compact ? w.noCompact : w.compactHint,
        ),
        choice(
          "对话缓存快过期时",
          s.cachePolicy,
          [
            ["off", "不提醒"],
            ["remind", "提醒我"],
            ["auto5m", "自动精简（5 分钟的缓存）"],
            ["auto1h", "自动精简（1 小时的缓存）"],
          ],
          (v) => void save({ cachePolicy: v }),
          "只对 Claude 有用。缓存过期后接着聊会多用额度，提前精简也会用一点。时间是估算的。",
        ),
        toggle(
          "定时续聊后自动精简",
          s.compactAfterSchedule,
          (v) => void save({ compactAfterSchedule: v }),
          "仅限支持精简且沿用原会话的任务，会用额度。",
        ),
        choice(
          w.idleCompaction,
          s.idleCompaction,
          [
            ["off", w.idleOff],
            ["halfHour", w.idleHalfHour],
            ["twoHours", w.idleTwoHours],
          ],
          (v) => void save({ idleCompaction: v }),
          w.idleInfo,
        ),
        toggle(w.richComposer, s.richComposer, (v) => void save({ richComposer: v }), w.richHint),
        toggle(w.fixedContext, s.showContextLeft, (v) => void save({ showContextLeft: v })),
        toggle(w.shrink, s.shrinkImages, (v) => void save({ shrinkImages: v })),
      ),
      group(
        w.process,
        toggle(w.foldActivity, s.foldBackground, (v) => void save({ foldBackground: v })),
        choice(
          w.responseMode,
          s.responseMode,
          [
            ["stream", w.streamResponse],
            ["turn", w.turnResponse],
          ],
          (v) => void save({ responseMode: v }),
        ),
        choice(
          w.readerProgress,
          s.screenReader,
          [
            ["off", w.readerOff],
            ["status", w.readerState],
            ["messages", w.readerMessage],
            ["steps", w.readerStep],
          ],
          (v) => void save({ screenReader: v }),
        ),
        toggle(w.titleStatus, s.titleStatus, (v) => void save({ titleStatus: v })),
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
      ...taskPreferences(),
      flowPreferences,
      captureGroup(s.capture, save, capture),
      writingGroup(),
      group(
        flow.jobs,
        item(
          flow.jobs,
          <TextLimits agents={agents} />,
          "文案服务 写文案 文案模型 任务标题",
          ...Object.values(w.purposes),
          w.dailyHint,
          w.dailyLimits,
          flow.jobsHint,
          flow.suggestHint,
        ),
      ),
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
    perm: [
      group(
        w.newTask,
        ...(permissionCeiling && permissionCeiling !== "all"
          ? [
              row(
                project.permission,
                project.ceiling(permissionLabels[permissionCeiling][0]),
                policy?.permissionCeiling
                  ? `由组织设置 · ${policy.support ?? "请联系组织管理员"}`
                  : "",
              ),
            ]
          : []),
        ...modes,
      ),
      group(h.grant, item(h.scope, <HelperGrants />, h.revoke)),
      trusted,
    ],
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
        choice<AppSettings["keepPreviewDays"]>(
          w.keepPreview,
          s.keepPreviewDays,
          [
            [7, w.days(7)],
            [30, w.days(30)],
            [90, w.days(90)],
            [0, w.forever],
          ],
          (days) => {
            const apply = () => save({ keepPreviewDays: days });
            if (shorter(s.keepPreviewDays, days))
              ask(
                {
                  title: w.shorterPreview(days),
                  body: w.shorterPreviewBody,
                  confirm: w.confirmShorter,
                  danger: true,
                },
                apply,
              );
            else void apply();
          },
          w.previewHint,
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

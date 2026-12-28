import type {
  HealthSettings,
  HealthState,
  MaintenanceStatus,
  UsageSettings,
} from "@olivercode/contracts";
import { useCallback, useEffect, useState } from "react";
import { agentName } from "../../../app/agents.ts";
import { useClient } from "../../../app/client.tsx";
import { go } from "../../../app/route.ts";
import { useApp } from "../../../app/store.ts";
import { Button, Spinner } from "../../../kit/basic.tsx";
import { choice, group, row, Select, toggle } from "../Controls.tsx";
import { bytes, type Group } from "../catalog.ts";
import type { Ask } from "../Preferences.tsx";
import { useAction, type usePreferences, useRead } from "../useAction.ts";
import { Details, names } from "./Details.tsx";
import { words as local } from "./local/text.ts";
import { summary, warning } from "./Notices.tsx";
import "./health.css";

type Panel = keyof typeof names;
const paused = {
  off: "已关闭定期检查",
  locked: "锁屏期间暂停",
  battery: "用电池时暂停",
  low: "电量低，已暂停",
};
const active = { off: 30, quiet: 60, normal: 30, frequent: 15 };
const idle = { off: 120, quiet: 300, normal: 120, frequent: 60 };
function progress(job: MaintenanceStatus) {
  if (job.state === "running") return "正在后台处理…";
  if (job.state === "cancelled") return "已中断，任务和对话仍在。";
  if (job.state === "failed")
    return job.code === "stale_plan"
      ? "预览后记录有变，请重新预览。"
      : "没能完成，请检查可用空间后重新预览。";
  if (job.reclaimed !== undefined) return `已归还 ${bytes(job.reclaimed)}`;
  if (job.removed !== undefined) return `已清理 ${job.removed} 条过期用量记录`;
  return "修复完成，已保存修复前的备份。";
}
function interval(
  label: string,
  current: number,
  values: number[],
  set: (seconds: number) => void,
) {
  const display = (n: number) => (n % 60 ? `${n} 秒` : `${n / 60} 分钟`);
  return row(
    label,
    <Select
      label={label}
      value={display(current)}
      options={values.map((value) => ({ label: display(value), value }))}
      onChange={set}
    />,
  );
}
function useStatus(enabled: boolean) {
  const { health } = useClient();
  const [state, set] = useState<HealthState | null>();
  useEffect(() => {
    if (!enabled) return;
    let fresh = true;
    void health.status({}).then(
      (value) => {
        if (fresh) set(value);
      },
      () => {
        if (fresh) set(null);
      },
    );
    const off = health.subscribe((event) => {
      fresh = false;
      set(event.state);
    });
    return () => {
      fresh = false;
      off();
    };
  }, [enabled, health]);
  return state;
}
export function useHealthGroups(
  { settings, save }: ReturnType<typeof usePreferences>,
  ask: Ask,
  platform: string | undefined,
  enabled: boolean,
) {
  const { health, usage } = useClient();
  const [panel, setPanel] = useState<Panel>();
  const agents = useApp((s) => s.agents);
  const state = useStatus(enabled);
  const { result: capacity } = useRead(
    useCallback(() => health.capacity({}), [health]),
    enabled,
  );
  const catalog = useRead(
    useCallback(() => usage.catalog({}), [usage]),
    enabled,
  );
  const { busy, run } = useAction(health, "没能完成，请稍后再试。");
  const h = settings.health;
  const u = settings.usage;
  const set = (patch: Partial<HealthSettings>) => save({ health: { ...h, ...patch } });
  const keep = (next: UsageSettings["keepDays"]) => {
    const apply = () => save({ usage: { ...u, keepDays: next } });
    if (next && (!u.keepDays || next < u.keepDays))
      ask(
        {
          title: "缩短用量记录的保留时间？",
          body:
            "下次整理会永久删除超过 " +
            next +
            " 天的用量统计。任务和对话会保留，年度回顾只统计剩下的记录。",
          confirm: "缩短保留时间",
          danger: true,
        },
        apply,
      );
    else void apply();
  };
  const open = (kind: Panel, title: string, description: string, action = "查看") =>
    row(
      title,
      <Button size="sm" onClick={() => setPanel(kind)}>
        {action}
      </Button>,
      description,
      names[kind],
    );
  const windows = platform === "win32",
    mac = platform === "darwin";
  const r = state?.reading;
  const job = state?.job;
  const muted = h.mutedUntil > Date.now();
  const allAgents = new Set([
    ...agents.keys(),
    ...u.excludedAgents,
    ...(catalog.result?.models.map((m) => m.agentId) ?? []),
  ]);
  const groups: Group[] = [
    group(
      local.group,
      ...(["diagnostics", "service", "policy"] as const).map((kind) =>
        row(
          names[kind],
          <Button size="sm" onClick={() => setPanel(kind)}>
            {kind === "service" ? local.manage : local.view}
          </Button>,
          "",
          local[`${kind}Keys`],
        ),
      ),
    ),
    group(
      "电脑状况",
      row(
        "同时运行的 AI 任务",
        <Select
          label="同时运行的 AI 任务"
          value={
            h.parallel
              ? `${h.parallel} 个`
              : `自动${capacity ? ` · ${capacity.recommended} 个` : ""}`
          }
          options={[0, 1, 2, 3, 4, 5, 6].map((n) => ({ label: n ? `${n} 个` : "自动", value: n }))}
          onChange={(parallel) => void set({ parallel })}
        />,
        `${capacity ? `这台电脑有 ${bytes(capacity.memory)} 内存，建议同时跑 ${capacity.recommended} 个。` : "自动按本机内存选择。"}多出来的任务会排队，不中断正在做的事。`,
        "排队 并发 内存",
      ),
      row(
        state === null
          ? "暂时查不到电脑状况"
          : state?.paused
            ? paused[state.paused]
            : state?.active
              ? "任务进行中"
              : "空闲时",
        <span className="health-controls">
          {state === undefined ? (
            <Spinner />
          ) : (
            <Button size="sm" onClick={() => void run(() => health.check({}))}>
              现在检查
            </Button>
          )}
        </span>,
        r
          ? `${summary(r)} · ${new Date(r.at).toLocaleTimeString("zh-CN")}`
          : "定期检查本机资源，第一次检查后会显示结果。",
        "内存 处理器 磁盘",
      ),
      open(
        "tasks",
        "查看任务占用",
        r?.warnings.length
          ? r.warnings.map((w) => warning[w]).join("，")
          : "查看哪些任务和检查占得多，可以选择先停哪些。",
      ),
      toggle(
        "资源快用完时提醒我",
        h.alerts,
        (v) => void set({ alerts: v }),
        "内存或磁盘不足、处理器太忙、磁盘响应慢时提醒。",
      ),
      row(
        "暂时不提醒",
        <Button
          size="sm"
          onClick={() => void set({ mutedUntil: muted ? 0 : Date.now() + 3600000 })}
        >
          {muted ? "恢复提醒" : "暂停 1 小时"}
        </Button>,
        muted ? `暂停到 ${new Date(h.mutedUntil).toLocaleTimeString("zh-CN")}` : "",
      ),
      ...(platform === "linux"
        ? [
            toggle(
              "Linux 内存保护",
              h.protectLinux,
              (v) => void set({ protectLinux: v }),
              "检查系统给程序分配的内存上限，紧张时暂缓后台整理。",
            ),
          ]
        : []),
    ),
    group(
      "后台检查",
      choice<HealthSettings["preset"]>(
        "检查频率",
        h.preset,
        [
          ["off", "关闭"],
          ["quiet", "省电"],
          ["normal", "标准"],
          ["frequent", "频繁"],
        ],
        (preset) => {
          const { activeSeconds: _, idleSeconds: __, ...base } = h;
          void save({ health: { ...base, preset } });
        },
      ),
      ...(h.preset === "off"
        ? []
        : [
            interval(
              "工作时每隔",
              h.activeSeconds ?? active[h.preset],
              [15, 30, 60, 120, 300, 600],
              (activeSeconds) => void set({ activeSeconds }),
            ),
            interval(
              "空闲时每隔",
              h.idleSeconds ?? idle[h.preset],
              [30, 60, 120, 300, 600, 1800],
              (idleSeconds) => void set({ idleSeconds }),
            ),
            ...(windows || mac
              ? [toggle("锁屏后暂停检查", h.pauseLocked, (v) => void set({ pauseLocked: v }))]
              : []),
            toggle(
              "电量低时暂停检查",
              h.pauseLow,
              (v) => void set({ pauseLow: v }),
              "用电池且电量不超过 20% 时暂停，需要系统提供电量。",
            ),
            toggle("用电池时暂停检查", h.pauseBattery, (v) => void set({ pauseBattery: v })),
          ]),
    ),
    group(
      "用量统计",
      row(
        "额度来源",
        <Button size="sm" onClick={() => go({ page: "usage", tab: "quota" })}>
          管理
        </Button>,
        "",
        "官方登录 通用接口 中转服务 余额 凭据 CLIProxyAPI New API OpenRouter 启停",
      ),
      row(
        "模型价格和别名",
        <Button size="sm" onClick={() => go({ page: "usage", tab: "cost" })}>
          编辑
        </Button>,
        "",
        "每百万 输入 输出 缓存读取 缓存写入 模型合并",
      ),
      choice<UsageSettings["keepDays"]>(
        "任务用量记录保留多久",
        u.keepDays,
        [
          [0, "一直保留"],
          [30, "30 天"],
          [90, "90 天"],
          [365, "365 天"],
        ],
        keep,
      ),
      ...[...allAgents].map((id) =>
        toggle(
          `计入 ${agentName(id)}`,
          !u.excludedAgents.includes(id),
          (include) =>
            void save({
              usage: {
                ...u,
                excludedAgents: include
                  ? u.excludedAgents.filter((v) => v !== id)
                  : [...u.excludedAgents, id],
              },
            }),
        ),
      ),
      open("history", "其他程序的用量", "已关闭。查看可能读取的文件夹和数字。", "预览"),
    ),
    group(
      "整理与修复",
      choice<HealthSettings["logDays"]>(
        "运行记录保留多久",
        h.logDays,
        [
          [1, "1 天"],
          [7, "7 天"],
          [14, "14 天"],
          [30, "30 天"],
          [90, "90 天"],
        ],
        (logDays) => {
          if (logDays < h.logDays)
            ask(
              {
                title: "缩短运行记录的保留时间？",
                body: "会立即删除过期的运行日志，任务和对话不受影响。",
                confirm: "确认缩短",
                danger: true,
              },
              () => set({ logDays }),
            );
          else void set({ logDays });
        },
      ),
      toggle(
        "自动整理记录",
        h.autoClean,
        (v) => void set({ autoClean: v }),
        "空闲时每天检查一次过期的用量统计，后台检查暂停时也暂停整理。",
      ),
      toggle(
        "后台归还磁盘空间",
        h.reclaim,
        (v) => void set({ reclaim: v }),
        "空闲时检查，数据库闲置空间较多才归还。",
      ),
      ...(job
        ? [
            row(
              `${names[job.kind]}进度`,
              job.state === "running" ? (
                <Button
                  size="sm"
                  onClick={() => void run(() => health.cancel({ jobId: job.jobId }))}
                >
                  中断
                </Button>
              ) : null,
              progress(job),
            ),
          ]
        : []),
      open("clean", "现在整理记录", "按保留时间清理过期用量统计。", "预览"),
      open("reclaim", "归还磁盘空间", "回收数据库里已经空出来的位置。", "预览"),
      open("repair", "修复记录", "任务搜不到时，先查看检查结果和将要做的改动。", "预览修复"),
      open("backups", "修复前的备份", "可以选择并删除不再需要的旧备份。", "管理"),
    ),
    group(
      "系统和隐私",
      toggle("在图标上显示待办数量", h.badge, (v) => void set({ badge: v })),
      ...(windows
        ? [
            toggle(
              "保留 Windows 通知",
              h.sticky,
              (v) => void set({ sticky: v }),
              "等你处理或关闭，不自动消失。",
            ),
          ]
        : []),
      ...(windows || mac
        ? [
            toggle(
              "拼写建议",
              h.spellcheck ?? mac,
              (v) => void set({ spellcheck: v }),
              windows
                ? "打开后会从谷歌下载英语词典，不支持中文。下载失败会自动关闭。"
                : "使用 Mac 自带的拼写检查。",
            ),
          ]
        : []),
      open("privacy", "隐私说明", "哪些内容留在电脑上，什么时候会联网。"),
    ),
  ];
  return {
    groups,
    busy,
    dialog: panel && (
      <Details key={panel} kind={panel} open={setPanel} onClose={() => setPanel(undefined)} />
    ),
  };
}

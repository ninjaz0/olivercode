import type { BrowserAccess, BrowserDisplay, BrowserSettings } from "@olivercode/contracts";
import { useCallback, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button } from "../../../kit/basic.tsx";
import { validSearch } from "../../../panels/WebPanel/address.ts";
import { dimensions } from "../../../panels/WebPanel/tabs.ts";
import { t } from "../../../panels/WebPanel/text.ts";
import { choice, group, item, row, Select, toggle } from "../Controls.tsx";
import type { Ask } from "../Preferences.tsx";
import { useAction, type usePreferences, useRead } from "../useAction.ts";
import "./style.css";

function Profiles({ ask }: { ask: Ask }) {
  const { shell } = useClient();
  const { busy, run } = useAction(shell, "没能更新身份，请检查名称是否重复，或关闭网页再试。");
  const { result, retry } = useRead(useCallback(() => shell.previewProfiles({}), [shell]));
  const [input, edit] = useState<string>();
  const [expanded, show] = useState(false);
  function change(action: Parameters<typeof shell.previewProfile>[0]) {
    return run(async () => {
      await shell.previewProfile(action);
      await retry();
      edit(undefined);
    });
  }
  if (!result)
    return (
      <div className="sr">
        登录身份
        {result === null && (
          <Button size="sm" onClick={() => void retry()}>
            重试
          </Button>
        )}
      </div>
    );
  const options = [
    { value: "task", label: t.taskProfile },
    { value: "private", label: t.private },
    ...result.items.map((p) => ({ value: p.id, label: p.name })),
  ];
  function confirm(action: "remove" | "clear", identity: string, name: string) {
    const label = action === "remove" ? "移除身份" : t.clear;
    ask(
      {
        title: `${label}？`,
        body: `会关闭使用「${name}」的网页，并清除该身份在本机的网站数据。`,
        confirm: label,
        danger: true,
      },
      () => change({ action, identity }),
    );
  }
  return (
    <>
      <div className="sr">
        <span>默认身份</span>
        <span className="v">
          <Select
            label="默认身份"
            options={options}
            value={options.find((o) => o.value === result.current)?.label ?? t.taskProfile}
            onChange={(identity) => void change({ action: "default", identity })}
          />
        </span>
      </div>
      <div className="sr">
        <span>本机长期身份</span>
        <span className="v f">
          {!!result.items.length && (
            <Button size="sm" aria-expanded={expanded} onClick={() => show(!expanded)}>
              {expanded ? "收起" : "管理"} · {result.items.length}
            </Button>
          )}
          <Button size="sm" disabled={busy || result.items.length >= 12} onClick={() => edit("")}>
            新建身份
          </Button>
        </span>
      </div>
      {input !== undefined && (
        <div className="sr web-profile">
          <input
            aria-label="身份名称"
            maxLength={40}
            value={input}
            placeholder="身份名称"
            onChange={(e) => edit(e.target.value)}
          />
          <span className="v f">
            <Button size="sm" onClick={() => edit(undefined)}>
              取消
            </Button>
            <Button
              size="sm"
              kind="primary"
              disabled={busy || !input.trim()}
              onClick={() => void change({ action: "create", name: input.trim() })}
            >
              新建
            </Button>
          </span>
        </div>
      )}
      {expanded &&
        result.items.map((p) => (
          <div key={p.id} className="sr">
            <span className="el">{p.name}</span>
            <span className="v f">
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void change({ action: "cache", identity: p.id })}
              >
                {t.cache}
              </Button>
              <Button size="sm" disabled={busy} onClick={() => confirm("clear", p.id, p.name)}>
                {t.clear}
              </Button>
              <Button size="sm" disabled={busy} onClick={() => confirm("remove", p.id, p.name)}>
                移除
              </Button>
            </span>
          </div>
        ))}
    </>
  );
}
function Custom({
  url,
  save,
  cancel,
}: {
  url: string;
  save: (url: string) => void;
  cancel: () => void;
}) {
  const [text, edit] = useState(url);
  return (
    <div className="sr web-profile">
      <span>
        搜索网址<small>用 {"{q}"} 代表搜索词，仅支持 HTTPS</small>
      </span>
      <span className="v f">
        <input
          aria-label="搜索网址"
          maxLength={2048}
          value={text}
          onChange={(e) => edit(e.target.value)}
          placeholder="输入自定网址"
        />
        <Button size="sm" onClick={cancel}>
          取消
        </Button>
        <Button size="sm" disabled={!validSearch(text.trim())} onClick={() => save(text.trim())}>
          保存
        </Button>
      </span>
    </div>
  );
}
function Engine({ b, set }: { b: BrowserSettings; set: (next: Partial<BrowserSettings>) => void }) {
  const [custom, show] = useState(false);
  return (
    <>
      {
        choice<BrowserSettings["engine"]>(
          "地址栏搜索",
          b.engine,
          [
            ["bing", "必应"],
            ["baidu", "百度"],
            ["google", "Google"],
            ["custom", "自定"],
          ],
          (engine) => {
            if (engine === "custom" && !validSearch(b.custom)) {
              show(true);
              return;
            }
            show(false);
            set({ engine });
          },
        ).content
      }
      {custom ? (
        <Custom
          url={b.custom}
          cancel={() => show(false)}
          save={(custom) => {
            show(false);
            set({ custom, engine: "custom" });
          }}
        />
      ) : (
        b.engine === "custom" &&
        row(
          "搜索网址",
          <Button size="sm" onClick={() => show(true)}>
            {validSearch(b.custom) ? new URL(b.custom).host : "编辑"}
          </Button>,
        ).content
      )}
    </>
  );
}
export function browserGroups({ settings, save }: ReturnType<typeof usePreferences>, ask: Ask) {
  const b = settings.browser,
    d = b.display;
  const set = (next: Partial<BrowserSettings>) => void save({ browser: { ...b, ...next } });
  const display = (next: Partial<BrowserDisplay>) => set({ display: { ...d, ...next } });
  return [
    group(
      "网页操作",
      choice<BrowserAccess>(
        "允许 AI 操作网页",
        settings.browserAccess,
        [
          ["off", "关"],
          ["ask", "新网站先问"],
          ["local", "本机网页不用问"],
        ],
        (browserAccess) => void save({ browserAccess }),
      ),
      toggle("自动浮动预览", b.float, (float) => set({ float })),
    ),
    group(
      "登录身份",
      item(
        "管理登录身份",
        <Profiles ask={ask} />,
        "默认身份",
        "长期身份",
        "隐私标签",
        "清除缓存",
        "新建身份",
      ),
    ),
    group(
      "新网页",
      choice<BrowserDisplay["size"]>(
        "显示尺寸",
        d.size,
        [
          ["pc", t.pc],
          ["phone", t.phone],
          ["tablet", t.tablet],
        ],
        (size) =>
          display({ size, ...(size === "phone" || size === "tablet" ? dimensions[size] : {}) }),
      ),
      choice(
        "缩放",
        d.zoom,
        [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2].map((v) => [v, `${Math.round(v * 100)}%`]),
        (zoom) => display({ zoom }),
      ),
      choice<BrowserDisplay["appearance"]>(
        "外观",
        d.appearance,
        [
          ["system", "跟随系统"],
          ["light", "浅色"],
          ["dark", "深色"],
        ],
        (appearance) => display({ appearance }),
      ),
    ),
    group(
      "打开与搜索",
      choice<BrowserSettings["links"]>(
        "任务里的网页链接",
        b.links,
        [
          ["app", "软件内"],
          ["system", "系统浏览器"],
        ],
        (links) => set({ links }),
      ),
      item(
        "地址栏搜索",
        <Engine b={b} set={set} />,
        "网址",
        "搜索引擎",
        "必应",
        "百度",
        "Google",
        "自定",
      ),
    ),
    group(
      "录屏",
      choice<BrowserSettings["fps"]>(
        "流畅度",
        b.fps,
        [
          [10, "省电"],
          [15, "标准"],
          [30, "流畅"],
        ],
        (fps) => set({ fps }),
      ),
      toggle(
        "录屏时显示按键",
        b.keys,
        (keys) => set({ keys }),
        "显示快捷键、回车和方向键等，略过输入的文字和密码框里的按键。",
      ),
      toggle("标记鼠标点击", b.clicks, (clicks) => set({ clicks })),
    ),
    group(
      "兼容性",
      item(
        "浏览器扩展",
        <div className="sr">
          <details>
            <summary>浏览器扩展与登录</summary>
            <small>
              内置浏览器不加载外部扩展，包括 Claude
              扩展。打开网页后，从更多菜单选择「在这里重新登录」。不会读取其他浏览器里的账号。
            </small>
          </details>
        </div>,
        "Claude",
        "重新登录",
      ),
    ),
  ];
}

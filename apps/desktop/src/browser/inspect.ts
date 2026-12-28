import { randomUUID } from "node:crypto";
import {
  type BrowserAction,
  BrowserElement,
  type BrowserStyle,
  ServiceError,
} from "@olivercode/contracts";
import type { WebContents } from "electron";
import { z } from "zod";

type Request =
  | { kind: "scroll"; dy: number }
  | {
      kind: "plan" | "perform";
      operation: Extract<BrowserAction, { ref: string }>;
      own: boolean;
    }
  | { kind: "scan"; stamp: string; limit: number }
  | { kind: "guard" | "dirty" | "watch" }
  | { kind: "reset" | "private" }
  | { kind: "keys"; enabled: boolean }
  | { kind: "style"; ref: string; styles: BrowserStyle };
type Reference = { element: HTMLElement; info: BrowserElement };
type World = {
  key?: string;
  keys?: boolean;
  pending?: string;
  dirty?: boolean;
  refs?: Map<string, Reference>;
  reset?: () => void;
};

// Runs without preload, Node, a page-owned prototype or a user gesture. Keep this
// function self-contained; the only dynamic input is a JSON-encoded closed union.
function inspect(input: Request) {
  const world = globalThis as World;
  if (input.kind === "reset") {
    world.reset?.();
    world.reset = undefined;
    return true;
  }
  const sensitive =
    'input[type="password"],input[autocomplete*="password"],input[autocomplete="one-time-code"],input[name*="otp" i],input[placeholder*="验证码"],input[name*="captcha" i],input[name*="passw" i]';
  if (input.kind === "keys") {
    world.keys = input.enabled;
    world.key = undefined;
    return true;
  }
  if (input.kind === "watch") {
    // Filter on the target at keydown. Focus may have moved by the next frame.
    document.addEventListener(
      "keydown",
      (event) => {
        if (!world.keys || !event.isTrusted || event.isComposing) return;
        const el = event.composedPath()[0];
        if (!(el instanceof HTMLElement) || el.matches(sensitive) || el.localName.includes("-")) {
          world.key = undefined;
          return;
        }
        const shortcut = event.ctrlKey || event.metaKey;
        const key = event.key === " " ? "Space" : event.key;
        if (
          !/^(Enter|Tab|Escape|Space|Backspace|Delete|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|F(?:[1-9]|1[0-2]))$/.test(
            key,
          ) &&
          !(shortcut && /^[a-z0-9]$/i.test(key))
        )
          return;
        world.key = [
          event.ctrlKey && "Ctrl",
          event.metaKey && "⌘",
          event.altKey && "Alt",
          event.shiftKey && "Shift",
          key.length === 1 ? key.toUpperCase() : key,
        ]
          .filter(Boolean)
          .join(" + ");
      },
      true,
    );

    document.addEventListener(
      "input",
      (ev) => {
        if (ev.isTrusted) world.dirty = true;
      },
      true,
    );
    document.addEventListener(
      "submit",
      (ev) =>
        queueMicrotask(() => {
          if (!ev.defaultPrevented) world.dirty = false;
        }),
      true,
    );
    document.addEventListener(
      "reset",
      () => {
        world.dirty = false;
      },
      true,
    );
    return true;
  }
  if (input.kind === "dirty")
    return (
      !!world.dirty ||
      [...document.querySelectorAll("input,textarea,select")].some((el) =>
        el instanceof HTMLSelectElement
          ? [...el.options].some(
              (o) => o.selected !== o.defaultSelected && (o.defaultSelected || o.index !== 0),
            )
          : el instanceof HTMLInputElement
            ? ["radio", "checkbox"].includes(el.type)
              ? el.checked !== el.defaultChecked
              : !["hidden", "button", "submit", "reset", "range", "color"].includes(el.type) &&
                el.value !== el.defaultValue
            : el instanceof HTMLTextAreaElement && el.value !== el.defaultValue,
      )
    );
  if (input.kind === "guard" || input.kind === "private") {
    const boxes = [];
    for (const el of document.querySelectorAll(sensitive)) {
      if (
        !(el instanceof HTMLInputElement) ||
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      )
        continue;
      const { x, y, width, height } = el.getBoundingClientRect();
      if (width && height && x < innerWidth && y < innerHeight && x + width > 0 && y + height > 0)
        boxes.push({ x, y, width, height });
    }
    const key = world.key;
    if (input.kind === "guard") world.key = undefined;
    return input.kind === "private"
      ? boxes.length > 0
      : { width: innerWidth, height: innerHeight, boxes, scrollX, scrollY, key };
  }
  const clean = (s: string, max: number) =>
    s
      .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  function describe(el: HTMLElement, ref: string): BrowserElement | undefined {
    if (
      !el.isConnected ||
      !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
      el.closest('[hidden],[aria-hidden="true"],[contenteditable],option,script,style,noscript')
    )
      return;
    const r = el.getBoundingClientRect();
    const x = Math.max(0, r.left),
      y = Math.max(0, r.top),
      width = Math.min(innerWidth, r.right) - x,
      height = Math.min(innerHeight, r.bottom) - y;
    if (width < 2 || height < 2) return;
    const root = el.getRootNode() as Document | ShadowRoot;
    const hit = root.elementFromPoint(x + width / 2, y + height / 2);
    if (!hit || !el.contains(hit)) return;
    const role = clean(el.getAttribute("role") || el.localName, 48);
    // biome-ignore lint/performance/useDomNodeTextContent: textContent would also copy hidden content and scripts.
    const text = el.matches("input,textarea,select,iframe,canvas") ? "" : clean(el.innerText, 200);
    const name = clean(
      (el.matches(sensitive) ? "密码或验证码 " : "") +
        (el.getAttribute("aria-label") ||
          el.getAttribute("alt") ||
          el.getAttribute("placeholder") ||
          el.getAttribute("name") ||
          text),
      120,
    );
    return { ref, role, text, name, box: { x, y, width, height } };
  }
  if (input.kind === "scan") {
    const refs = new Map<string, Reference>();
    world.refs = refs;
    let remaining = 3500;
    function walk(parent: Element | ShadowRoot) {
      for (const el of parent.children) {
        if (--remaining < 0 || refs.size >= (input.kind === "scan" ? input.limit : 0)) break;
        if (el.shadowRoot) walk(el.shadowRoot);
        if (el.childElementCount) walk(el);
        if (!(el instanceof HTMLElement) || input.kind !== "scan" || refs.size >= input.limit)
          continue;
        if (el.matches("head,body") || el.childElementCount > 16) continue;
        const info = describe(el, `${input.stamp}.${refs.size}`);
        if (info) refs.set(info.ref, { element: el, info });
      }
    }
    walk(document.documentElement);
    return {
      width: innerWidth,
      height: innerHeight,
      elements: [...refs.values()].map((r) => r.info),
    };
  }
  if (input.kind === "scroll") {
    world.refs?.clear();
    window.scrollBy({ top: input.dy, behavior: "instant" });
    return "ok";
  }
  if (input.kind === "plan" || input.kind === "perform") {
    const op = input.operation;
    const target = world.refs?.get(op.ref);
    if (!target) return null;
    const { element: el, info } = target;
    if (
      JSON.stringify(describe(el, op.ref)) !== JSON.stringify(info) ||
      el.matches(":disabled") ||
      el.closest("[inert],[aria-disabled=true]")
    )
      return null;
    if (!input.own && (el.matches(sensitive) || el.closest("label")?.control?.matches(sensitive)))
      return { login: true };
    const button = el.closest("button,input,a,[role=button],label") ?? el;
    const file =
      button.matches("input[type=file]") ||
      (button instanceof HTMLLabelElement && !!button.control?.matches("input[type=file]"));
    if (file && op.action !== "click") return null;
    const form =
      "form" in button && button.form instanceof HTMLFormElement ? button.form : el.closest("form");
    const link = el.closest("a");
    const action = button.getAttribute("formaction") ?? form?.action;
    const destination = link?.href ?? (action ? new URL(action, location.href).href : "");
    const name =
      clean(
        button.getAttribute("aria-label") ||
          button.getAttribute("title") ||
          button.textContent ||
          info.name ||
          info.role,
        128,
      ) || info.role;
    const fields: string[] = [];
    const entries: string[][] = [];
    const controls = form
      ? [...form.elements]
      : [...document.querySelectorAll("input,textarea,select")];
    for (const field of controls) {
      if (
        !(
          field instanceof HTMLInputElement ||
          field instanceof HTMLTextAreaElement ||
          field instanceof HTMLSelectElement
        ) ||
        field.disabled
      )
        continue;
      if (field.matches("input[type=submit],input[type=button],input[type=reset]")) continue;
      const label =
        field.name ||
        field.getAttribute("aria-label") ||
        field.labels?.item(0)?.textContent ||
        field.id ||
        field.localName;
      const value =
        field instanceof HTMLInputElement && ["checkbox", "radio"].includes(field.type)
          ? field.checked
            ? field.value
            : "未选"
          : field.value;
      entries.push([label, value]);
      if (field.type === "hidden") continue;
      const mask =
        field.matches(sensitive) ||
        /password|token|secret|验证码|密码|card|cvc|密钥/i.test(label) ||
        field.type === "file";
      fields.push(`${clean(label, 60)} · ${mask ? "已隐藏" : clean(value, 250)}`);
    }
    const activate =
      op.action === "click" ||
      op.action === "submit" ||
      (op.action === "key" && (op.key === "Enter" || op.key === "Space"));
    const risky =
      /pay|buy|send|post|publish|checkout|order|delete|remove|authorize|approve|allow|accept|sign|logout|transfer|invite|share|upload|confirm|save|subscribe|download|付款|购买|发送|发帖|发信|发布|下单|转账|授权|删除|移除|同意|允许|退出|邀请|分享|保存|支付|确定|确认|上传|下载|订阅|结算/i;
    const search =
      /search|搜索|查询|查找|下一页|上一页|next|previous/i.test(
        `${name} ${form?.getAttribute("role") ?? ""}`,
      ) || !!form?.querySelector("input[type=search]");
    const effect =
      activate &&
      (risky.test([name, button.id, button.getAttribute("name"), destination].join(" ")) ||
        (!link &&
          !search &&
          !button.matches(
            "summary,input[type=checkbox],input[type=radio],input[type=text],input[type=search],select,textarea",
          )) ||
        ((op.action === "submit" || op.action === "key") && !search));
    const signature = JSON.stringify([
      name,
      destination,
      entries,
      form?.method,
      info,
      button.outerHTML.slice(0, 1000),
    ]);
    if (input.kind === "plan") {
      // Keep raw form values in the isolated world, never transfer them in the plan.
      world.pending = signature;
      return {
        name,
        fields: fields.length > 32 ? [...fields.slice(0, 31), "还有其他字段"] : fields,
        effect,
        file,
        destination,
        box: info.box,
      };
    }
    if (world.pending !== signature) return null;
    world.pending = undefined;
    if (op.action === "read") return info;
    if (op.action === "click" || op.action === "check" || op.action === "submit") {
      const dot = document.createElement("span");
      dot.setAttribute("aria-hidden", "true");
      const { x, y, width, height } = info.box;
      dot.style.cssText =
        "pointer-events:none;position:fixed;z-index:2147483647;border:3px solid Highlight;border-radius:50%;width:20px;height:20px;left:" +
        (x + width / 2 - 10) +
        "px;top:" +
        (y + height / 2 - 10) +
        "px";
      document.documentElement.append(dot);
      setTimeout(() => dot.remove(), 950);
    }
    if (op.action === "fill") {
      if (
        !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) ||
        el.readOnly ||
        el.matches(
          "input[type=file],input[type=hidden],input[type=submit],input[type=button],input[type=reset],input[type=image]",
        )
      )
        return null;
      el.focus();
      el.value = op.text;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, data: op.text }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (op.action === "select") {
      if (
        !(el instanceof HTMLSelectElement) ||
        ![...el.options].some((o) => o.value === op.value && !o.disabled)
      )
        return null;
      el.value = op.value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (op.action === "check") {
      if (!(el instanceof HTMLInputElement) || !["checkbox", "radio"].includes(el.type))
        return null;
      if (el.checked !== op.checked) el.click();
      if (el.checked !== op.checked) return null;
    } else if (op.action === "hover") {
      for (const type of ["mouseover", "mouseenter", "mousemove"])
        el.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    } else if (op.action === "submit") {
      if (!form) return null;
      form.requestSubmit();
    } else if (op.action === "key") {
      el.focus();
      if (world.keys) world.key = el.matches(sensitive) ? undefined : op.key;
      const key = op.key === "Space" ? " " : op.key;
      if (
        el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
      ) {
        if (op.key === "Enter" && form && el instanceof HTMLInputElement) form.requestSubmit();
        else if (op.key === "Enter" || op.key === "Space") el.click();
        else if (op.key === "Tab") {
          const controls = [
            ...document.querySelectorAll<HTMLElement>(
              "input,select,textarea,button,a[href],[tabindex]",
            ),
          ].filter((c) => c.tabIndex >= 0 && !c.matches(":disabled"));
          controls[(controls.indexOf(el) + 1) % controls.length]?.focus();
        } else if (
          op.key === "Backspace" &&
          (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
          !el.readOnly
        ) {
          el.value = el.value.slice(0, -1);
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
      el.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
    } else if (op.action === "click") {
      if (link && link.target === "_blank" && /^https?:$/.test(link.protocol))
        location.assign(link.href);
      else el.click();
    }
    return "ok";
  }
  if (input.kind === "style") {
    const target = world.refs?.get(input.ref);
    if (!target) return false;
    world.reset?.();
    const { element, info } = target;
    // The style toolbar changes the viewport. Bind to the same visible node
    // and original contents while allowing reflow during a manual trial.
    const now = describe(element, input.ref);
    if (!now || now.name !== info.name || now.text !== info.text || now.role !== info.role)
      return false;
    const prior = element.getAttribute("style");
    world.reset = () => {
      if (prior === null) element.removeAttribute("style");
      else element.setAttribute("style", prior);
    };
    for (const [key, value] of Object.entries(input.styles)) {
      if (key === "color") element.style.setProperty("color", String(value), "important");
      else if (key === "padding" || key === "fontSize")
        element.style.setProperty(
          key === "padding" ? "padding" : "font-size",
          `${value}px`,
          "important",
        );
    }
    return true;
  }
  return false;
}
export async function isolatedRead(
  wc: WebContents,
  input: Request,
  filePicker = false,
): Promise<unknown> {
  const code = `(${inspect.toString()})(${JSON.stringify(input)})`;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      wc.executeJavaScriptInIsolatedWorld(319, [{ code }], filePicker),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ServiceError("preview_timeout")), 1800).unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const snapshot = z.strictObject({
  width: z.int().positive(),
  height: z.int().positive(),
  elements: z.array(BrowserElement).max(500),
});
export async function scan(wc: WebContents, limit = 500) {
  return snapshot.parse(await isolatedRead(wc, { kind: "scan", stamp: randomUUID(), limit }));
}

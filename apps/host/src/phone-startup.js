// Runs before the phone bundle, including when that bundle cannot load.
// Never persist errors, stacks, URLs, pairing fragments or request data.
(() => {
  const key = "olivercode.startup.v1";
  const labels = { script: "页面资源加载失败", error: "页面启动异常", promise: "启动操作未完成" };
  const now = Date.now();
  let entries = [];
  function save() {
    try {
      if (entries.length) localStorage.setItem(key, JSON.stringify(entries));
      else localStorage.removeItem(key);
    } catch {
      // Private browsing can deny storage. Still offer a retry on this page.
    }
  }
  try {
    const raw = JSON.parse(localStorage.getItem(key) || "[]");
    if (Array.isArray(raw)) {
      entries = raw
        .filter(
          (item) =>
            Array.isArray(item) &&
            Number.isSafeInteger(item[0]) &&
            item[0] <= now &&
            item[0] > now - 7 * 86400000 &&
            typeof item[1] === "string" &&
            Object.hasOwn(labels, item[1]),
        )
        .slice(-19)
        .map(([at, kind]) => [at, kind]);
    }
    save();
  } catch {
    // Do not let a damaged record prevent startup.
  }
  let failed = false;
  let panel;
  function show() {
    if (!document.body || !entries.length) return;
    panel?.remove();
    panel = document.createElement("details");
    panel.setAttribute("aria-label", "手机启动记录");
    panel.style.cssText =
      "position:fixed;z-index:9999;top:max(12px,env(safe-area-inset-top));left:12px;right:12px;max-width:30rem;margin:auto;padding:12px 16px;box-sizing:border-box;border:1px solid GrayText;border-radius:16px;background:Canvas;color:CanvasText;font:15px/1.6 system-ui;max-height:65vh;overflow:auto";
    function add(tag, text) {
      const node = document.createElement(tag);
      node.textContent = text;
      panel.append(node);
      return node;
    }
    add("summary", failed ? "启动遇到问题，点此查看" : `最近七天的启动异常 · ${entries.length}`);
    add("p", "仅保存在这台设备。请检查电脑是否在线，必要时重新加载。");
    for (const [at, kind] of [...entries].reverse()) {
      add("div", `${new Date(at).toLocaleString("zh-CN")}  ${labels[kind]}`);
    }
    for (const [label, action] of [
      ["重新加载", () => location.reload()],
      [
        "清除记录",
        () => {
          entries = [];
          save();
          panel.remove();
        },
      ],
      ["关闭", () => panel.remove()],
    ]) {
      const button = add("button", label);
      button.type = "button";
      button.style.cssText = "font:inherit;min-height:44px;margin:10px 8px 0 0;padding:0 8px";
      button.onclick = action;
    }
    document.body.append(panel);
  }
  const watch = new AbortController();
  function fail(kind) {
    if (failed) return;
    failed = true;
    entries.push([Date.now(), kind]);
    save();
    show();
  }
  window.addEventListener(
    "error",
    (event) => {
      if (event.target === window) fail("error");
      else if (event.target?.tagName === "SCRIPT") fail("script");
    },
    { capture: true, signal: watch.signal },
  );
  window.addEventListener("unhandledrejection", () => fail("promise"), { signal: watch.signal });
  document.addEventListener("DOMContentLoaded", show, { once: true });
  window.addEventListener("load", () => setTimeout(() => watch.abort(), 3000), { once: true });
  setTimeout(() => watch.abort(), 30000);
})();

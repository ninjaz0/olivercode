import {
  type Client,
  type FileContent,
  type FileItem,
  type FilesApi,
  ServiceError,
} from "@olivercode/contracts";

import { mockPreview } from "./preview.ts";

type Sample = Record<string, string | null>;
const coffee: Sample = {
  "图片/店面.jpg": null,
  "图片/价目表.png": null,
  "脚本/价目.js": `const items = [
  ["美式", 22],
  ["拿铁", 28],
  ["燕麦拿铁", 32],
  ["手冲", null],
  ["桂花乌龙", 26],
]

const list = document.querySelector("#价目表")
for (const [name, price] of items) {
  const li = document.createElement("li")
  li.textContent = name + " " + (price ?? "请询问")
  list.append(li)
}`,
  "脚本/预约表单.js": `const form = document.querySelector("#预约")
const tip = form.querySelector(".tip")
const today = new Date().toISOString().slice(0, 10)

// 不能选过去的日子
form.date.min = today

form.addEventListener("submit", async (e) => {
  e.preventDefault()
  const data = Object.fromEntries(new FormData(form))

  if (data.date < today) {
    tip.textContent = "请选今天以后的日期"
    return
  }

  form.classList.add("sending")
  const res = await fetch("/api/booking", {
    method: "POST",
    body: JSON.stringify(data),
  })
  form.classList.remove("sending")

  tip.textContent = res.ok
    ? "约好了，到店报电话就行"
    : "没提交成功，请再试一次"
})`,
  "样式/样式.css": `.menu {
  display: grid;
  gap: 12px;
  padding: 24px;
}

.menu li {
  display: flex;
  justify-content: space-between;
}`,
  "首页.html": `  <section class="menu" id="价目">
    <h2>价目</h2>
    <ul id="价目表"></ul>
  </section>
  <footer>山屿路 18 号</footer>
  <script src="脚本/价目.js"></script>
</body>
</html>`,
  "说明.md": `# 山屿咖啡网站

价目改这里：脚本/价目.js`,
};
const booking: Sample = {
  ...coffee,
  "首页.html": `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width">
  <title>山屿咖啡</title>
  <link rel="stylesheet" href="样式/样式.css">
</head>
<body>
  <header>
    <b>山屿咖啡</b>
    <nav>
      <a href="#价目">价目</a>
      <a href="#预约">预约</a>
    </nav>
  </header>
  <section class="hero">
    <h1>慢慢喝一杯</h1>
    <p>每天 9:00 到 21:00</p>
  </section>
  <section class="menu" id="价目">
    <h2>价目</h2>
    <ul id="价目表"></ul>
  </section>
  <form class="booking" id="预约">
    <h2>预约座位</h2>
    <label>日期
      <input type="date" name="date" required>
    </label>
    <label>人数
      <select name="people">
        <option>1 人</option>
        <option selected>2 人</option>
        <option>3 到 4 人</option>
        <option>5 到 8 人</option>
      </select>
    </label>
    <label>电话
      <input type="tel" name="phone" required>
    </label>
    <button>预约</button>
    <p class="tip" role="status"></p>
  </form>
  <footer>山屿路 18 号</footer>
  <script src="脚本/价目.js"></script>
  <script src="脚本/预约表单.js"></script>
</body>
</html>`,
  "样式/样式.css": `.menu {
  display: grid;
  gap: 12px;
  padding: 24px;
}

.booking {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin: 24px;
  padding: 20px;
  border-radius: 16px;
  background: #fff;
}

.booking button {
  grid-column: 1 / -1;
  height: 44px;
  border-radius: 22px;
}

@media (max-width: 600px) {
  .booking { grid-template-columns: 1fr }
}

footer {
  padding: 24px;
}`,
  "说明.md": `# 山屿咖啡网站

价目改这里：脚本/价目.js
预约表单在：脚本/预约表单.js`,
};
function samples(dir: string): Sample {
  const name = dir.split(/[\\/]/).at(-1);
  if (name === "咖啡店网站")
    return new URLSearchParams(location.search).get("scene") === "run" ? booking : coffee;
  if (name === "周报") return { "数据.xlsx": null, "周报.docx": null };
  if (name === "发票")
    return {
      "重复/发票-0113.pdf": null,
      "重复/发票-0208.pdf": null,
      "重复/发票-0341.pdf": null,
      "山屿咖啡/": null,
      "青禾设计/": null,
      "汇总.xlsx": null,
    };
  if (name === "记账")
    return {
      "app.js": "const rows = []",
      "index.html": "<h1>记账</h1>",
      "style.css": "main { max-width: 560px; }",
    };
  return {};
}

export function filesMock(): Client<typeof FilesApi> {
  type Files = Client<typeof FilesApi>;
  const watchers = new Set<Parameters<Files["subscribe"]>[0]>();
  const folders = new Map<string, Map<string, FileContent>>();
  let version = 0;
  function text(value: string): Extract<FileContent, { kind: "text" }> {
    return {
      kind: "text",
      text: value,
      hash: String(++version),
      size: new TextEncoder().encode(value).length,
      encoding: "utf8",
      eol: "lf",
      truncated: false,
    };
  }
  function get(projectDir: string) {
    let files = folders.get(projectDir);
    if (!files) {
      files = new Map();
      for (const [name, source] of Object.entries(samples(projectDir)))
        files.set(
          name,
          source === null
            ? {
                kind: "binary",
                hash: String(++version),
                mimeType: "application/octet-stream",
                size: 256,
              }
            : text(source),
        );
      folders.set(projectDir, files);
    }
    return files;
  }
  return {
    ...mockPreview(get),
    async list({ projectDir, path }) {
      const prefix = path ? `${path}/` : "";
      const items = new Map<string, FileItem>();
      for (const [key, content] of get(projectDir)) {
        if (!key.startsWith(prefix)) continue;
        const [name, ...rest] = key.slice(prefix.length).split("/");
        if (!name) continue;
        items.set(name, {
          name,
          path: prefix + name,
          kind: rest.length ? "dir" : "file",
          ignored: false,
          size: rest.length || content.kind === "missing" ? undefined : content.size,
        });
      }
      return { items: [...items.values()], truncated: false };
    },
    async read({ projectDir, path }) {
      return get(projectDir).get(path) ?? { kind: "missing" };
    },
    async saveCopy({ projectDir, path, text: value }) {
      const files = get(projectDir);
      const last = path.lastIndexOf(".");
      const split = last > path.lastIndexOf("/") + 1 ? last : path.length;
      let name = "",
        i = 1;
      do {
        name = path.slice(0, split) + (i === 1 ? "（副本）" : `（副本 ${i}）`) + path.slice(split);
        i++;
      } while (files.has(name));
      files.set(name, text(value));
      for (const notify of watchers) notify({ type: "changed", projectDir, paths: [name] });
      return { path: name };
    },
    async write({ projectDir, path, text: value, baseHash }) {
      const files = get(projectDir);
      const current = files.get(path) ?? { kind: "missing" };
      if (
        baseHash === null
          ? current.kind !== "missing" || !path.endsWith(".md") || /[\\/]/.test(path)
          : current.kind !== "text" || current.hash !== baseHash
      )
        return { status: "conflict", current };
      const next = text(value);
      files.set(path, next);
      for (const notify of watchers) notify({ type: "changed", projectDir, paths: [path] });
      return { status: "saved", hash: next.hash };
    },
    async find({ projectDir, query, limit = 50 }) {
      return {
        paths: [...get(projectDir).keys()]
          .filter((p) => !p.endsWith("/") && p.toLowerCase().includes(query.toLowerCase()))
          .slice(0, limit),
      };
    },
    async makeScratch({ name }) {
      if (name.includes("\0")) throw new ServiceError("unsafe_path");
      const projectDir = `D:\\临时任务\\${name || "任务"}-${++version}`;
      folders.set(projectDir, new Map());
      return { projectDir };
    },
    watch: async () => ({ ok: true }),
    unwatch: async () => ({ ok: true }),
    subscribe(listener) {
      watchers.add(listener);
      return () => void watchers.delete(listener);
    },
  };
}

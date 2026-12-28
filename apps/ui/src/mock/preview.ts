import { type AppClient, type FileContent, ServiceError } from "@olivercode/contracts";

function samplePicture() {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 800;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  ctx.fillStyle = "#f8f4eb";
  ctx.fillRect(0, 0, 1280, 800);
  ctx.fillStyle = "#285544";
  ctx.fillRect(70, 60, 1140, 680);
  ctx.fillStyle = "#fff3dc";
  ctx.font = "600 52px sans-serif";
  ctx.fillText("山屿咖啡   /   十二月", 140, 170);
  ctx.font = "38px sans-serif";
  for (const [index, name] of ["美式", "拿铁", "燕麦拿铁", "桂花乌龙"].entries()) {
    ctx.fillText(name, 140, 305 + index * 110);
    ctx.fillText(String([22, 28, 32, 26][index]), 1030, 305 + index * 110);
  }
  return atob(canvas.toDataURL().split(",")[1] ?? "");
}

type Previews = Pick<AppClient["files"], "openPreview" | "readRange" | "closePreview">;
export function mockPreview(get: (dir: string) => Map<string, FileContent>): Previews {
  const tickets = new Map<
    string,
    { version: string; path: string; projectDir: string; data: string }
  >();
  return {
    async openPreview({ projectDir, path }) {
      const item = get(projectDir).get(path);
      if (!item || item.kind === "missing") throw new ServiceError("not_found");
      let data = "";
      if (item.kind === "text") {
        const bytes = new TextEncoder().encode(item.text);
        for (let i = 0; i < bytes.length; i += 16384)
          data += String.fromCharCode(...bytes.subarray(i, i + 16384));
      } else if (/\.(jpg|png)$/i.test(path)) data = samplePicture();
      else if (item.data) data = atob(item.data);
      const handle = crypto.randomUUID();
      const version = item.hash;
      tickets.set(handle, { version, path, projectDir, data });
      return { projectDir, path, handle, version, size: data.length };
    },
    async readRange({ projectDir, path, handle, version, offset, length }) {
      const item = get(projectDir).get(path);
      const entry = tickets.get(handle);
      if (
        !entry ||
        entry.path !== path ||
        entry.projectDir !== projectDir ||
        entry.version !== version ||
        !item ||
        item.kind === "missing" ||
        item.hash !== version
      )
        throw new ServiceError("preview_expired");
      return {
        data: btoa(entry.data.slice(offset, offset + length)),
        eof: offset + length >= entry.data.length,
      };
    },
    async closePreview({ handle }) {
      tickets.delete(handle);
      return { ok: true };
    },
  };
}

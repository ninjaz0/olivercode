import { join, relative } from "node:path";
import { type RemoteCall, type RemoteReply, remoteImageTypes } from "@olivercode/contracts";
import { content } from "../../files/src/content.ts";
import { list } from "../../files/src/list.ts";
import { locate, metadata, type Root, readBytes, validate } from "../../files/src/paths.ts";
import { deny } from "./devices.ts";
import { clean, protectedFile } from "./project.ts";

export type Picture = (
  request: { taskId: string; turnId: string } | { bytes: Uint8Array<ArrayBuffer> },
  signal: AbortSignal,
) => Promise<string>;

// The local file editor permits links inside the tree. A phone may not use them, even inside.
function verify(root: Root, path: string) {
  if (!path) return;
  validate(path);
  if (protectedFile(path) || clean(path) !== path) deny("desktop_only");
  let dir = root.dir;
  for (const name of path.split("/")) {
    dir = join(dir, name);
    const entry = metadata(dir);
    if (entry.isSymbolicLink() || (!entry.isDirectory() && (!entry.isFile() || entry.nlink !== 1n)))
      deny("desktop_only");
  }
  const resolved = relative(root.dir, locate(root, path));
  if (protectedFile(resolved) || resolved.replaceAll("\\", "/") !== path) deny("desktop_only");
}
export async function readProject(
  dir: string,
  call: Extract<RemoteCall, { type: "file" | "files" }>,
  signal: AbortSignal,
  render?: Picture,
): Promise<RemoteReply> {
  const root = { dir, id: metadata(dir) };
  const { path } = call;
  verify(root, path);
  if (call.type === "files") {
    const result = await list(root, path);
    verify(root, path);
    return {
      type: "files",
      truncated: result.truncated,
      items: result.items.flatMap(({ name, path, kind }) =>
        (kind === "dir" || kind === "file") && !protectedFile(path) && clean(path) === path
          ? [{ name, path, kind }]
          : [],
      ),
    };
  }
  const { bytes, size } = await readBytes(root, path);
  verify(root, path);
  signal.throwIfAborted();
  const data = content(bytes, size);
  if (data.kind === "text")
    return { type: "file", text: clean(data.text), truncated: data.truncated };
  const mime = remoteImageTypes.safeParse(data.mimeType);
  if (!mime.success || size > bytes.length) deny("desktop_only");
  if (render)
    return {
      type: "file",
      picture: { mimeType: "image/jpeg", data: await render({ bytes }, signal) },
    };
  if (!data.data) deny("too_large");
  return { type: "file", picture: { mimeType: mime.data, data: data.data } };
}

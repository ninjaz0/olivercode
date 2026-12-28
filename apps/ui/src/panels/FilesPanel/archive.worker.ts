import { serve } from "../../render/session.ts";
import { type Archive, archive, type Member } from "./archive.ts";
import { decode } from "./csv.ts";
export type EntryPreview = { member: Member } & (
  | { text: string }
  | { blob: Blob; kind: "image" | "pdf" }
);
export type ArchiveResult = Member[] | EntryPreview;
let zip: Archive | undefined;
serve(async (request: Blob | number): Promise<ArchiveResult> => {
  if (typeof request !== "number") {
    zip = await archive(request);
    return zip.entries;
  }
  const member = zip?.entries[request];
  if (!zip || !member || member.blocked || member.dir) throw new Error("unsupported");
  const name = member.name;
  if (/\.(png|jpe?g|jfif|bmp|tiff?|avif|gif|webp|pdf)$/i.test(name)) {
    const blob = new Blob([await zip.read(request, 16 * 1024 * 1024)]);
    return { member, kind: /\.pdf$/i.test(name) ? "pdf" : "image", blob };
  }
  if (!/\.(txt|md|log|xml|csv|tsv|json|html?|css|js|ts|py|yml|yaml|ini|toml|svg)$/i.test(name))
    throw new Error("unsupported");
  const { source } = decode(await zip.read(request, 512 * 1024));
  if (source.includes("\0")) throw new Error("unsupported");
  return { member, text: source };
});

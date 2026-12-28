import { parseMarkdown } from "./markdown.ts";
import { serve } from "./session.ts";

serve(async (file: Blob) => {
  if (file.size > 262144) throw new Error("limit");
  const data = new Uint8Array(await file.arrayBuffer());
  const utf16 =
    data[0] === 255 && data[1] === 254
      ? "utf-16le"
      : data[0] === 254 && data[1] === 255
        ? "utf-16be"
        : "utf-8";
  let text: string;
  try {
    text = new TextDecoder(utf16, { fatal: true }).decode(data);
  } catch {
    text = new TextDecoder("gb18030", { fatal: true }).decode(data);
  }
  return parseMarkdown(text);
});

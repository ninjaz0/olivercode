import type { Attachment } from "@olivercode/contracts";

const characters = 120_000;
const imageLimit = 10 * 1024 * 1024;

// Count Unicode code points without allocating an array for the whole request.
// The contract has already checked the Base64 alphabet and padding.
export function checkMessage(message: { text?: string; attachments?: Attachment[] }) {
  const { text, attachments } = message;
  if (text && text.length > characters) {
    let left = characters;
    for (const _ of text) if (--left < 0) throw new Error("message_too_long");
  }
  if (!attachments) return;
  if (attachments.length > 100) throw new Error("too_many_attachments");
  let total = 0;
  for (const attachment of attachments) {
    if (attachment.type !== "image") continue;
    const bytes = Buffer.byteLength(attachment.data, "base64");
    if (bytes > imageLimit) throw new Error("image_too_large");
    total += bytes;
    if (total > 8 * imageLimit) throw new Error("images_too_large");
  }
}

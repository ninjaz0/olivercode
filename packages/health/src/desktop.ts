// Native context menus copy one address, never a subject, body or a recipient list.
export function mailbox(link: string, selection = "") {
  try {
    const candidate = link || selection.trim();
    const value = /^mailto:/i.test(candidate)
      ? decodeURIComponent(candidate.slice(7).split(/[?#]/, 1)[0] ?? "")
      : !link
        ? candidate
        : "";
    return /^[^\s@,;:<>"?&#%\p{Cc}]+@[^\s@,;:<>"?&#%\p{Cc}]+\.[^\s@,;:<>"?&#%\p{Cc}]+$/u.test(value)
      ? value
      : undefined;
  } catch {
    return;
  }
}

// A 3×5 digit face. Drawing a BGRA bitmap avoids any dependence on
// fonts, a web page or a downloaded image in the Windows taskbar.
const glyphs = [
  "75557",
  "26227",
  "71747",
  "71717",
  "55711",
  "74717",
  "74757",
  "71111",
  "75757",
  "75717",
];
export function badgeBitmap(count: number) {
  const digits = String(Math.min(999, count));
  const bitmap = Buffer.alloc(32 * 32 * 4);
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      if (Math.hypot(x - 15.5, y - 15.5) > 16) continue;
      const scale = digits.length > 2 ? 2 : 3;
      const u = Math.floor((x - 16) / scale + (digits.length * 4 - 1) / 2);
      const v = Math.floor((y - 16) / scale + 2.5);
      const row = glyphs[Number(digits[Math.floor(u / 4)])]?.[v];
      const ink = row && u % 4 < 3 && Number(row) & (4 >> (u % 4));
      bitmap.set(ink ? [255, 255, 255, 255] : [49, 57, 219, 255], (y * 32 + x) * 4);
    }
  return bitmap;
}

export const dictionaries = "https://redirector.gvt1.com/edgedl/chrome/dict/";
export function dictionaryRequest(request: {
  url: string;
  method: string;
  webContentsId?: number;
}) {
  if (
    request.method !== "GET" ||
    (request.webContentsId !== undefined && request.webContentsId > 0)
  )
    return false;
  try {
    const url = new URL(request.url);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      /^(?:[a-z0-9-]+\.)+gvt1\.com$/.test(url.hostname) &&
      /^\/edgedl\/chrome\/dict\/en-us-[0-9-]+\.bdic$/i.test(url.pathname)
    );
  } catch {
    return false;
  }
}

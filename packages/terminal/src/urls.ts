import { createConnection, type Socket } from "node:net";

const local =
  /\b(https?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\])(?::([0-9]{1,5}))?(?=[/?#\s]|$)/gi;
export function addresses(text: string) {
  const found = new Set<string>();
  for (const m of text.matchAll(local)) {
    const protocol = m[1]?.toLowerCase();
    const port = Number(m[3] ?? (protocol === "https" ? 443 : 80));
    if (!port || port > 65535) continue;
    let host = m[2]?.toLowerCase();
    if (host === "0.0.0.0") host = "127.0.0.1";
    if (host === "[::]") host = "[::1]";
    found.add(new URL(`${protocol}://${host}:${port}`).href);
    if (found.size >= 8) break;
  }
  return [...found];
}

export class LocalPages {
  private urls = new Set<string>();
  private sockets = new Set<Socket>();
  private tail = "";
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private change: (urls: string[]) => void;
  constructor(change: (urls: string[]) => void) {
    this.change = change;
  }
  observe(data: string) {
    if (this.stopped) return;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strip already-filtered ANSI display sequences
    const plain = this.tail + data.replace(/\u001b(?:\[[\d;:?]*[@-~]|.)/g, "");
    this.tail = plain.slice(-100);
    for (const url of addresses(plain)) {
      this.urls.add(url);
      if (this.urls.size > 8) this.urls.delete(this.urls.values().next().value ?? "");
    }
    if (this.urls.size && !this.timer) this.schedule(180);
  }
  private schedule(delay: number) {
    this.timer = setTimeout(() => void this.check(), delay);
    this.timer.unref();
  }
  private async check() {
    const live = await Promise.all(
      [...this.urls].map(async (url) => {
        const { hostname, port, protocol } = new URL(url);
        const hosts =
          hostname === "localhost"
            ? ["127.0.0.1", "::1"]
            : [hostname === "[::1]" ? "::1" : "127.0.0.1"];
        for (const host of hosts) {
          if (this.stopped) break;
          if (await this.accepts(host, Number(port || (protocol === "https:" ? 443 : 80))))
            return url;
        }
        return "";
      }),
    );
    if (this.stopped) return;
    this.change(live.filter(Boolean));
    this.schedule(3000);
  }
  private accepts(host: string, port: number) {
    return new Promise<boolean>((resolve) => {
      const socket = createConnection({ host, port });
      this.sockets.add(socket);
      const finish = (ok: boolean) => {
        this.sockets.delete(socket);
        socket.destroy();
        resolve(ok);
      };
      socket.setTimeout(700);
      socket.once("connect", () => finish(true));
      socket.once("timeout", () => finish(false));
      socket.once("error", () => finish(false));
      socket.once("close", () => resolve(false));
    });
  }
  close() {
    this.stopped = true;
    clearTimeout(this.timer);
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
  }
}

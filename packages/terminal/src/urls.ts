import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import type { LocalService } from "@olivercode/contracts";
import { preview } from "./actions.ts";
import { belongs, type Inventory, listeners } from "./listeners.ts";

const local =
  /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d{1,5})?(?:[/?#][^\s<>"'`，。；、（）]*)?(?=[\s<>"'`，。；、（）]|$)/gi;
export function addresses(text: string) {
  const found = new Set<string>();
  for (const m of text.matchAll(local)) {
    if (m[0].length > 2048) continue;
    const raw = m[0].replace("://0.0.0.0", "://127.0.0.1").replace("://[::]", "://[::1]");
    const url = preview(raw);
    if (url) found.add(url);
    if (found.size >= 8) break;
  }
  return [...found];
}

type Launch = { pid: number; action?: boolean; url?: string };
type Found = { service: LocalService; owner?: string };
export function discover(output: string[], launch: Launch, { parents, listeners }: Inventory) {
  const found: Found[] = [];
  const seen = new Set<string>();
  const ours = (pid: number) => belongs(pid, launch.pid, parents);
  function record(port: number, url?: string, family?: number) {
    const matches = listeners.filter((r) => r.port === port && (!family || r.family === family));
    const owned = !!matches.length && matches.every((r) => ours(r.pid));
    const source = !url ? "listener" : url === launch.url ? "action" : "output";
    const owner =
      launch.action && owned
        ? JSON.stringify([port, url, matches.map((r) => [r.family, r.pid]).sort()])
        : undefined;
    found.push({
      service: { port, url, source, state: matches.length ? "listening" : "unconfirmed", owned },
      owner,
    });
    for (const m of matches) seen.add(`${m.family}/${port}`);
  }
  for (const url of new Set([launch.url, ...output])) {
    if (!url) continue;
    const { hostname, port, protocol } = new URL(url);
    record(
      Number(port || (protocol === "https:" ? 443 : 80)),
      url,
      hostname === "localhost" ? undefined : hostname === "[::1]" ? 6 : 4,
    );
  }
  for (const row of listeners) {
    if (found.length >= 24) break;
    if (!seen.has(`${row.family}/${row.port}`) && ours(row.pid))
      record(row.port, undefined, row.family);
  }
  return found;
}

export class LocalPages {
  private urls = new Set<string>();
  private tail = "";
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private change: (urls: string[], services: LocalService[]) => void;
  private launch: Launch;
  private stops = new Map<string, string>();
  private active = performance.now();
  private slow = false;
  constructor(change: LocalPages["change"], launch: Launch = { pid: 0 }) {
    this.change = change;
    this.launch = launch;
    if (launch.pid) this.schedule(600);
  }
  observe(data: string) {
    if (this.stopped) return;
    const plain = this.tail + (data.includes("\x1b") ? stripVTControlCharacters(data) : data);
    const end = Math.max(plain.lastIndexOf("\n"), plain.lastIndexOf("\r"));
    this.tail = plain.slice(Math.max(end + 1, plain.length - 4096));
    if (end >= 0) {
      for (const url of addresses(plain.slice(0, end))) {
        this.urls.add(url);
        if (this.urls.size > 8) this.urls.delete(this.urls.values().next().value ?? "");
      }
    }
    this.active = performance.now();
    if (!this.timer ? !this.launch.pid : this.slow) this.schedule(this.timer ? 600 : 180);
  }
  // A quiet terminal rarely opens a port. Look again soon after it prints something.
  private schedule(delay: number) {
    clearTimeout(this.timer);
    this.slow = delay > 3000;
    this.timer = setTimeout(() => void this.check(), delay);
    this.timer.unref();
  }
  private async scan(fresh = false) {
    const table = await listeners(fresh);
    return discover([...this.urls, ...addresses(this.tail)].slice(-8), this.launch, table);
  }
  private async check() {
    if (this.stopped) return;
    const found = await this.scan();
    if (this.stopped) return;
    const next = new Map<string, string>();
    const urls: string[] = [];
    for (const { service, owner } of found) {
      if (service.url && service.state === "listening") urls.push(service.url);
      if (!owner) continue;
      service.stopId = this.stops.get(owner) ?? randomUUID();
      next.set(owner, service.stopId);
    }
    this.stops = next;
    this.change(
      urls,
      found.map((r) => r.service),
    );
    this.schedule(performance.now() - this.active < 20_000 ? 3000 : 15_000);
  }
  async canStop(id: string) {
    if (this.stopped || !this.launch.action) return false;
    const fresh = await this.scan(true);
    return !this.stopped && fresh.some(({ owner }) => owner && this.stops.get(owner) === id);
  }
  close() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.stops.clear();
  }
}

import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const prefix = "olivercode-secret-";
const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

// A program can only use a secret it can read. The value waits in a private file outside
// the project, its backups and the conversation, and goes away with the turn that asked.
export class SecretFiles {
  private readonly dirs = new Set<string>();
  constructor() {
    // Folders of this app that a crash or power cut left behind.
    try {
      for (const name of readdirSync(tmpdir())) {
        const pid = Number(new RegExp(`^${prefix}(\\d+)-`).exec(name)?.[1]);
        const path = join(tmpdir(), name);
        if (!pid || running(pid)) continue;
        if (process.getuid && statSync(path).uid !== process.getuid()) continue;
        rmSync(path, { recursive: true, force: true });
      }
    } catch {
      /* Another user's folder, or one already gone. */
    }
  }
  write(bytes: Uint8Array) {
    const dir = mkdtempSync(join(tmpdir(), `${prefix}${process.pid}-`));
    this.dirs.add(dir);
    const file = join(dir, randomUUID());
    try {
      writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
    } catch (error) {
      this.remove(dir);
      throw error;
    }
    return { file, remove: () => this.remove(dir) };
  }
  private remove(dir: string) {
    if (!this.dirs.has(dir)) return;
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      this.dirs.delete(dir);
    } catch {
      /* A program still has it open on Windows. close() or the next start tries again. */
    }
  }
  close() {
    for (const dir of [...this.dirs]) this.remove(dir);
  }
}

import { type EngineEvent, ServiceError, type Task } from "@olivercode/contracts";
import { app, powerMonitor, powerSaveBlocker, safeStorage, session } from "electron";
import { runtime } from "../../desktop/src/config.ts";
import { Host } from "../../desktop/src/host.ts";
import { readRealAI } from "../../desktop/src/modes.ts";
import { networkService } from "../../desktop/src/network/index.ts";
import type { LocalLog } from "../../desktop/src/storage.ts";
import { createVault } from "../../desktop/src/vault.ts";
import { readPolicy } from "./policy.ts";
import { serviceEnvironment } from "./service.ts";

export async function background(root: string, code: string, log: LocalLog) {
  app.dock?.hide();
  let closing = false;
  let host: Host | undefined;
  let network: Awaited<ReturnType<typeof networkService>> | undefined;
  let blocker: number | undefined;
  const working = new Set<string>();
  let keep = false;
  const update = (task: Task) => {
    if (task.state === "queued" || task.state === "running") working.add(task.taskId);
    else working.delete(task.taskId);
  };
  function power() {
    if (!closing && keep && working.size) {
      blocker ??= powerSaveBlocker.start("prevent-app-suspension");
    } else if (blocker !== undefined) {
      powerSaveBlocker.stop(blocker);
      blocker = undefined;
    }
  }
  async function finish(code = 0) {
    if (closing) return;
    closing = true;
    power();
    await host?.close().catch(() => {
      code = 1;
    });
    await network?.close().catch(() => {
      code = 1;
    });
    await log.write(code ? "engine_failed" : "stop");
    app.exit(code);
  }
  const stop = () => void finish();
  app.on("before-quit", (event) => {
    event.preventDefault();
    stop();
  });
  app.on("window-all-closed", () => {});
  powerMonitor.on("shutdown", (...args: unknown[]) => {
    (args[0] as { preventDefault?(): void } | undefined)?.preventDefault?.();
    stop();
  });
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  try {
    await log.write("start");
    const organization = await readPolicy();
    Object.assign(process.env, await serviceEnvironment(root));
    const config = runtime(root, code, app.isPackaged, app.isPackaged && (await readRealAI(root)));
    network = await networkService(
      root,
      createVault(root, safeStorage),
      (url) => session.defaultSession.resolveProxy(url),
      process.env,
      (state) => host?.setNetwork(state),
    ).catch(() => undefined);
    if (closing) {
      await network?.close();
      return;
    }
    host = new Host(
      { ...config, organization, network: network?.defaults() },
      {
        background: true,
        ready({ settings, tasks }) {
          keep = settings.keepAwake;
          for (const task of tasks) update(task);
          power();
          void log.write("engine_ready");
        },
        push({ service, event }) {
          if (service === "engine") {
            const e = event as EngineEvent;
            if (e.type === "task") update(e.task);
            if (e.type === "task_deleted") working.delete(e.taskId);
          } else if (service === "settings")
            keep = (event as { settings: { keepAwake: boolean } }).settings.keepAwake;
          power();
        },
        reset() {},
        exit: (code) => void log.engineExit(code),
        crashed: () => void finish(1),
      },
    );
    const report = () =>
      host?.power({
        battery: powerMonitor.isOnBatteryPower(),
        locked: powerMonitor.getSystemIdleState(60) === "locked",
      });
    powerMonitor.on("lock-screen", report);
    powerMonitor.on("unlock-screen", report);
    powerMonitor.on("on-ac", report);
    powerMonitor.on("on-battery", report);
    await host.start();
    report();
  } catch (error) {
    await finish(error instanceof ServiceError && error.code === "engine_in_use" ? 0 : 1);
  }
}

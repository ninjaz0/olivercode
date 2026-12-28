import { dirname, join } from "node:path";
import { files, modelStore, silero } from "./model.ts";
import { type Options, service } from "./service.ts";

export const supported = (platform: string, arch: string) =>
  (platform === "win32" || platform === "darwin") && (arch === "x64" || arch === "arm64");

export function createSpeech(options: Options) {
  return service(options, supported(process.platform, process.arch), (dir, publish) =>
    modelStore(dir, publish, files, join(dirname(options.worker), silero.name)),
  );
}

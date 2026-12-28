import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { supported } from "@olivercode/speech";
import { catalog, modelInfo, silero } from "../../../packages/speech/src/model.ts";

const fromSpeech = createRequire(
  join(import.meta.dirname, "../../../packages/speech/package.json"),
);
const runtime = "sherpa-onnx-node";
const native = `sherpa-onnx-${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
const version = "2.0.4";

export async function copySpeech(out: string) {
  if (!supported(process.platform, process.arch)) return;
  const cache = join(import.meta.dirname, "../../../release/.cache/speech");
  await mkdir(cache, { recursive: true });
  const saved = join(cache, silero.sha256);
  const valid = (data: Buffer) =>
    data.length === silero.bytes &&
    createHash("sha256").update(data).digest("hex") === silero.sha256;
  let bytes = await readFile(saved).catch(() => undefined);
  if (!bytes || !valid(bytes)) {
    const response = await fetch(silero.url, {
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error("无法获取人声检测模型。");
    bytes = Buffer.from(await response.arrayBuffer());
    if (!valid(bytes)) throw new Error("人声检测模型 SHA-256 不匹配。");
    const tmp = join(cache, `${silero.sha256}.${process.pid}.part`);
    await writeFile(tmp, bytes, { flag: "wx" });
    await rename(tmp, saved);
  }
  await writeFile(join(out, silero.name), bytes);
  const api = fromSpeech.resolve(`${runtime}/package.json`);
  for (const name of [runtime, native]) {
    const manifest = createRequire(api).resolve(`${name}/package.json`);
    const pkg = JSON.parse(await readFile(manifest, "utf8"));
    if (pkg.version !== version || pkg.license !== "Apache-2.0")
      throw new Error("请核对语音依赖版本和许可。");
    await cp(dirname(manifest), join(out, "node_modules", name), {
      recursive: true,
      filter: (file) => !file.endsWith("node_modules"),
    });
  }
}

const notices = [
  [
    "sherpa-onnx.LICENSE",
    "k2-fsa/sherpa-onnx/v2.0.4/LICENSE",
    "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
  ],
  [
    "onnxruntime.LICENSE",
    "microsoft/onnxruntime/v1.28.2/LICENSE",
    "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c",
  ],
  [
    "ThirdPartyNotices.txt",
    "microsoft/onnxruntime/v1.28.2/ThirdPartyNotices.txt",
    "0e07b95f3a8d6230037707c5c4a2b554d12c4cb67369669ac255635528ffcee2",
  ],
  [
    "Silero.LICENSE",
    "snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/LICENSE",
    "2e63e9a38b6e8fc0c7bc37ce174caca1862870856c6daf5697cfb785e925520b",
  ],
  [
    "SenseVoiceSmall.md",
    "QwenAudio/SenseVoice/58bdc28d09728044675b405791e5188e28a0213c/MODEL_LICENSE.md",
    "43e61671aac902b3b60ca4f86f66c0e2b682f1326140ff3a7a7f602b184d8f91",
  ],
] as const;

// Shared build machines are often turned away for a moment. The digest is checked anyway.
async function notice(name: string, path: string) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`https://raw.githubusercontent.com/${path}`, {
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    }).catch(() => undefined);
    const data = res?.ok ? await res.arrayBuffer().catch(() => undefined) : undefined;
    if (data) return Buffer.from(data);
    if (attempt === 4) throw new Error(`无法获取许可 ${name} ${res?.status ?? ""}`);
    await setTimeout(attempt * 3000);
  }
}
export async function speechLicenses(stage: string, cache: string, app: string) {
  const out = join(app, "licenses", "speech");
  await mkdir(out, { recursive: true });
  await mkdir(cache, { recursive: true });
  // Upstream binary packages declare the license but omit its text. Fetch
  // pinned notices only during packaging, never on a user's first launch.
  for (const [name, path, hash] of notices) {
    const saved = join(cache, hash);
    let data = await readFile(saved).catch(() => undefined);
    const matches = (bytes: Uint8Array) =>
      createHash("sha256").update(bytes).digest("hex") === hash;
    if (!data || !matches(data)) {
      data = await notice(name, path);
      if (!matches(data)) throw new Error(`许可摘要不符 ${name}`);
      const tmp = join(stage, hash);
      await writeFile(tmp, data, { flag: "wx" });
      await rename(tmp, saved);
    }
    await writeFile(join(out, name), data);
  }
  const pinyin = dirname(fromSpeech.resolve("pinyin-pro/package.json"));
  await copyFile(join(pinyin, "LICENSE"), join(out, "pinyin-pro.LICENSE"));
  await writeFile(
    join(out, "SOURCE.txt"),
    [
      `The next-gen Kaldi team · ${runtime} + ${native} ${version} · Apache-2.0`,
      "https://github.com/k2-fsa/sherpa-onnx/tree/v2.0.4",
      "Microsoft ONNX Runtime 1.28.2 · MIT",
      "pinyin-pro 3.29.5 · MIT · https://github.com/zh-lx/pinyin-pro",
      "以上 npm 包没有安装脚本。SenseVoiceSmall（INT8、FP32）与 MeloTTS 由用户选择下载，人声检测模型随软件提供。",
      `${modelInfo.name} · ${modelInfo.author} · ${modelInfo.original}`,
      `ONNX 转换 · ${modelInfo.converter} · ${modelInfo.source}`,
      `${modelInfo.license.name} · ${modelInfo.license.url}`,
      "第 3 条关于参考和学习的措辞见作者说明。第 6 条规定修订自动生效。",
      `Silero VAD · MIT · ${modelInfo.vad.license}`,
      `${silero.url} SHA-256 ${silero.sha256}`,
      "MeloTTS · MyShell.ai 2024 · MIT · https://huggingface.co/myshell-ai/MeloTTS-Chinese",
      ...new Set(
        Object.values(catalog)
          .flat()
          .flatMap((f) => f.sources.map((s) => `${s.url} SHA-256 ${f.sha256}`)),
      ),
      "",
    ].join("\n"),
  );
}

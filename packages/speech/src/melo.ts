import type { SpeechModel } from "@olivercode/contracts";
import type { Source } from "./download.ts";

export const origin = "https://huggingface.co/csukuangfj/vits-melo-tts-zh_en";
export const version = "a0d5c6a264c0ef92d70d8661d8cc502d79627cd6";
export const meloFiles = (
  [
    [
      "model.int8.onnx",
      53517430,
      "f085f5079e05f039b800aeb542f5253c26a303211b0c6465d0d9387977855a63",
    ],
    ["tokens.txt", 655, "d18664a7e12bd7ea1022ddaf951e534e136815016c5a809d6b64156bffb4369d"],
    ["lexicon.txt", 6837671, "7236884b02435ac5d10cf69b4be40a61b45aa676b5300f0e412f185748fee528"],
    ["number.fst", 64482, "743f402181fcfebf76cc2f0546b71fa26476e626fbe4e460fb7b4c3a7a8bd5bd"],
    ["LICENSE", 1053, "88a50e5a02bbc2a5c2f084dc19da751aa97b1690f5fda76cd8005c8634d1ca70"],
  ] as const
).map(([name, bytes, sha256]) => ({
  name,
  bytes,
  sha256,
  sources: [{ provider: "huggingface", url: `${origin}/resolve/${version}/${name}` }] as Source[],
}));
export const meloInfo: Partial<SpeechModel> = {
  name: "MeloTTS 中文 / 英语 INT8",
  source: origin,
  author: "MyShell.ai",
  original: "https://huggingface.co/myshell-ai/MeloTTS-Chinese",
  converter: "sherpa-onnx / csukuangfj",
  license: { name: "MIT", url: `${origin}/blob/${version}/LICENSE` },
  vad: undefined,
  provider: "huggingface",
};

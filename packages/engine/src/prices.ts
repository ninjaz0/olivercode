// Checked 2026-12-28. USD per million text tokens. Fast columns below are
// multiples of the Standard rate. When reported, cache writes use the short retention list price.
export const priceSources = {
  codex: "https://developers.openai.com/api/docs/pricing.md",
  codex53: "https://developers.openai.com/api/docs/models/gpt-5.3-codex",
  claude: "https://platform.claude.com/docs/en/about-claude/pricing",
  exchange:
    "https://www.chinamoney.com.cn/chinese/ccprnoticecontent/index.html?searchDate=2026-12-25",
};
export const prices = { asOf: "2026-12-28", cnyPerUsd: 6.7004, exchangeDate: "2026-12-25" };

type Rates = [input: number, output: number, read?: number, write?: number];
interface Model {
  name: string;
  standard: Rates;
  long?: Rates;
  fast?: number;
  ultrafast?: number;
  shortFastOnly?: boolean;
}
const codex = new Map<string, Model>([
  [
    "gpt-6.3-astra",
    { name: "GPT-6.3 Astra", fast: 2, standard: [8, 40, 0.4, 10], long: [16, 60, 0.8, 20] },
  ],
  [
    "gpt-6.2-astra",
    {
      name: "GPT-6.2 Astra",
      fast: 2,
      ultrafast: 3,
      standard: [8, 40, 0.4, 10],
      long: [16, 60, 0.8, 20],
    },
  ],
  [
    "gpt-6.2-sol",
    {
      name: "GPT-6.2 Sol",
      fast: 2,
      ultrafast: 3,
      standard: [2, 10, 0.1, 2.5],
      long: [4, 15, 0.2, 5],
    },
  ],
  [
    "gpt-6.1-sol",
    {
      name: "GPT-6.1 Sol",
      fast: 2,
      ultrafast: 6,
      standard: [2, 10, 0.1, 2.5],
      long: [4, 15, 0.2, 5],
    },
  ],
  [
    "gpt-6.1-terra",
    { name: "GPT-6.1 Terra", fast: 2, standard: [1, 5, 0.05, 1.25], long: [2, 7.5, 0.1, 2.5] },
  ],
  [
    "gpt-6-astra",
    {
      name: "GPT-6 Astra",
      fast: 2,
      ultrafast: 6,
      standard: [10, 50, 1, 12.5],
      long: [20, 75, 2, 25],
    },
  ],
  ["gpt-6-sol", { name: "GPT-6 Sol", fast: 2, standard: [2, 10, 0.2, 2.5], long: [4, 15, 0.4, 5] }],
  [
    "gpt-6-luna",
    {
      name: "GPT-6 Luna",
      fast: 2,
      standard: [0.1, 0.5, 0.01, 0.125],
      long: [0.2, 0.75, 0.02, 0.25],
    },
  ],
  [
    "gpt-5.6-sol",
    { name: "GPT-5.6 Sol", fast: 2, standard: [5, 30, 0.5, 6.25], long: [10, 45, 1, 12.5] },
  ],
  [
    "gpt-5.6-terra",
    { name: "GPT-5.6 Terra", fast: 2, standard: [2, 12, 0.2, 2.5], long: [4, 18, 0.4, 5] },
  ],
  [
    "gpt-5.6-luna",
    {
      name: "GPT-5.6 Luna",
      fast: 2,
      standard: [0.2, 1.2, 0.02, 0.25],
      long: [0.4, 1.8, 0.04, 0.5],
    },
  ],
  [
    "gpt-5.5",
    { name: "GPT-5.5", fast: 2.5, shortFastOnly: true, standard: [5, 30, 0.5], long: [10, 45, 1] },
  ],
  [
    "gpt-5.4",
    {
      name: "GPT-5.4",
      fast: 2,
      shortFastOnly: true,
      standard: [2.5, 15, 0.25],
      long: [5, 22.5, 0.5],
    },
  ],
  ["gpt-5.5-pro", { name: "GPT-5.5 Pro", standard: [30, 180], long: [60, 270] }],
  ["gpt-5.4-pro", { name: "GPT-5.4 Pro", standard: [30, 180], long: [60, 270] }],
  ["gpt-5.2-pro", { name: "GPT-5.2 Pro", standard: [21, 168] }],
  ["gpt-5.4-mini", { name: "GPT-5.4 mini", fast: 2, standard: [0.75, 4.5, 0.075] }],
  ["gpt-5.4-nano", { name: "GPT-5.4 nano", standard: [0.2, 1.25, 0.02] }],
  ["gpt-5.3-codex", { name: "GPT-5.3 Codex", standard: [1.75, 14, 0.175] }],
  ["gpt-5.2", { name: "GPT-5.2", fast: 2, standard: [1.75, 14, 0.175] }],
  ["gpt-5.1", { name: "GPT-5.1", fast: 2, standard: [1.25, 10, 0.125] }],
]);
const claude = new Map<string, Model>([
  ["claude-fable-5-2", { name: "Fable 5.2", fast: 2, standard: [8, 40, 0.2, 10] }],
  ["claude-opus-5-6", { name: "Opus 5.6", fast: 2, standard: [4, 20, 0.2, 5] }],
  ["claude-opus-5-5", { name: "Opus 5.5", fast: 2, standard: [4, 20, 0.2, 5] }],
  ["claude-opus-5", { name: "Opus 5", fast: 2, standard: [5, 25, 0.5, 6.25] }],
  ["claude-opus-4-8", { name: "Opus 4.8", standard: [5, 25, 0.5, 6.25] }],
  ["claude-opus-4-7", { name: "Opus 4.7", standard: [5, 25, 0.5, 6.25] }],
  ["claude-opus-4-6", { name: "Opus 4.6", standard: [5, 25, 0.5, 6.25] }],
  ["claude-sonnet-5-6", { name: "Sonnet 5.6", standard: [2, 10, 0.1, 2.5] }],
  ["claude-sonnet-5-5", { name: "Sonnet 5.5", standard: [2, 10, 0.1, 2.5] }],
  ["claude-sonnet-5", { name: "Sonnet 5", standard: [2, 10, 0.2, 2.5] }],
  ["claude-sonnet-4-6", { name: "Sonnet 4.6", standard: [3, 15, 0.3, 3.75] }],
  [
    "claude-haiku-5-5",
    { name: "Haiku 5.5", standard: [0.1, 0.5, 0.01, 0.125], long: [0.5, 2.5, 0.05, 0.625] },
  ],
  ["claude-haiku-4-5-20251001", { name: "Haiku 4.5", standard: [1, 5, 0.1, 1.25] }],
]);

export function modelPrice(agent: string, model?: string, override?: Rates): Model | undefined {
  if (model && override) return { name: model, standard: override, fast: 1, ultrafast: 1 };
  if (model)
    return (agent === "codex" ? codex : agent === "claude" ? claude : undefined)?.get(model);
}

// A large turn can consist entirely of short calls. Classify before grouping.
export function priceBand(agent: string, input: number | undefined, single: boolean) {
  if (input === undefined) return "unknown";
  if (input <= (agent === "claude" ? 100_000 : 272_000)) return "short";
  return single ? "long" : "unknown";
}

export function quote(
  model: Model | undefined,
  band: string,
  input: number,
  cached: number,
  output: number,
  written: number | undefined,
  speed = "standard",
) {
  if (!model || (model.shortFastOnly && speed === "fast" && band === "long")) return;
  const multiplier = speed === "ultrafast" ? model.ultrafast : speed === "fast" ? model.fast : 1;
  if (!multiplier) return;
  const [base, out, read, write] = band === "long" && model.long ? model.long : model.standard;
  if ((cached && read === undefined) || (written && write === undefined)) return;
  // If a write premium is possible, the ordinary share of the input is
  // unknowable without a write count. Fully cached input has no such share.
  if (written === undefined && write !== undefined && input > cached) return;
  const normal = input - cached - (written ?? 0);
  return {
    cost:
      ((normal * base + cached * (read ?? 0) + (written ?? 0) * (write ?? 0) + output * out) /
        1e6) *
      multiplier,
    saved: read === undefined ? undefined : (cached * (base - read) * multiplier) / 1e6,
  };
}

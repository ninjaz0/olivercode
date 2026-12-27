import type { Answer, Approval, Question } from "@olivercode/contracts";

export function primaryOption(approval: Approval) {
  return approval.options.find(
    (o) => o.kind === (approval.detailsMissing ? "reject_once" : "allow_once"),
  );
}
// Explicitly show direction controls and control characters that could disguise a path or command.
export function visible(text: string) {
  return text
    .replaceAll("\r\n", "\n")
    .replace(/[\p{Cc}\p{Cf}]/gu, (c) =>
      c === "\n" || c === "\t" ? c : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
}
type Choice = { value: string; title: string; description?: string };
export interface Field {
  name: string;
  label: string;
  description?: string;
  required: boolean;
  type: "string" | "integer" | "number" | "boolean" | "array";
  choices?: Choice[];
  format?: string;
  pattern?: string;
  min?: number;
  max?: number;
  initial?: Answer[string];
}
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
function options(source: Record<string, unknown>) {
  const items = source.enum ?? source.oneOf ?? source.anyOf;
  if (items == null) return;
  if (!Array.isArray(items)) return [];
  const names = source.enumNames;
  return items.flatMap<Choice>((item, index) => {
    if (typeof item === "string")
      return [{ value: item, title: Array.isArray(names) ? (str(names[index]) ?? item) : item }];
    if (!record(item) || typeof item.const !== "string") return [];
    return [
      {
        value: item.const,
        title: str(item.title) ?? item.const,
        description: str(item.description),
      },
    ];
  });
}
export function fields(schema: Question["schema"]): Field[] | undefined {
  if (schema.type != null && schema.type !== "object") return;
  const props = schema.properties ?? {};
  if (!record(props)) return;
  const required = Array.isArray(schema.required) ? schema.required : [];
  if (required.some((k) => typeof k !== "string" || !Object.hasOwn(props, k))) return;
  const result: Field[] = [];
  for (const [name, item] of Object.entries(props)) {
    if (!record(item)) return;
    const type = item.type;
    if (
      type !== "string" &&
      type !== "integer" &&
      type !== "number" &&
      type !== "boolean" &&
      type !== "array"
    )
      return;
    const choices = options(type === "array" && record(item.items) ? item.items : item);
    if ((type === "array" && !choices) || choices?.length === 0) return;
    const initial = item.default;
    result.push({
      name,
      type,
      choices,
      label: str(item.title) ?? name,
      description: str(item.description),
      required: required.includes(name),
      min: num(
        type === "array" ? item.minItems : type === "string" ? item.minLength : item.minimum,
      ),
      max: num(
        type === "array" ? item.maxItems : type === "string" ? item.maxLength : item.maximum,
      ),
      pattern: str(item.pattern),
      format: str(item.format),
      initial:
        typeof initial === "string" ||
        typeof initial === "boolean" ||
        typeof initial === "number" ||
        (Array.isArray(initial) && initial.every((v) => typeof v === "string"))
          ? initial
          : undefined,
    });
  }
  return result;
}
export function initialValues(inputs: Field[]): Answer {
  return Object.fromEntries(
    inputs.flatMap((f) => (f.initial === undefined ? [] : [[f.name, f.initial]])),
  );
}
export function validate(
  inputs: Field[],
  values: Answer,
): { answer: Answer } | { invalid: string } {
  const result = new Map<string, Answer[string]>();
  for (const f of inputs) {
    const v = Object.hasOwn(values, f.name) ? values[f.name] : undefined;
    const invalid = { invalid: f.name };
    if (v === undefined || (v === "" && !f.choices)) {
      if (f.required) return invalid;
      continue;
    }
    const within = (n: number) =>
      (f.min === undefined || n >= f.min) && (f.max === undefined || n <= f.max);
    const allowed = (s: string) => !f.choices || f.choices.some((c) => c.value === s);
    if (f.type === "array") {
      if (
        !Array.isArray(v) ||
        !v.every(allowed) ||
        !within(v.length) ||
        new Set(v).size !== v.length
      )
        return invalid;
      result.set(f.name, v);
    } else if (f.type === "boolean") {
      if (typeof v !== "boolean") return invalid;
      result.set(f.name, v);
    } else if (f.type === "string") {
      if (typeof v !== "string" || !allowed(v) || !within(Array.from(v).length)) return invalid;
      if (
        f.format === "date-time" &&
        (!/^\d{4}-\d\d-\d\dT\d\d:\d\d.*(?:Z|[+-]\d\d:\d\d)$/.test(v) || Number.isNaN(Date.parse(v)))
      )
        return invalid;
      result.set(f.name, v);
    } else {
      if (typeof v !== "number" && (typeof v !== "string" || !v.trim())) return invalid;
      const n = Number(v);
      if (!Number.isFinite(n) || !within(n) || (f.type === "integer" && !Number.isSafeInteger(n)))
        return invalid;
      result.set(f.name, n);
    }
  }
  return { answer: Object.fromEntries(result) };
}
// Only a single, unambiguous field can be answered from the conversation input.
export function textAnswer(q: Question, text: string) {
  const inputs = fields(q.schema);
  const f = inputs?.[0];
  if (inputs?.length !== 1 || f?.type !== "string" || f.pattern || f.format) return;
  const matching = f.choices?.filter((c) => c.value === text || c.title === text);
  if (matching && matching.length !== 1) return;
  const result = validate(inputs, { [f.name]: matching?.[0]?.value ?? text });
  if ("answer" in result) return result.answer;
}

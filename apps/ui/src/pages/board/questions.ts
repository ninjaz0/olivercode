import type { Answer, Question } from "@olivercode/contracts";

type Field = {
  key: string;
  label: string;
  hint?: string;
  required: boolean;
  type: "boolean" | "string" | "integer" | "number" | "array";
  choices?: string[];
  min?: number;
  max?: number;
};
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function choices(value: unknown) {
  if (!object(value)) return;
  if (
    Array.isArray(value.enum) &&
    value.enum.length &&
    value.enum.every((v) => typeof v === "string")
  )
    return value.enum as string[];
}

export function fieldsOf(schema: Question["schema"]): Field[] | undefined {
  if (schema.type !== "object" || !object(schema.properties)) return;
  const required = Array.isArray(schema.required) ? schema.required : [];
  const fields: Field[] = [];
  for (const [key, p] of Object.entries(schema.properties)) {
    if (!object(p)) return;
    const type = p.type;
    if (
      type !== "string" &&
      type !== "number" &&
      type !== "integer" &&
      type !== "boolean" &&
      type !== "array"
    )
      return;
    const options = choices(type === "array" ? p.items : p);
    if (type === "array" && !options) return;
    if (p.oneOf || p.anyOf || p.pattern || (p.enum && !options)) return;
    const min = type === "array" ? p.minItems : type === "string" ? p.minLength : p.minimum;
    const max = type === "array" ? p.maxItems : type === "string" ? p.maxLength : p.maximum;
    fields.push({
      key,
      type,
      label: typeof p.title === "string" ? p.title : key,
      required: required.includes(key),
      hint: typeof p.description === "string" ? p.description : undefined,
      choices: options,
      min: typeof min === "number" ? min : undefined,
      max: typeof max === "number" ? max : undefined,
    });
  }
  if (!fields.length || required.some((key) => !fields.some((f) => f.key === key))) return;
  return fields;
}

export function answerOf(
  fields: Field[],
  values: ReadonlyMap<string, string | string[]>,
): Answer | undefined {
  const entries: [string, Answer[string]][] = [];
  for (const field of fields) {
    const { key, type, choices, min, max } = field;
    const value = values.get(key);
    if (value === undefined || value.length === 0) {
      if (field.required) return;
      continue;
    }
    let result: Answer[string];
    if (type === "array") {
      if (!Array.isArray(value) || !value.every((v) => choices?.includes(v))) return;
      result = value;
    } else {
      if (typeof value !== "string" || !value.trim() || (choices && !choices.includes(value)))
        return;
      if (type === "boolean") {
        if (value !== "true" && value !== "false") return;
        result = value === "true";
      } else if (type === "string") result = value;
      else {
        result = Number(value);
        if (!Number.isFinite(result) || (type === "integer" && !Number.isInteger(result))) return;
      }
    }
    const size =
      typeof result === "number" ? result : typeof result === "boolean" ? 0 : [...result].length;
    if ((min !== undefined && size < min) || (max !== undefined && size > max)) return;
    entries.push([key, result]);
  }
  return Object.fromEntries(entries);
}

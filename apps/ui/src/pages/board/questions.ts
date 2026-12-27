import type { Answer, Question } from "@olivercode/contracts";
import { type Field, fields, validate } from "../task/schema.ts";

export function fieldsOf(schema: Question["schema"]) {
  const inputs = fields(schema);
  if (!inputs?.length) return;
  for (const f of inputs) {
    if (f.pattern) return;
    if (!f.choices) continue;
    if (f.type !== "array" && f.type !== "string") return;
    const values = f.choices.map((c) => c.value);
    if (new Set(values).size !== values.length || values.some((v) => !v.trim())) return;
  }
  return inputs;
}

export type Values = Map<string, string | string[]>;
export function formValues(inputs: Field[]): Values {
  const values: Values = new Map();
  for (const { name, initial } of inputs) {
    if (initial !== undefined) values.set(name, Array.isArray(initial) ? initial : String(initial));
  }
  return values;
}

// The board uses a three-state select for booleans. Convert the input values
// before applying the same schema validation as the task page.
export function answerOf(inputs: Field[], values: Readonly<Values>): Answer | undefined {
  const data = new Map<string, Answer[string]>();
  for (const { name, type, required } of inputs) {
    const value = values.get(name);
    if (value === undefined || !value.length) {
      if (required) return;
      continue;
    }
    if (typeof value === "string" && !value.trim()) return;
    if (type === "boolean") {
      if (value !== "true" && value !== "false") return;
      data.set(name, value === "true");
    } else data.set(name, value);
  }
  const result = validate(inputs, Object.fromEntries(data));
  if ("answer" in result) return result.answer;
}

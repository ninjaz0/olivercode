// Only for display. Commands always use the exact path from the engine.
export function visibleText(value: string) {
  return value.replace(/[\p{Bidi_Control}\u2028\u2029\uFEFF]/gu, code);
}
export function visiblePath(value: string) {
  return visibleText(value).replace(/\p{Cc}/gu, code);
}
function code(char: string) {
  return `⟦U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}⟧`;
}

export type Side = "before" | "after";
export interface CommentLine {
  side: Side;
  number: number;
  text: string;
}
export interface DiffSource {
  path: string;
  before?: string;
  after?: string;
  layout: "unified" | "split";
  ignoreWhitespace?: boolean;
  tail?: number;
  search?: string;
}
export interface WindowOptions {
  expanded?: number[];
  page?: number;
  anchor?: number;
  pieces?: Record<string, number>;
}
export interface Token {
  text: string;
  style?: string;
  changed?: boolean;
  match?: boolean;
}
export interface Cell {
  side: Side;
  number: number;
  start: number;
  length: number;
  tokens: Token[];
  part: number;
  parts: number;
  controls: boolean;
  noNewline: boolean;
}
export type Row =
  | { id: number; gap: number }
  | { id: number; same: boolean; before?: Cell; after?: Cell; oldNumber?: number };
export interface DiffPage {
  rows: Row[];
  page: number;
  pages: number;
  coarse: boolean;
  tooLarge?: boolean;
  matches: number;
}
export const cellId = ({ side, number }: Pick<Cell, "side" | "number">) => side + number;

// Small typed request/event services. Everything crosses a process boundary as JSON.
import { z } from "zod";

export interface Method {
  input: z.ZodType;
  output: z.ZodType;
}
export interface ServiceDef {
  methods: Record<string, Method>;
  events: z.ZodType;
}
export type Client<S extends ServiceDef> = {
  [K in keyof S["methods"]]: (
    input: z.input<S["methods"][K]["input"]>,
  ) => Promise<z.output<S["methods"][K]["output"]>>;
} & { subscribe(listener: (event: z.output<S["events"]>) => void): () => void };
export type Handlers<S extends ServiceDef> = {
  [K in keyof S["methods"]]: (
    input: z.output<S["methods"][K]["input"]>,
  ) => Promise<z.input<S["methods"][K]["output"]>>;
};
export interface Service<S extends ServiceDef> {
  handlers: Handlers<S>;
  subscribe(listener: (event: z.input<S["events"]>) => void): () => void;
  close(): Promise<void>;
}
export const id = z.string().min(1);
export const text = z.string().refine((s) => s.trim().length > 0);
export const time = z.int().nonnegative();
export const none = z.strictObject({});
export const done = z.object({ ok: z.literal(true) });
// Handlers reject with this. `code` is stable, `message` is for logs and never shown as is.
export class ServiceError extends Error {
  readonly code: string;
  constructor(code: string, message = code) {
    super(message);
    this.code = code;
  }
}

// A service at home or in the office often has no certificate. Plain http is only
// accepted for these addresses.
export const nearbyHost =
  /^(?:localhost|127(?:\.\d+){3}|10(?:\.\d+){3}|192\.168(?:\.\d+){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2}|\[::1\]|[\w-]+\.local)$/i;

import {
  type AppClient,
  EngineEvent,
  EngineRequest,
  type Method,
  Response,
  ServiceError,
  services,
} from "@olivercode/contracts";
import { z } from "zod";

export const channel = {
  call: "oc:call",
  secret: "oc:secret",
  event: "oc:event",
  layer: "oc:layer",
  file: "oc:file",
  quit: "oc:quit",
};
export const Layer = z.strictObject({
  revision: z.int().nonnegative(),
  modal: z.boolean(),
  quit: z.boolean(),
  dirty: z.boolean(),
});
export type Layer = z.infer<typeof Layer>;
export const FilePath = z.string().min(1).max(32767);
export const endpoints = {
  ...services,
  engine: { methods: { request: { input: EngineRequest, output: Response } }, events: EngineEvent },
} as const satisfies Record<keyof AppClient, unknown>;
const endpoint = z.enum(Object.keys(endpoints) as (keyof AppClient)[]);
export const Call = z.strictObject({ service: endpoint, method: z.string(), input: z.unknown() });
export type Call = z.infer<typeof Call>;
export function secretCall(value: unknown): boolean {
  return (
    !!value &&
    typeof value === "object" &&
    "service" in value &&
    (value.service === "secrets" ||
      value.service === "outside" ||
      (value.service === "balances" && "method" in value && value.method === "save") ||
      value.service === "vaults" ||
      value.service === "remote" ||
      value.service === "computers" ||
      (value.service === "flows" && "method" in value && value.method === "configure") ||
      (value.service === "shell" &&
        "method" in value &&
        (value.method === "setProxy" || value.method === "testProxy")) ||
      (value.service === "text" &&
        "method" in value &&
        (value.method === "save" || value.method === "models")) ||
      (value.service === "connect" && "method" in value && value.method === "save") ||
      (value.service === "forge" && "method" in value && value.method === "connectSite") ||
      (value.service === "issues" && "method" in value && value.method === "connect"))
  );
}
export const Push = z.strictObject({ service: endpoint, event: z.unknown() });
export type Push = z.infer<typeof Push>;
const Code = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
export const Reply = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), value: z.unknown() }),
  z.strictObject({ ok: z.literal(false), code: Code }),
]);
export type Reply = z.infer<typeof Reply>;

function method({ service, method }: Call): Method {
  const methods: Record<string, Method> = endpoints[service].methods;
  if (!Object.hasOwn(methods, method)) throw new ServiceError("invalid_method");
  const item = methods[method];
  if (!item) throw new ServiceError("invalid_method");
  return item;
}

export function parseCall(raw: unknown): Call {
  const call = Call.parse(raw);
  return { ...call, input: method(call).input.parse(call.input) };
}

export function parseEvent(raw: unknown): Push {
  const { service, event } = Push.parse(raw);
  return { service, event: endpoints[service].events.parse(event) };
}

export function parseResult(call: Call, raw: unknown): unknown {
  const reply = Reply.parse(raw);
  if (!reply.ok) throw new ServiceError(reply.code);
  const result = method(call).output.parse(reply.value);
  if (call.service === "engine") {
    const request = call.input as EngineRequest;
    const response = result as Response;
    if (
      "commandId" in request
        ? response.type !== "receipt" || response.commandId !== request.commandId
        : response.type !== request.type
    )
      throw new ServiceError("invalid_response");
  }
  return result;
}

export function errorCode(error: unknown) {
  const code = error instanceof ServiceError ? error.code : "";
  return Code.safeParse(code).data ?? "operation_failed";
}

export async function respond(
  raw: unknown,
  dispatch: (call: Call) => Promise<unknown>,
): Promise<Reply> {
  try {
    const call = parseCall(raw);
    const value = await dispatch(call);
    return { ok: true, value: parseResult(call, { ok: true, value }) };
  } catch (error) {
    return { ok: false, code: errorCode(error) };
  }
}

// Only validated calls with an own method on their declared endpoint reach a handler.
export function invoke(handlers: object, call: Call): Promise<unknown> {
  if (!Object.hasOwn(handlers, call.method)) throw new ServiceError("invalid_method");
  return (
    (handlers as Record<string, (input: unknown) => Promise<unknown>>)[call.method]?.(call.input) ??
    Promise.reject(new ServiceError("invalid_method"))
  );
}

export function makeClient(
  send: (call: Call) => Promise<unknown>,
  listen: (receive: (raw: unknown) => void, shellReady: () => boolean) => void,
): AppClient {
  const listeners = new Map<keyof AppClient, Set<(event: unknown) => void>>();
  listen(
    (raw) => {
      const { service, event } = parseEvent(raw);
      for (const receive of listeners.get(service) ?? []) {
        try {
          receive(event);
        } catch {
          /* Isolate callbacks across the context bridge. */
        }
      }
    },
    () => !!listeners.get("shell")?.size,
  );
  return Object.fromEntries(
    Object.entries(endpoints).map(([name, definition]) => {
      const service = endpoint.parse(name);
      const methods = Object.fromEntries(
        Object.keys(definition.methods).map((method) => [
          method,
          async (input: unknown) => {
            try {
              const call = parseCall({ service, method, input });
              return parseResult(call, await send(call));
            } catch (error) {
              throw new ServiceError(errorCode(error));
            }
          },
        ]),
      );
      const group = new Set<(event: unknown) => void>();
      listeners.set(service, group);
      return [
        service,
        {
          ...methods,
          subscribe(receive: (event: unknown) => void) {
            if (typeof receive !== "function") throw new ServiceError("invalid_listener");
            group.add(receive);
            return () => {
              group.delete(receive);
            };
          },
        },
      ];
    }),
  ) as AppClient;
}

import { serve } from "./session.ts";
import { type Request, typeset } from "./typeset.ts";

serve(async (input: Request) => {
  if (input.kind !== "mermaid") return typeset(input);
  // ELK detects an unowned web worker by the absence of document, then takes
  // over self.onmessage. Select its in-process layout adapter in this worker.
  Object.defineProperty(globalThis, "document", { value: null, configurable: true });
  Object.defineProperty(globalThis, "self", {
    value: globalThis,
    writable: true,
    configurable: true,
  });
  try {
    return await typeset(input);
  } finally {
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "self");
  }
});

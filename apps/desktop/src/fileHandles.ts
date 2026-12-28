import { type FilePreview, ServiceError } from "@olivercode/contracts";
import type { Call } from "./wire.ts";

// The engine is shared. Grant a ticket to the initiating document only, including
// when its open response races a reload or renderer exit.
export function fileHandles(call: (input: Call) => Promise<unknown>) {
  let generation = 0;
  const active = new Map<string, Omit<FilePreview, "size">>();
  function release(input: Omit<FilePreview, "size">) {
    void call({ service: "files", method: "closePreview", input }).catch(() => {});
  }
  return {
    reset() {
      generation++;
      for (const input of active.values()) release(input);
      active.clear();
    },
    async request(request: Call) {
      const page = generation;
      if (request.method === "openPreview") {
        const result = (await call(request)) as FilePreview;
        const { handle, projectDir, path, version } = result;
        const ticket = { handle, projectDir, path, version };
        if (page !== generation) {
          release(ticket);
          throw new ServiceError("preview_expired");
        }
        active.set(handle, ticket);
        return result;
      }
      const { handle, projectDir, path, version } = request.input as FilePreview;
      const ticket = active.get(handle);
      if (
        !ticket ||
        ticket.projectDir !== projectDir ||
        ticket.path !== path ||
        ticket.version !== version
      )
        throw new ServiceError("preview_expired");
      if (request.method === "closePreview") active.delete(handle);
      const result = await call(request);
      if (page !== generation) throw new ServiceError("preview_expired");
      return result;
    },
  };
}

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { Writable } from "node:stream";
import { ndJsonStream, type Stream } from "@agentclientprotocol/sdk/unstable";
import { AgentError } from "./port.ts";

// Keep the same bound as the SDK, including when the last line spans reads.
const maxMessageBytes = 32 * 1024 * 1024;

export function transport(
  child: ChildProcessWithoutNullStreams,
  onDisconnect: () => void,
  consume?: (frame: unknown) => boolean,
) {
  const stdin = (Writable.toWeb(child.stdin) as WritableStream<Uint8Array>).getWriter();
  const output = new WritableStream<Uint8Array>({
    async write(frame) {
      const message = JSON.parse(new TextDecoder().decode(frame));
      const corrupt =
        message.id === null && (message.error?.code === -32700 || message.error?.code === -32600);
      if (corrupt) onDisconnect();
      await stdin.write(frame);
      // Let ndJsonStream report the error *after* its queued messages.
      // Closing ClientConnection here would discard them.
      if (corrupt) throw new AgentError("agent_failed");
    },
  });
  let input: ReadableStreamDefaultController<Uint8Array> | undefined;
  const open = () =>
    ndJsonStream(
      output,
      new ReadableStream<Uint8Array>({
        start(controller) {
          input = controller;
        },
        cancel() {
          input = undefined;
        },
      }),
      { maxMessageBytes },
    );
  const first = open();
  const writer = first.writable.getWriter();
  // A reply may hit EPIPE or a parse error already reported by the SDK.
  // Rejecting that reply would abort JSON-RPC ahead of the remaining input.
  const writable: Stream["writable"] = new WritableStream({
    write: (message) => writer.write(message).catch(onDisconnect),
  });
  let tail: Stream | undefined;
  const drained = Promise.withResolvers<void>();
  // Only complete lines cross the stop boundary. A split line belongs to
  // the side on which its newline arrives, even if UTF-8 was split too.
  const partial: Buffer[] = [];
  let bytes = 0;
  const flush = () => {
    for (const chunk of partial) input?.enqueue(chunk);
    partial.length = bytes = 0;
  };
  function finish() {
    if (!input) return;
    onDisconnect();
    flush();
    input.close();
    input = undefined;
  }
  child.stdout.on("data", (chunk: Buffer) => {
    if (!input) return;
    const end = chunk.lastIndexOf(10) + 1;
    if (end) {
      flush();
      input.enqueue(chunk.subarray(0, end));
    }
    if (end < chunk.length) {
      partial.push(chunk.subarray(end));
      bytes += chunk.length - end;
      if (bytes > maxMessageBytes) finish();
    }
  });
  child.stdout.once("end", finish).once("close", finish).once("error", finish);
  child.once("error", finish).once("exit", onDisconnect);

  // No read-ahead. The SDK dispatches the previous message before asking
  // for the next one. Only then can we cancel all the pre-stop requests.
  let reader = first.readable.getReader();
  const readable: Stream["readable"] = new ReadableStream(
    {
      async pull(controller) {
        let item = await reader.read();
        while (!item.done && consume?.(item.value)) item = await reader.read();
        if (item.done && tail) {
          drained.resolve();
          reader.releaseLock();
          reader = tail.readable.getReader();
          tail = undefined;
          item = await reader.read();
        }
        if (item.done) controller.close();
        else controller.enqueue(item.value);
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
  return {
    readable,
    writable,
    drain() {
      if (input && !tail) {
        input.close();
        tail = open();
      }
      return drained.promise;
    },
  };
}

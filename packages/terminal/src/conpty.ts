// ConPTY 1.22–1.24 can wait three seconds for DA1 before starting the shell.
// https://github.com/microsoft/terminal/blob/v1.23.12371.0/src/host/VtIo.cpp#L162-L196
// Only recognize the fixed startup prefix. Never reflect application output into
// stdin or let the renderer answer terminal queries.
const cursor = "\x1b[6n";
const attributes = "\x1b[c";

export function conptyStartup(write: (data: string) => void) {
  const ready = Promise.withResolvers<void>();
  const optional = ["\x1b[1t", cursor, "\x1b[2J\x1b[H"];
  let prefix = "";
  let done = false;
  // A silent host or an incomplete escape sequence must not hold user input.
  const timeout = setTimeout(finish, 1000);
  function finish() {
    if (done) return;
    done = true;
    prefix = "";
    clearTimeout(timeout);
    ready.resolve();
  }
  function receive(raw: string) {
    if (done) return;
    prefix += raw.slice(0, 32);
    try {
      while (optional[0]) {
        const part = optional[0];
        if (prefix.startsWith(part)) {
          prefix = prefix.slice(part.length);
          if (part === cursor) write("\x1b[1;1R");
        } else if (part.startsWith(prefix)) return;
        optional.shift();
      }
      if (prefix.startsWith(attributes)) write("\x1b[?1;0c");
      else if (attributes.startsWith(prefix)) return;
    } catch {
      // The pty may have closed during startup. Never retry a write.
    }
    finish();
  }
  return { ready: ready.promise, receive, finish };
}

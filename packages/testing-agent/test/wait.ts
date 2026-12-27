import type { TestContext } from "node:test";

// Several test files spawn real agents and Git processes in parallel.
export function waitFor(t: TestContext, assertion: () => void | Promise<void>) {
  return t.waitFor(assertion, { timeout: 12_000, interval: 15 });
}

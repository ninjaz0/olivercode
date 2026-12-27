// Terminals the user opens. Agents never write to these.
import { z } from "zod";
import { done, id, type ServiceDef, time } from "./service.ts";

export const TerminalInfo = z.object({
  terminalId: id,
  projectDir: id,
  taskId: id.optional(),
  // Set for a sign-in window. It runs the vendor's own sign-in, not a shell.
  loginAgentId: id.optional(),
  title: z.string(),
  command: z.string().optional(),
  running: z.boolean(),
  exitCode: z.int().optional(),
  startedAt: time,
  // Local web addresses seen in the output that still accept connections.
  urls: z.array(z.url()).default([]),
});
export type TerminalInfo = z.infer<typeof TerminalInfo>;
const size = { cols: z.int().min(2).max(1000), rows: z.int().min(1).max(1000) };
export const TerminalApi = {
  methods: {
    create: {
      input: z.strictObject({
        terminalId: id,
        projectDir: id,
        taskId: id.optional(),
        title: z.string().optional(),
        // Typed into the shell, so the user can press the up arrow and run it again.
        command: z.string().optional(),
        ...size,
      }),
      output: TerminalInfo,
    },
    // Some AIs can only sign in through their own command line. The service picks the
    // program and arguments, the page only names the AI. When it stops, inspect the agent.
    login: {
      input: z.strictObject({ terminalId: id, agentId: id, ...size }),
      output: TerminalInfo,
    },
    input: { input: z.strictObject({ terminalId: id, data: z.string() }), output: done },
    resize: { input: z.strictObject({ terminalId: id, ...size }), output: done },
    close: { input: z.strictObject({ terminalId: id }), output: done },
    list: {
      input: z.strictObject({ projectDir: id.optional() }),
      output: z.object({ terminals: z.array(TerminalInfo) }),
    },
    // Kept output, and the seq the next live event will follow.
    replay: {
      input: z.strictObject({ terminalId: id }),
      output: z.object({ data: z.string(), seq: time }),
    },
  },
  events: z.discriminatedUnion("type", [
    z.object({ type: z.literal("output"), terminalId: id, seq: time, data: z.string() }),
    z.object({ type: z.literal("terminal"), terminal: TerminalInfo }),
    z.object({ type: z.literal("closed"), terminalId: id }),
  ]),
} satisfies ServiceDef;

import type {
  ForgeAccess,
  ForgeApi,
  ForgeConnection,
  ForgeDetail,
  ForgeReceipt,
  ForgeScope,
  Handlers,
} from "@olivercode/contracts";
import { type Edit, edits, respond } from "./actions.ts";
import { createCli } from "./cli.ts";
import { github } from "./github.ts";
import { type Host, local } from "./local.ts";
import type { Input, Records } from "./safety.ts";
import type { Connections } from "./sites/connection.ts";

export interface Snapshot {
  detail: ForgeDetail;
  refId: string;
  messages: string[];
}

type Actions = Handlers<typeof ForgeApi>;
export interface SiteDriver {
  connection(input: Input<"connection">): Promise<ForgeConnection>;
  verify(scope: ForgeScope, signal?: AbortSignal): Promise<void>;
  capabilities(scope: ForgeScope): Promise<ForgeAccess>;
  read(scope: ForgeScope, number: number, signal?: AbortSignal): Promise<Snapshot>;
  selected(input: Input<"detail"> & Pick<ForgeDetail, "head" | "base">): Promise<ForgeDetail>;
  observe(
    scope: ForgeScope,
    number: number,
    signal?: AbortSignal,
  ): Promise<{
    feedback: string;
    decision: string;
    state: ForgeDetail["state"];
    checks: ForgeDetail["checks"];
    conflict: boolean;
    head: string;
  }>;
  list: Actions["list"];
  commit: Actions["commit"];
  log: Actions["log"];
  write(
    scope: ForgeScope,
    action: Edit,
    snapshot: Snapshot,
    signal: AbortSignal,
  ): Promise<ForgeReceipt["outcome"]>;
  respond(
    scope: ForgeScope,
    action: Extract<Edit, { kind: "threads" }>,
    detail: ForgeDetail,
    signal: AbortSignal,
  ): Promise<ForgeReceipt>;
}

export function gitHubDriver(
  host: Host,
  store: Records,
  registry: Connections,
  remote: SiteDriver,
) {
  const cli = createCli(host, store);
  const api = github(cli, store);
  const driver: SiteDriver = {
    ...api,
    connection: cli.connection,
    verify: cli.verify,
    write: edits(cli, api, store),
    respond: (s, a, d, signal) => respond(cli, store, s, a, d, signal),
  };
  return { driver, cli, projects: local(host, cli, api, store, registry, remote) };
}

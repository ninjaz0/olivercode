// Everything the interface can talk to. The desktop app and the mock both provide this.

import { AppearanceApi } from "./appearance.ts";
import { BalanceApi } from "./balances.ts";
import { ComputersApi } from "./computers.ts";
import { ConnectApi } from "./connect.ts";

import { DelegatesApi } from "./delegates.ts";
import { FilesApi } from "./files.ts";
import { FlowsApi } from "./flow-service.ts";
import { ForgeApi } from "./forge.ts";
import { GitApi } from "./git.ts";
import { HealthApi } from "./health.ts";
import type { EnginePort } from "./index.ts";
import { IssuesApi } from "./issues.ts";
import { LocalApi } from "./local.ts";
import { OutsideApi } from "./outside.ts";
import { RemoteApi } from "./remote.ts";
import { SchedulesApi } from "./schedules.ts";
import { SecretsApi } from "./secrets.ts";
import type { Client } from "./service.ts";
import { SettingsApi } from "./settings.ts";
import { SetupApi } from "./setup.ts";
import { ShellApi } from "./shell.ts";
import { SpeechApi } from "./speech.ts";
import { TerminalApi } from "./terminal.ts";
import { TextApi } from "./text-services.ts";
import { ToolsApi } from "./tools.ts";
import { UsageApi } from "./usage.ts";
import { VaultsApi } from "./vaults.ts";

export const services = {
  appearance: AppearanceApi,
  computers: ComputersApi,
  connect: ConnectApi,
  delegates: DelegatesApi,
  secrets: SecretsApi,
  vaults: VaultsApi,
  files: FilesApi,
  git: GitApi,
  forge: ForgeApi,
  issues: IssuesApi,
  usage: UsageApi,
  health: HealthApi,
  local: LocalApi,
  outside: OutsideApi,
  balances: BalanceApi,
  remote: RemoteApi,
  terminal: TerminalApi,
  text: TextApi,
  tools: ToolsApi,
  setup: SetupApi,
  schedules: SchedulesApi,
  flows: FlowsApi,
  speech: SpeechApi,
  settings: SettingsApi,
  shell: ShellApi,
} as const;
export type ServiceName = keyof typeof services;
export type AppClient = {
  engine: EnginePort;
  // Desktop only. Pass the actual File from the drop event, never a path string.
  shell: { pathForFile?(file: File): Promise<string> };
} & {
  [K in ServiceName]: Client<(typeof services)[K]>;
};

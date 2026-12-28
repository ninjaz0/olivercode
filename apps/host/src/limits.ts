import {
  type AppSettings,
  agentLocks,
  limitPermission,
  type ManagedPolicy,
  ServiceError,
} from "@olivercode/contracts";

export function allowClient(
  policy: ManagedPolicy | undefined,
  client: "desktop" | "cli" | "remote",
) {
  return !policy?.clients || policy.clients.includes(client);
}
export function allowAgent(policy: ManagedPolicy | undefined, id: string) {
  return !policy?.agents || policy.agents.includes(id);
}
export function allowRemote(policy?: ManagedPolicy) {
  return (
    allowClient(policy, "remote") &&
    !policy?.disabled?.some((f) => f === "network" || f === "remote")
  );
}
export function checkAccess(
  policy: ManagedPolicy | undefined,
  service: string,
  method: string,
  input: unknown,
) {
  if (!policy) return;
  const reject = () => {
    throw new ServiceError("managed_policy");
  };
  if (policy.expiresAt !== undefined && Date.now() >= policy.expiresAt)
    throw new ServiceError("policy_expired");
  if (
    service === "remote" &&
    !allowRemote(policy) &&
    !["status", "disable", "cancel", "revoke", "narrow", "rename"].includes(method)
  )
    reject();
  if (service === "flows" && method === "configure" && policy.disabled?.includes("network"))
    reject();
  if (
    service === "connect" &&
    policy.disabled?.includes("mcp") &&
    !["status", "skills", "cancel"].includes(method)
  )
    reject();
  if (
    service === "shell" &&
    policy.disabled?.includes("browserImport") &&
    /import.*browser|browser.*import/i.test(method)
  )
    reject();
  if (!input || typeof input !== "object") return;
  if (
    service === "remote" &&
    method === "plan" &&
    policy.disabled?.includes("tunnel") &&
    "mode" in input &&
    input.mode === "tailscale"
  )
    reject();
  const id = "agentId" in input && typeof input.agentId === "string" ? input.agentId : undefined;
  if (id && !allowAgent(policy, id)) reject();
  if (service === "setup") {
    const locked = id ? agentLocks(policy, id) : [];
    if (
      locked.length &&
      (method === "removeCustom" ||
        (method === "configure" &&
          (("reset" in input && input.reset) ||
            locked.some(
              (key) => Object.hasOwn(input, key) && Reflect.get(input, key) !== undefined,
            ))))
    )
      reject();
    if (
      id &&
      policy.lockedAgents?.includes(id) &&
      ["configure", "install", "test"].includes(method)
    )
      reject();
    if (policy.agents && ["addAccount", "addCustom"].includes(method)) reject();
    if (
      policy.disabled?.includes("previewUpdates") &&
      method === "updatePreferences" &&
      "channel" in input &&
      input.channel !== "stable"
    )
      reject();
  }
  if (service === "settings" && method === "set") {
    for (const [key, value] of Object.entries(policy.locked ?? {})) {
      if (Object.hasOwn(input, key) && Reflect.get(input, key) !== value) reject();
    }
    if (policy.disabled?.includes("layoutScripts") && "cssEnabled" in input && input.cssEnabled)
      reject();
  }
}

// Return a projection only. Persist the user's own choices so removing a rule
// never leaves organization defaults behind on an unrelated settings save.
export function restrictSettings(source: AppSettings, policy?: ManagedPolicy): AppSettings {
  if (!policy) return source;
  const next = structuredClone(source);
  Object.assign(next, policy.locked);
  if (policy.disabled?.includes("layoutScripts")) next.cssEnabled = false;
  const limit = (v: {
    permission?: AppSettings["newTask"]["permission"];
    agentId?: string;
    modelId?: string | null;
  }) => {
    if (v.permission) v.permission = limitPermission(v.permission, policy.permissionCeiling);
    if (v.agentId && !allowAgent(policy, v.agentId)) {
      delete v.agentId;
      delete v.modelId;
      if (v === next.newTask) next.newTask.options = {};
    }
  };
  limit(next.newTask);
  for (const values of [next.projectSettings, next.taskSettings])
    for (const item of Object.values(values ?? {})) limit(item);
  return next;
}

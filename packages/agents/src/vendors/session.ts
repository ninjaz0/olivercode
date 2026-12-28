import { createHash } from "node:crypto";
import { AgentError } from "../port.ts";

function digest(parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// ACP accounts are display-only. Only an explicit, provider-scoped, stable
// identifier can attest continuity. Ignore labels, email, token and auth method.
export function accountDigest(driver: string, meta: unknown) {
  if (!meta || typeof meta !== "object" || !Object.hasOwn(meta, driver)) return;
  const fields = Reflect.get(meta, driver);
  if (!fields || typeof fields !== "object") return;
  const account = Reflect.get(fields, "accountId") ?? Reflect.get(fields, "userId");
  const org = Reflect.get(fields, "organizationId");
  if (
    typeof account !== "string" ||
    !account.trim() ||
    account.length > 512 ||
    (org != null && typeof org !== "string")
  )
    return;
  return digest([driver, org ?? null, account]);
}

export function sessionScope(id: string, revision?: string, account?: string, boundary?: string) {
  const generation = revision ?? "original";
  const marker =
    account || boundary
      ? `oc2:${id}:${generation}:${boundary ?? "-"}:${account ?? "-"}:`
      : `oc1:${id}:${generation}:`;
  function parse(saved: string) {
    const v1 = /^oc1:([^:]+):([^:]+):([\s\S]+)$/.exec(saved);
    const v2 = /^oc2:([^:]+):([^:]+):([^:]+):([^:]+):([\s\S]+)$/.exec(saved);
    if (v1 || v2) {
      if ((v2 ?? v1)?.[1] !== id) throw new AgentError("session_lost");
      const scope = v2?.[3] ?? "-";
      const previous = v2?.[4] ?? "-";
      const sameGeneration = (v2 ?? v1)?.[2] === generation;
      const known = previous !== "-" && account !== undefined;
      const safe = scope === (boundary ?? "-") && (known ? previous === account : sameGeneration);
      return { safe, raw: v2?.[5] ?? v1?.[3] ?? "" };
    }
    if (!saved || /^oc[12]:/.test(saved)) throw new AgentError("session_lost");
    return { safe: !revision && !boundary, raw: saved };
  }
  function challenge(saved: string) {
    return parse(saved).safe ? undefined : digest([marker, saved]);
  }
  return {
    wrap: (session: string) => marker + session,
    challenge,
    unwrap(saved: string, approved?: string) {
      const { raw, safe } = parse(saved);
      if (!safe && challenge(saved) !== approved) throw new AgentError("account_changed");
      return raw;
    },
  };
}

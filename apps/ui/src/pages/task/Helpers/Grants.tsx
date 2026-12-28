import type { ToolGrant, ToolScope } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { agentName } from "../../../app/agents.ts";
import { useClient } from "../../../app/client.tsx";
import { useAction } from "../../../composer/actions.ts";
import { Button, Spinner } from "../../../kit/basic.tsx";
import { visible } from "../schema.ts";
import { h } from "./text.ts";

export function scopeText(scope: ToolScope) {
  if (scope.tool === "external")
    return [agentName(scope.agentId), visible(scope.serverName), visible(scope.operation)].join(
      " · ",
    );
  return [
    agentName(scope.agentId),
    h.via,
    agentName(scope.targetAgentId),
    visible(scope.modelId ?? h.defaultModel),
    "·",
    scope.copy ? h.copy : h.shared,
  ].join(" ");
}
export function HelperGrants() {
  const { delegates } = useClient();
  const [rows, set] = useState<ToolGrant[] | "failed">();
  const [retry, again] = useState(0);
  const { run, pending } = useAction();
  useEffect(() => {
    let version = retry;
    function read() {
      const next = ++version;
      void delegates.grants({}).then(
        (grants) => {
          if (next === version) set(grants);
        },
        () => {
          if (next === version) set("failed");
        },
      );
    }
    const off = delegates.subscribe(read);
    read();
    return () => {
      version++;
      off();
    };
  }, [delegates, retry]);
  if (rows === "failed")
    return (
      <div className="sr">
        {h.loadError}
        <Button onClick={() => again(retry + 1)}>{h.retry}</Button>
      </div>
    );
  if (!rows?.length) return <div className="sr k2">{rows ? h.noGrants : <Spinner />}</div>;
  return (
    <>
      {rows.map((grant) => (
        <div className="sr" key={grant.grantId}>
          <span>
            {grant.tool === "external" ? "外接工具" : h.scope} · {scopeText(grant)}
            <small>
              <bdi>{visible(grant.projectDir)}</bdi>
            </small>
          </span>
          <Button
            size="sm"
            disabled={pending}
            onClick={() =>
              void run(async () => {
                await delegates.revoke({ grantId: grant.grantId });
                again(retry + 1);
              })
            }
          >
            {h.revoke}
          </Button>
        </div>
      ))}
    </>
  );
}

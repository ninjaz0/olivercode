import type {
  AppClient,
  ConnectChange,
  ConnectContext,
  ConnectServer,
} from "@olivercode/contracts";
import { go, type Route } from "../../../app/route.ts";
import { errorCode } from "../../../composer/text.ts";
import { useToast } from "../../../kit/overlay.tsx";
import { useAction } from "../useAction.ts";
import { errors, w } from "./text.ts";

export type Api = AppClient["connect"];
export type Key = Pick<ConnectServer, "serverId" | "version">;
export const keyOf = ({ serverId, version }: Key) => ({ serverId, version });
const initial = new WeakMap<Route, ConnectContext>();
export function taskTools({ taskId, projectDir }: Required<ConnectContext>) {
  const route = { page: "settings", section: "mcp" } as const;
  initial.set(route, { taskId, projectDir });
  go(route);
}
export const scopeFor = (route: Route) => initial.get(route) ?? {};
export function useManage(api: Api, context: ConnectContext) {
  const toast = useToast();
  const { busy, run } = useAction(api, w.failed);
  const act = (work: () => Promise<unknown>) =>
    run(async () => {
      try {
        await work();
      } catch (error) {
        const code = errorCode(error);
        if (code !== "cancelled") toast(errors[code] ?? w.failed);
      }
    });
  const change = (target: ConnectChange["target"], choice: ConnectChange["choice"]) =>
    act(() => api.change({ context, target, choice }));
  return { act, busy, change, context, api };
}
export type Manage = ReturnType<typeof useManage>;

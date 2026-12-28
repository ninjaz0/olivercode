import type { SkillDescriptor, Task } from "@olivercode/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import type { DraftStore } from "../../../composer/draft.ts";
import { useToast } from "../../../kit/overlay.tsx";
import { insertSkill, matchingSkills } from "./skills.ts";
import { w } from "./text.ts";
export function useSkillMenu(
  symbol: string | undefined,
  query: string,
  draft: DraftStore,
  dir?: string,
  task?: Task,
) {
  const { connect } = useClient(),
    toast = useToast();
  const [items, set] = useState<SkillDescriptor[]>();
  const active = symbol === "/" || symbol === "$" || symbol === ":";
  const projectDir = task?.projectDir ?? dir,
    taskId = task?.taskId;
  const context = useMemo(() => ({ projectDir, taskId }), [projectDir, taskId]);
  const identity = JSON.stringify([context, dir, task?.agentId, task?.commands]);
  const alive = useRef<string>(undefined);
  useEffect(() => {
    alive.current = identity;
    return () => {
      alive.current = undefined;
    };
  }, [identity]);
  useEffect(() => {
    set(undefined);
    if (!active) return;
    let generation = 0;
    function load() {
      const stamp = ++generation;
      void connect.skills({ ...context, menuOnly: true }).then(
        (rows) => {
          if (stamp === generation && alive.current === identity) set(rows);
        },
        () => {
          if (stamp === generation) set([]);
        },
      );
    }
    const unsubscribe = connect.subscribe(load);
    load();
    return () => {
      generation++;
      unsubscribe();
    };
  }, [connect, active, identity, context]);
  const matches = matchingSkills(items ?? [], query);
  return {
    loading: active && items === undefined,
    items: matches.slice(0, symbol === "/" && !query ? 2 : 12).map((s) => ({
      id: `skill-${s.skillId}`,
      name: s.name,
      icon: "spark" as const,
      info: `${s.source} · ${s.command ? w.insert : w.expand}`,
      choose: () => {},
      skill: (from: number, to: number) => {
        void insertSkill(
          draft,
          from,
          to,
          async () =>
            s.command
              ? `${s.command} `
              : `${(await connect.expand({ context, skillId: s.skillId })).text}\n`,
          () => alive.current === identity,
        ).catch(() => toast(w.skillExpired));
      },
    })),
  };
}

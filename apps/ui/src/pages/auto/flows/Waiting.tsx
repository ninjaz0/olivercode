import type { FlowPending } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { go } from "../../../app/route.ts";
import { Icon, Waiting } from "../../../kit/basic.tsx";
import { w } from "./text.ts";

export function usePending() {
  const { flows } = useClient();
  const [items, set] = useState<FlowPending[]>([]);
  useEffect(() => {
    let generation = 0;
    const refresh = () => {
      const id = ++generation;
      void flows
        .pending({})
        .then((data) => {
          if (generation === id) set(data.items);
        })
        .catch(() => {});
    };
    const off = flows.subscribe(refresh);
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      generation++;
      off();
      window.removeEventListener("focus", refresh);
    };
  }, [flows]);
  return items;
}
export function FlowWaiting({ items, close }: { items: FlowPending[]; close?: () => void }) {
  return items.map((item) => (
    <button
      key={item.token}
      className="row"
      type="button"
      onClick={() => {
        close?.();
        go({ page: "auto", flows: true, runId: item.runId, stepId: item.stepId });
      }}
    >
      <Icon name="flow" />
      <span className="el">
        <b className="el">{item.title}</b>
        <small className="k2 el" style={{ display: "block" }}>
          {item.label}
        </small>
      </span>
      <span className="k2 t12">{item.category ?? w.page}</span>
      <Waiting />
    </button>
  ));
}

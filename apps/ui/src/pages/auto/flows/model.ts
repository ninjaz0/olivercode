import {
  type AppClient,
  type FlowAction,
  type FlowReceipt,
  type FlowRun,
  type FlowStep,
  type FlowTrigger,
  type FlowValues,
  flowInputs,
  flowOutputs,
  flowValue,
} from "@olivercode/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { useToast } from "../../../kit/overlay.tsx";
import { failure, fieldName, types, w } from "./text.ts";

export type API = AppClient["flows"];
export function useFlows<T>(load: (api: API) => Promise<T>) {
  const { flows } = useClient();
  const [data, set] = useState<T>();
  const [error, failed] = useState(false);
  const [generation, refresh] = useState(0);
  useEffect(() => {
    if (generation) failed(false);
    let seq = 0;
    function read() {
      const version = ++seq;
      void load(flows).then(
        (v) => {
          if (seq === version) {
            set(v);
            failed(false);
          }
        },
        () => {
          if (seq === version) failed(true);
        },
      );
    }
    const off = flows.subscribe(read);
    read();
    window.addEventListener("focus", read);
    return () => {
      seq++;
      off();
      window.removeEventListener("focus", read);
    };
  }, [load, flows, generation]);
  return { data, error, retry: () => refresh((n) => n + 1) };
}
export function useChange() {
  const toast = useToast();
  const { flows } = useClient();
  const [busy, set] = useState(false);
  const lock = useRef(false);
  const change = useCallback(
    async (action: (api: API) => Promise<unknown>) => {
      if (lock.current) return;
      lock.current = true;
      set(true);
      try {
        await action(flows);
      } catch (e) {
        toast(failure(e));
      } finally {
        lock.current = false;
        set(false);
      }
    },
    [flows, toast],
  );
  return { busy, change };
}
export const loadFlows = (api: API) => api.list({});
export const words = (s: string) =>
  s
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean);
export const clock = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
export const stamp = (at: number) =>
  new Date(at).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
export const blankScope = () => ({
  repo: { owner: "", name: "", host: "github.com" },
  account: "",
});
export const newId = () => `s${crypto.randomUUID().slice(0, 8)}`;
export function addStep(kind: FlowStep["kind"]): FlowStep {
  const value = { id: newId(), title: types[kind] };
  switch (kind) {
    case "ai":
      return { ...value, kind, prompt: "" };
    case "ask":
      return { ...value, kind, question: "" };
    case "wait":
      return { ...value, kind, forMs: 60000 };
    case "command":
      return { ...value, kind, command: "" };
    case "call":
      return { ...value, kind, flowId: "" };
    case "checks":
      return { ...value, kind, scope: blankScope(), number: "input.number", until: "passed" };
    case "branch":
      return { ...value, kind, field: "", equals: true, yes: "end", no: "end" };
    case "remember":
      return { ...value, kind, key: "" };
    case "signal":
      return { ...value, kind, channel: "" };
    case "finish":
      return { ...value, kind, reason: w.done };
    case "parallel":
      return {
        ...value,
        kind,
        actions: [addStep("ai") as FlowAction, addStep("ai") as FlowAction],
      };
  }
}
export function fields(steps: FlowStep[], trigger: FlowTrigger) {
  return [
    ...(flowInputs(trigger) ?? []).map((name) => ({
      value: `input.${name}`,
      label: `${w.input} · ${trigger.kind === "hook" ? name : fieldName(name)}`,
      type:
        trigger.kind === "hook"
          ? "unknown"
          : name === "number" || name === "dueAt"
            ? "number"
            : "string",
    })),
    ...steps
      .flatMap<FlowStep>((s) => (s.kind === "parallel" ? s.actions : [s]))
      .flatMap((s) =>
        Object.entries(flowOutputs(s)).map(([name, type]) => ({
          value: `${s.id}.${name}`,
          label: `${s.title} · ${s.kind === "ai" && s.output ? name : fieldName(name)}`,
          type,
        })),
      ),
  ];
}
export function referenced(steps: FlowStep[]) {
  const refs = new Set<string>();
  for (const s of steps.flatMap<FlowStep>((s) => (s.kind === "parallel" ? s.actions : [s]))) {
    const used =
      "from" in s
        ? (s.from ?? [])
        : s.kind === "branch"
          ? [s.field]
          : s.kind === "checks" && typeof s.number === "string"
            ? [s.number]
            : s.kind === "remember" && s.value
              ? [s.value]
              : [];
    for (const value of used) if (value.startsWith("input.")) refs.add(value.slice(6));
  }
  return [...refs];
}
export function details(run: FlowRun, step: FlowStep | FlowAction, r: FlowReceipt) {
  if (r.result) return r.result;
  const info: FlowValues = {};
  if ("from" in step)
    for (const key of step.from ?? []) {
      const v = flowValue(run, key);
      if (v !== undefined) info[key.split(".")[1] ?? key] = v;
    }
  return info;
}

// Field names are editable. Changing them must not remount the focused input.
export function useRowKeys(length: number) {
  const [keys, update] = useState(() => Array.from({ length }, newId));
  return {
    keys,
    append: () => update((list) => [...list, newId()]),
    drop: (index: number) => update((list) => list.toSpliced(index, 1)),
  };
}

import type { ComputerList } from "@olivercode/contracts";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { useClient } from "../app/client.tsx";
import { owner } from "../app/ownership.ts";
import { errorCode } from "../composer/text.ts";
import { errors, w } from "./text.ts";
import "../pages/settings/remote/remote.css";
import "./style.css";

export const noComputers: ComputerList = {
  computers: [],
  controller: false,
  nextController: false,
};
const Context = createContext(noComputers);
export const dispatchEventName = "oc-dispatch-computer";
export function chooseHost(hostId = "") {
  window.dispatchEvent(new CustomEvent(dispatchEventName, { detail: hostId }));
}
export const useComputers = () => useContext(Context);
export function ComputerProvider({
  initial,
  children,
}: {
  initial: ComputerList;
  children: ReactNode;
}) {
  const [list, set] = useState(initial);
  const { computers } = useClient();
  useEffect(() => {
    if (owner) return;
    let revision = 0;
    const read = () => {
      const n = ++revision;
      void computers.overview({}).then(
        (data) => {
          if (revision === n) set(data);
        },
        () => {
          if (n === revision)
            set((old) => ({
              ...old,
              computers: old.computers.map((p) => ({ ...p, status: "offline" })),
            }));
        },
      );
    };
    const off = computers.subscribe((e) => {
      if (e.type === "changed") read();
    });
    read();
    window.addEventListener("focus", read);
    return () => {
      revision++;
      off();
      window.removeEventListener("focus", read);
    };
  }, [computers]);
  return <Context.Provider value={list}>{children}</Context.Provider>;
}
export function useOperation() {
  const [busy, set] = useState(false),
    guard = useRef(false);
  const [error, report] = useState("");
  function run(work: () => Promise<unknown>, fallback = w.failed) {
    if (guard.current) return;
    guard.current = true;
    set(true);
    report("");
    void work()
      .catch((e) => report(errors[errorCode(e)] ?? fallback))
      .finally(() => {
        guard.current = false;
        set(false);
      });
  }
  return { run, busy, error, report };
}

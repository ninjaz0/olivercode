import { useSyncExternalStore } from "react";
import { Phone } from "./session.ts";

export const phone = new Phone();
export function usePhone() {
  return useSyncExternalStore(phone.subscribe, phone.snapshot);
}

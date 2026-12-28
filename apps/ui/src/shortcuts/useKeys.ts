import { createContext, useContext } from "react";
import { resolveBindings } from "./bindings.ts";

export const KeysContext = createContext(resolveBindings(false));
export function useKeys() {
  return useContext(KeysContext);
}

import { go } from "../../../app/route.ts";
import { Button } from "../../../kit/basic.tsx";
import { choice, group, row, toggle } from "../../settings/Controls.tsx";
import { loadFlows, useChange, useFlows } from "./model.ts";
import { w } from "./text.ts";

export function useFlowPreferences() {
  const { data, retry, error } = useFlows(loadFlows);
  const { change } = useChange();
  const settings = data?.preferences;
  if (!settings)
    return group(
      w.page,
      row(w.enable, error ? <Button onClick={retry}>{w.again}</Button> : w.loading, "", w.retain),
    );
  return group(
    w.page,
    toggle(
      w.enable,
      settings.enabled,
      (enabled) => void change((api) => api.preferences({ ...settings, enabled })),
      w.hint,
    ),
    choice(
      w.retain,
      settings.skipped,
      [0, 20, 100, 500, 1000].map((n) => [n, String(n)]),
      (skipped) => void change((api) => api.preferences({ ...settings, skipped })),
    ),
    row(
      w.page,
      <Button size="sm" onClick={() => go({ page: "auto", flows: true })}>
        {w.view}
      </Button>,
      "",
      w.hook,
      w.signature,
      w.history,
    ),
  );
}

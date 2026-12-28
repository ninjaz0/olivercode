import { useClient } from "../../../app/client.tsx";
import { Button, Icon } from "../../../kit/basic.tsx";
import { useAction } from "../useAction.ts";
import { w } from "./text.ts";
export function ToolApp(input: { taskId: string; turnId: string; appRef: string }) {
  const { connect } = useClient();
  const { busy, run } = useAction(connect, w.expired);
  return (
    <Button
      size="sm"
      disabled={busy}
      onClick={() =>
        run(() =>
          connect.showApp({
            ...input,
            dark: document.querySelector(".win")?.getAttribute("data-theme") === "dark",
          }),
        )
      }
    >
      <Icon name="ext" size="xs" />
      {w.app}
    </Button>
  );
}

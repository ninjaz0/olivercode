import { lazy, Suspense } from "react";
import { Button, Spinner } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import type { LoginWindow } from "./terminalLogin.ts";
import { copy } from "./text.ts";
import "./setup.css";

const Console = lazy(async () => {
  const { Console } = await import("../../../panels/TerminalPanel/Console.tsx");
  return { default: Console };
});

export function LoginDialog({ name, attempt }: { name: string; attempt: LoginWindow }) {
  const { info, phase, error } = attempt;
  const title = copy.loginTitle(name);
  const cancel = () => void attempt.close();
  return (
    <Sheet label={title} width={720} className="ai-sheet ai-signin" onClose={cancel}>
      <h3>{title}</h3>
      {(phase === "opening" || phase === "running") && <p>{copy.loginHint}</p>}
      {(info || phase === "opening") && (
        <div className="ai-console">
          <Suspense fallback={<Spinner />}>
            {info ? <Console key={info.terminalId} info={info} /> : <Spinner />}
          </Suspense>
        </div>
      )}
      {phase === "checking" && (
        <div className="f k2 ai-gap" role="status">
          <Spinner />
          {copy.checking}
        </div>
      )}
      {error && (
        <div className="rd" role="alert">
          {error}
        </div>
      )}
      <div className="bs">
        <Button size="lg" disabled={phase === "closing"} onClick={cancel}>
          {copy.cancel}
        </Button>
        {phase === "failed" && (
          <Button size="lg" kind="primary" onClick={() => void attempt.retry()}>
            {copy.tryAgain}
          </Button>
        )}
      </div>
    </Sheet>
  );
}

import type { AppSettings, NativeEnginePort, Response } from "@olivercode/contracts";
import { useEffect, useState } from "react";
import { useClient } from "../../app/client.tsx";
import { errorCode } from "../../composer/text.ts";
import { Button, Spinner } from "../../kit/basic.tsx";
import { Sheet, useToast } from "../../kit/overlay.tsx";
import { choice } from "./Controls.tsx";
import { bytes } from "./catalog.ts";
import { shared, words as w } from "./text.ts";
import type { usePreferences } from "./useAction.ts";

type Days = AppSettings["keepStepsDays"];
type Estimate = Extract<Response, { type: "step_estimate" }>;
type Preferences = ReturnType<typeof usePreferences>;

function estimate(
  engine: NativeEnginePort,
  days: 30 | 90 | undefined,
  done: (value: Estimate) => void,
  fail: (error: unknown) => void,
) {
  const requestId = crypto.randomUUID();
  let pending = true;
  void engine.request({ type: "step_estimate", requestId, days }).then(
    (r) => {
      if (!pending) return;
      pending = false;
      if (
        r.type === "step_estimate" &&
        r.requestId === requestId &&
        !r.cancelled &&
        (!days || days === r.days)
      )
        done(r);
      else fail(new Error("invalid_response"));
    },
    (e) => {
      if (pending) fail(e);
      pending = false;
    },
  );
  return () => {
    if (!pending) return;
    pending = false;
    void engine.request({ type: "cancel_step_estimate", requestId }).catch(() => {});
  };
}
export function useStepRetention({ save, saving, settings }: Preferences, active: boolean) {
  const { engine } = useClient();
  const toast = useToast();
  const [supported, setSupported] = useState(false);
  const [next, setNext] = useState<30 | 90>();
  const [result, setResult] = useState<Estimate>();
  const current = settings.keepStepsDays;
  useEffect(() => {
    if (!active) {
      setNext(undefined);
      return;
    }
    // Older engines do not implement the estimate. Never offer destructive cleanup without it.
    return estimate(
      engine,
      undefined,
      () => setSupported(true),
      () => setSupported(false),
    );
  }, [engine, active]);
  useEffect(() => {
    if (!next || !active) return;
    return estimate(engine, next, setResult, (e) => {
      setNext(undefined);
      if (errorCode(e) === "not_implemented") setSupported(false);
      else toast(w.stepsError);
    });
  }, [next, engine, active, toast]);
  if (!active || !supported) return [];
  const change = (days: Days) => {
    if (days === current || saving) return;
    if (!days || (current && days > current)) {
      void save({ keepStepsDays: days });
      return;
    }
    setResult(undefined);
    setNext(days);
  };
  const control = choice<Days>(
    w.keepSteps,
    current,
    [
      [30, w.days(30)],
      [90, w.days(90)],
      [0, w.forever],
    ],
    change,
  );
  if (!next) return [control];
  const close = () => {
    if (!saving) setNext(undefined);
  };
  return [
    {
      ...control,
      content: (
        <>
          {control.content}
          <Sheet label={w.stepsTitle(next)} onClose={close}>
            <h3>{w.stepsTitle(next)}</h3>
            <p>{w.stepsBody}</p>
            <p role="status" className="f n">
              {result ? (
                w.stepsSize(result.count, bytes(result.bytes))
              ) : (
                <>
                  <Spinner />
                  {w.stepsEstimate}
                </>
              )}
            </p>
            <div className="bs">
              <Button disabled={saving} onClick={close}>
                {shared.cancel}
              </Button>
              <Button
                kind="danger"
                disabled={!result || saving}
                onClick={async () => {
                  if (result?.days === next && (await save({ keepStepsDays: next })))
                    setNext(undefined);
                }}
              >
                {w.stepsSave}
              </Button>
            </div>
          </Sheet>
        </>
      ),
    },
  ];
}

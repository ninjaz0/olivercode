import type { ReactNode } from "react";
import { Button, Icon, Spinner } from "../../kit/basic.tsx";
import { Sheet } from "../../kit/overlay.tsx";
import { shared } from "./text.ts";

export interface Confirmation {
  title: string;
  body: string;
  detail?: string;
  confirm: string;
  danger?: boolean;
}

export function Confirm({
  info,
  busy,
  onClose,
  onConfirm,
  children,
}: {
  info: Confirmation;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  return (
    <Sheet
      label={info.title}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <span className={info.danger ? "rd" : "bl"}>
        <Icon name={info.danger ? "info" : "shield"} size="l" />
      </span>
      <h3>{info.title}</h3>
      <p>{info.body}</p>
      {info.detail && (
        <div className="path m" style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>
          {info.detail}
        </div>
      )}
      {children}
      <div className="bs">
        <Button disabled={busy} onClick={onClose}>
          {shared.cancel}
        </Button>
        <Button disabled={busy} kind={info.danger ? "danger" : "primary"} onClick={onConfirm}>
          {busy && <Spinner />}
          {info.confirm}
        </Button>
      </div>
    </Sheet>
  );
}

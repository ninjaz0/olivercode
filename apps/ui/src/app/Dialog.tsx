import type { ReactNode } from "react";
import { Button, Spinner } from "../kit/basic.tsx";
import type { IconName } from "../kit/icons.ts";
import { Sheet } from "../kit/overlay.tsx";
import { Avatar } from "./shared.tsx";
import { text } from "./text.ts";

export function Dialog({
  title,
  quit,
  icon,
  body,
  children,
  cancel = text.cancel,
  confirm,
  danger,
  busy,
  disabled,
  onClose,
  onConfirm,
}: {
  title: string;
  quit?: boolean;
  icon?: IconName;
  body?: string;
  children?: ReactNode;
  cancel?: string;
  confirm?: string;
  danger?: boolean;
  busy: boolean;
  disabled?: boolean;
  onClose: () => void;
  onConfirm?: () => void;
}) {
  return (
    <Sheet
      label={title}
      quit={quit}
      onClose={() => {
        if (!busy) onClose();
      }}
      className="oc-dialog"
    >
      {icon && <Avatar large icon={icon} />}
      <h3>{title}</h3>
      {body && <p>{body}</p>}
      {children}
      <div className="bs">
        <Button size="lg" onClick={onClose} disabled={busy}>
          {cancel}
        </Button>
        {confirm && (
          <Button
            size="lg"
            kind={danger ? "danger" : "primary"}
            disabled={busy || disabled}
            onClick={onConfirm}
          >
            {busy ? <Spinner /> : null}
            {confirm}
          </Button>
        )}
      </div>
    </Sheet>
  );
}

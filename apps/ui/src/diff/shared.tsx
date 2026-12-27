import type { Change, Skip } from "@olivercode/contracts";
import type { ReactNode } from "react";
import { Icon } from "../kit/basic.tsx";
import { PathLabel } from "../pages/task/PathLabel.tsx";
import { displayPath } from "../pages/task/path.ts";
import { visiblePath } from "./display.ts";
import { text } from "./text.ts";

export function FileName({
  file,
  cwd,
  full = false,
}: {
  file: { path: string; oldPath?: string };
  cwd: string;
  full?: boolean;
}) {
  const path = visiblePath(displayPath(cwd, file.path));
  const old = file.oldPath && visiblePath(displayPath(cwd, file.oldPath));
  const title = old ? [old, path].join(" → ") : path;
  if (!full && !old) return <PathLabel path={file.path} cwd={cwd} />;
  return (
    <span className={full ? "oc-path" : "oc-rename f"} title={title}>
      {file.oldPath && (
        <>
          <PathLabel path={file.oldPath} cwd={cwd} title={title} full={full} /> →{" "}
        </>
      )}
      <PathLabel path={file.path} cwd={cwd} title={title} full={full} />
    </span>
  );
}
const tags = { added: "A", modified: "M", deleted: "D", renamed: "R" };
export function Tag({ kind }: { kind: Change["kind"] }) {
  return <span className={`tag ${tags[kind]}`}>{text.kind[kind]}</span>;
}
export function Skipped({ files, cwd }: { files: Skip[]; cwd: string }) {
  if (!files.length) return null;
  return (
    <div className="oc-skips t12">
      <b>{text.skipTitle}</b>
      {files.map((f) => (
        <div className="pk" key={JSON.stringify([f.path, f.reason])}>
          <FileName full cwd={cwd} file={f} />
          <span className="sp" />
          <span>{text.skipped[f.reason]}</span>
        </div>
      ))}
    </div>
  );
}
export function Check({
  checked,
  onChange,
  children,
  className = "pk",
  label,
  disabled,
}: {
  checked: boolean;
  onChange: () => void;
  children: ReactNode;
  className?: string;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <label className={`oc-check ${className}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={label}
        onChange={onChange}
      />
      <span className="cb">
        <Icon name="check" />
      </span>
      {children}
    </label>
  );
}

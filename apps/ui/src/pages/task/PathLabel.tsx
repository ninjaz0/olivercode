import { visiblePath } from "../../diff/display.ts";
import { cx } from "../../kit/cx.ts";
import { projectPath } from "./path.ts";
import { visible } from "./schema.ts";
import { t } from "./shared/text.ts";
import "./path.css";

export function PathLabel({
  cwd,
  path,
  full,
  warnOutside,
  className,
  title,
}: {
  cwd?: string;
  path: string;
  full?: boolean;
  warnOutside?: boolean;
  className?: string;
  title?: string;
}) {
  const relative = cwd ? projectPath(cwd, path) : undefined;
  const value = visible(visiblePath(relative ?? path));
  if (full || warnOutside)
    return (
      <bdi className={cx("oc-full-path", className)} dir="ltr">
        {warnOutside && !relative && <strong className="rd">{t.outOfProject}</strong>}
        {value}
      </bdi>
    );
  const split = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\")) + 1;
  const name = value.slice(split);
  // Shrink the directory first. Even a one-word file name keeps its ending.
  const end =
    name.length > 8
      ? Array.from(name)
          .slice(name.length > 14 ? -7 : -4)
          .join("")
      : "";
  return (
    <bdi dir="ltr" className={cx("oc-short-path", className)} title={title || value}>
      {split > 0 && <span className="el">{value.slice(0, split)}</span>}
      <span className="oc-name">
        <span className="el">{end ? name.slice(0, -end.length) : name}</span>
        {end && <span>{end}</span>}
      </span>
    </bdi>
  );
}

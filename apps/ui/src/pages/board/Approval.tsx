import type { Approval, Entry, Task } from "@olivercode/contracts";
import {
  createContext,
  type Dispatch,
  memo,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { go } from "../../app/route.ts";
import { baseName } from "../../composer/model.ts";
import { Button, Icon, Spinner } from "../../kit/basic.tsx";
import { hasLayer, Sheet } from "../../kit/overlay.tsx";
import { shared } from "../settings/text.ts";
import { scopeText } from "../task/Helpers/Grants.tsx";
import { h } from "../task/Helpers/text.ts";
import { PathLabel } from "../task/PathLabel.tsx";
import { relativeLabel } from "../task/path.ts";
import { approvalSummary, approvalWarning, singleOption, visibleText } from "./model.ts";
import { t } from "./text.ts";
import { useReply } from "./useRequest.ts";

type ApprovalEntry = Extract<Entry, { kind: "approval" }>;
type DetailsRef = RefObject<HTMLElement | null>;

// A summary can only offer direct approval while this exact request is fully
// visible in its cell. A replacement with the same request ID needs a fresh view.
type VisibleCells = Map<Approval, HTMLElement>;
const Cells = createContext<[VisibleCells, Dispatch<SetStateAction<VisibleCells>>] | null>(null);

export function ApprovalProvider({ children }: { children: ReactNode }) {
  const cells = useState<VisibleCells>(() => new Map());
  return <Cells value={cells}>{children}</Cells>;
}

interface DetailsProps {
  approval: Approval;
  cwd: string;
  box: DetailsRef;
}

export function ApprovalSummary({ approval, cwd, box }: DetailsProps) {
  const { paths, warning, command } = approvalSummary(approval, cwd);
  return (
    <article ref={box} className="board-approval board-summary need">
      <h4>{visibleText(relativeLabel(cwd, approval.title)) || t.waitApproval}</h4>
      {approval.scope && <p>{scopeText(approval.scope)}</p>}
      {warning && <strong className="rd">{warning}</strong>}
      {paths.map((path) => (
        <PathLabel key={path} path={path} cwd={cwd} className="k2" warnOutside />
      ))}
      {command && (
        <pre dir="ltr" className="m" title={t.command}>
          {visibleText(command)}
        </pre>
      )}
    </article>
  );
}

export const ApprovalDetails = memo(function ApprovalDetails({
  approval: a,
  cwd,
  box,
}: DetailsProps) {
  const warning = approvalWarning(a, cwd);
  return (
    <article ref={box} className="board-approval need">
      <h4>
        <Icon name="shield" size="s" />
        <span>{visibleText(relativeLabel(cwd, a.title)) || t.waitApproval}</span>
        <span className="board-folder k2">
          {a.toolKind && <span>{t.toolNames.get(a.toolKind) ?? visibleText(a.toolKind)} · </span>}
          <bdi dir="ltr" className="m" title={visibleText(cwd)}>
            {visibleText(baseName(cwd))}
          </bdi>
        </span>
      </h4>
      {warning && <strong className="rd">{warning}</strong>}
      {a.scope && (
        <p>
          {scopeText(a.scope)} · <bdi>{visibleText(a.scope.projectDir)}</bdi> · {h.grantHint}
        </p>
      )}
      {[...new Set(a.paths)].map((p) => (
        <div className="board-path" key={p}>
          <Icon name="file" size="s" />
          <PathLabel path={p} cwd={cwd} warnOutside />
        </div>
      ))}
      {a.command && (
        <pre dir="ltr" className="m" title={t.command}>
          {visibleText(a.command)}
        </pre>
      )}
      {a.diffs.map((d, i) => (
        <section key={JSON.stringify([d.path, i + 1])}>
          <PathLabel path={d.path} cwd={cwd} className="b" warnOutside />
          {d.oldText != null && (
            <>
              <div className="rd">{t.before}</div>
              <pre dir="ltr" className="m">
                {visibleText(d.oldText)}
              </pre>
            </>
          )}
          <div className="gr">{t.after}</div>
          <pre dir="ltr" className="m">
            {visibleText(d.newText)}
          </pre>
        </section>
      ))}
      {a.rawInput && (
        <>
          <span className="k2">{t.raw}</span>
          <pre dir="ltr" className="m">
            {visibleText(a.rawInput)}
          </pre>
        </>
      )}
    </article>
  );
});

function fullyVisible(el: HTMLElement | null) {
  if (
    !el?.isConnected ||
    !el.clientHeight ||
    !el.clientWidth ||
    el.scrollWidth > el.clientWidth ||
    el.scrollHeight > el.clientHeight
  )
    return false;
  const rect = el.getBoundingClientRect();
  if (rect.top < 0 || rect.left < 0 || rect.right > innerWidth || rect.bottom > innerHeight)
    return false;
  for (let p = el.parentElement; p; p = p.parentElement) {
    const style = getComputedStyle(p);
    const bounds = p.getBoundingClientRect();
    if (style.overflowY !== "visible" && (rect.top < bounds.top || rect.bottom > bounds.bottom))
      return false;
    if (style.overflowX !== "visible" && (rect.left < bounds.left || rect.right > bounds.right))
      return false;
  }
  return true;
}

function useVisible(box: DetailsRef, approval: Approval) {
  const [visible, setVisible] = useState<Approval>();
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([observation]) => {
        setVisible(observation?.intersectionRatio === 1 && fullyVisible(el) ? approval : undefined);
      },
      { threshold: 1 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [box, approval]);
  return visible === approval;
}

function Review({
  task,
  entry,
  onClose,
}: {
  task: Task;
  entry: ApprovalEntry;
  onClose: () => void;
}) {
  const { send, busy } = useReply(task, entry);
  const box = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLElement>(null);
  const [atEnd, setAtEnd] = useState(false);
  const [checked, setChecked] = useState(false);
  const approval = entry.approval;
  const allow = singleOption(approval, "allow_once");
  const deleting = approval.toolKind?.toLowerCase() === "delete";
  const complete = useVisible(box, approval);
  const warning = approvalWarning(approval, task.workDir);
  function bottom() {
    const area = scroll.current;
    return (
      !!area &&
      area.scrollWidth <= area.clientWidth &&
      area.scrollTop + area.clientHeight >= area.scrollHeight - 1
    );
  }
  function approve() {
    if (!allow || warning || !(fullyVisible(box.current) || (checked && bottom()))) return;
    void send({ type: "approve", optionId: allow.optionId }).then((ok) => {
      if (ok) onClose();
    });
  }
  return (
    <Sheet width={660} label={t.reviewTitle} onClose={onClose} className="board-review">
      <h3>{t.reviewTitle}</h3>
      <section
        ref={scroll}
        className="board-review-scroll"
        aria-label={t.reviewTitle}
        onScroll={() => {
          setAtEnd(bottom());
          if (!bottom()) setChecked(false);
        }}
      >
        <ApprovalDetails approval={approval} cwd={task.workDir} box={box} />
      </section>
      {!complete &&
        allow &&
        !warning &&
        (atEnd ? (
          <label className="f">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
            />
            {t.reviewed}
          </label>
        ) : (
          <span className="k2">{t.reviewHint}</span>
        ))}
      <div className="bs">
        <Button onClick={onClose}>{shared.cancel}</Button>
        {allow && !warning && (
          <Button
            disabled={busy || (!complete && !checked)}
            kind={deleting ? "danger" : "primary"}
            onClick={approve}
          >
            {busy && <Spinner />}
            {deleting ? t.delete : t.allow}
          </Button>
        )}
      </div>
    </Sheet>
  );
}

export function ApprovalActions({
  task,
  entry,
  box,
  compact,
}: {
  task: Task;
  entry: ApprovalEntry;
  box: DetailsRef;
  compact?: boolean;
}) {
  const { busy, send } = useReply(task, entry);
  const [review, setReview] = useState<ApprovalEntry>();
  const approval = entry.approval;
  const visible = useVisible(box, approval);
  const cells = useContext(Cells);
  const full = cells?.[0].get(approval);
  const update = cells?.[1];
  useLayoutEffect(() => {
    const el = box.current;
    if (!compact || !update || !visible || !el) return;
    update((prev) => new Map(prev).set(approval, el));
    return () => {
      update((prev) => {
        const next = new Map(prev);
        next.delete(approval);
        return next;
      });
    };
  }, [approval, box, compact, update, visible]);
  const reject = singleOption(approval, "reject_once");
  const allow = singleOption(approval, "allow_once");
  const warning = approvalWarning(approval, task.workDir);
  const deleting = approval.toolKind?.toLowerCase() === "delete";
  function accept() {
    if (!allow || warning || hasLayer()) return;
    // Layout may have changed before the intersection observer delivered its callback.
    if (!fullyVisible(box.current) || (!compact && !fullyVisible(full ?? null)))
      return setReview(entry);
    void send({ type: "approve", optionId: allow.optionId });
  }
  return (
    <>
      {compact && (
        <>
          <b className="am el">{warning ?? t.waitApproval}</b>
          <span className="sp" />
        </>
      )}
      {busy && <Spinner />}
      {reject && (
        <Button
          size="sm"
          disabled={busy}
          onClick={() => void send({ type: "approve", optionId: reject.optionId })}
        >
          {t.deny}
        </Button>
      )}
      {warning || !allow ? (
        <Button size="sm" kind="outline" onClick={() => go({ page: "task", taskId: task.taskId })}>
          {t.open}
        </Button>
      ) : visible && (compact || full) ? (
        <Button
          key="allow"
          disabled={busy}
          size="sm"
          kind={deleting ? "danger" : "primary"}
          onClick={accept}
        >
          {deleting ? t.delete : t.allow}
        </Button>
      ) : (
        <Button
          key="review"
          size="sm"
          kind="outline"
          disabled={busy}
          onClick={() => setReview(entry)}
        >
          {t.review}
        </Button>
      )}
      {review === entry && (
        <Review task={task} entry={entry} onClose={() => setReview(undefined)} />
      )}
    </>
  );
}

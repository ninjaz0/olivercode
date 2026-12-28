import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { direction } from "./direction.ts";
import { t } from "./text.ts";

export const FindText = createContext<{ term: string; occurrence: number } | undefined>(undefined);
export const QuotePage = createContext<number | undefined>(undefined);
const size = 16384;
export function LongText({
  text,
  renderSlice,
}: {
  text: string;
  renderSlice?: (start: number, end: number) => ReactNode;
}) {
  const [page, setPage] = useState(0);
  const pages = Math.ceil(text.length / size);
  const target = useContext(FindText);
  const position = useMemo(() => {
    if (!target) return -1;
    const textLower = text.toLowerCase(),
      term = target.term.toLowerCase();
    let pos = -term.length;
    for (let n = 0; n <= target.occurrence; n++) {
      pos = textLower.indexOf(term, pos + term.length);
      if (pos < 0) break;
    }
    return pos;
  }, [target, text]);
  const useChunk = useContext(QuotePage);
  useLayoutEffect(() => {
    if (useChunk !== undefined) setPage(useChunk);
  }, [useChunk]);
  const at = position >= 0 ? Math.floor(position / size) : Math.min(pages - 1, page);
  function start(index: number) {
    const i = index * size;
    return /[\uDC00-\uDFFF]/.test(text[i] ?? "") ? i - 1 : i;
  }
  return (
    <div className="say oc-say">
      <div className="f t12 k2" data-skip-copy="">
        <button type="button" className="btn sm" disabled={!at} onClick={() => setPage(at - 1)}>
          {t.prev}
        </button>
        {t.longText} {at + 1} / {pages}
        <button
          type="button"
          className="btn sm"
          disabled={at + 1 >= pages}
          onClick={() => setPage(at + 1)}
        >
          {t.next}
        </button>
      </div>
      <div
        dir={direction(text.slice(start(at), start(at + 1)))}
        data-chunk={at}
        style={{ whiteSpace: "pre-wrap" }}
      >
        {position >= 0 && target ? (
          <>
            {text.slice(start(at), position)}
            <mark>{text.slice(position, position + target.term.length)}</mark>
            {text.slice(position + target.term.length, start(at + 1))}
          </>
        ) : renderSlice ? (
          renderSlice(start(at), start(at + 1))
        ) : (
          text.slice(start(at), start(at + 1))
        )}
      </div>
    </div>
  );
}

import { memo } from "react";
import Markdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { useClient } from "../../app/client.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { useFormatted } from "../../render/Formula.tsx";
import { CopyTable } from "./CopyAnswer.tsx";
import { LongText } from "./LongText.tsx";
import { t } from "./text.ts";
import { safeUrl } from "./timeline.ts";
export const MarkdownText = memo(function MarkdownText({ text }: { text: string }) {
  const formatted = useFormatted(text);
  const { shell } = useClient();
  const toast = useToast();
  if (text.length > 32768) return <LongText text={text} renderSlice={formatted.page} />;
  return (
    <div className="say oc-say">
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        skipHtml
        urlTransform={(url) => safeUrl(url) ?? ""}
        components={{
          table: ({ children }) => <CopyTable>{children}</CopyTable>,
          a: ({ href, children }) => {
            const url = href && safeUrl(href);
            return url ? (
              <button
                className="bl oc-link"
                type="button"
                title={url}
                onClick={() => void shell.openUrl({ url }).catch(() => toast(t.openFailed))}
              >
                {children}
              </button>
            ) : (
              children
            );
          },
          img: ({ alt }) => <>{alt}</>,
          code: formatted.code,
          h1: ({ children }) => <h3>{children}</h3>,
          h2: ({ children }) => <h3>{children}</h3>,
        }}
      >
        {formatted.markdown}
      </Markdown>
    </div>
  );
});
export function useCopy() {
  const toast = useToast();
  return async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t.copied);
    } catch {
      toast(t.copyFailed);
    }
  };
}

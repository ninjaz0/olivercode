import { memo } from "react";
import Markdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { useClient } from "../../app/client.tsx";
import { currentRoute, go } from "../../app/route.ts";
import { useSettings } from "../../app/settings.tsx";
import { useToast } from "../../kit/overlay.tsx";
import { linkRoute } from "../../panels/WebPanel/address.ts";
import { useFormatted } from "../../render/Formula.tsx";
import { openRepository } from "../git/links.ts";
import { CopyTable } from "./CopyAnswer.tsx";
import { typography } from "./direction.ts";
import { LongText } from "./LongText.tsx";
import { t } from "./text.ts";
import { safeUrl } from "./timeline.ts";
import { pageBlocks } from "./webpage.ts";
export const MarkdownText = memo(function MarkdownText({ text }: { text: string }) {
  const formatted = useFormatted(text);
  const { shell } = useClient();
  const toast = useToast();
  const { settings } = useSettings();
  if (text.length > 32768) return <LongText text={text} renderSlice={formatted.page} />;
  return (
    <div className="say oc-say">
      <Markdown
        remarkPlugins={[remarkGfm, pageBlocks]}
        rehypePlugins={[rehypeSanitize, typography]}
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
                onClick={() => {
                  const r = currentRoute();
                  if (openRepository(url, r.page === "task" ? r.taskId : undefined)) return;
                  const target = linkRoute(
                    url,
                    r.page === "task" ? r.taskId : undefined,
                    settings.browser.links,
                  );
                  if (target) go(target);
                  else void shell.openUrl({ url }).catch(() => toast(t.openFailed));
                }}
              >
                {children}
              </button>
            ) : (
              children
            );
          },
          img: ({ alt }) => <>{alt}</>,
          code: formatted.code,
          h1: ({ children, dir }) => <h3 dir={dir}>{children}</h3>,
          h2: ({ children, dir }) => <h3 dir={dir}>{children}</h3>,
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

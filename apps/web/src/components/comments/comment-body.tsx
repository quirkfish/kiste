import { Component, lazy, type ReactNode, Suspense, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { COMMENT_MARKDOWN_MAX_CHARS, commentPreview } from "@/lib/comment-preview";

// react-markdown with remark-gfm lives in the Markdown viewer's chunk: until it has loaded, the text is shown plain.
const MarkdownView = lazy(() => import("@/components/asset-detail/markdown-view"));

const plain = (text: string) => <p className="whitespace-pre-wrap break-words text-sm">{text}</p>;

/**
 * Shows the text plain if rendering the Markdown throws (#28: a pathological comment may still exhaust the parser in
 * the browser); the rest of the page stays usable.
 */
class PlainOnError extends Component<{ text: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? plain(this.props.text) : this.props.children;
  }
}

/**
 * A comment's text as Markdown (plain, no raw HTML, `@handle` highlighted, nesting limited). `mentions` are the
 * handles the server recognized; when absent (preview) every mention counts. A long comment shows only its start with
 * "Show more" (#28); expanded, a text longer than `COMMENT_MARKDOWN_MAX_CHARS` stays plain.
 */
export function CommentBody({ text, mentions }: { text: string; mentions?: readonly string[] }) {
  const { t } = useTranslation();
  const preview = useMemo(() => commentPreview(text), [text]);
  const [open, setOpen] = useState(false);
  const id = useId();
  const shown = open || preview === undefined ? text : preview;
  return (
    <div>
      <div id={id}>
        {shown.length > COMMENT_MARKDOWN_MAX_CHARS ? (
          plain(shown)
        ) : (
          <PlainOnError key={shown} text={shown}>
            <Suspense fallback={plain(shown)}>
              <MarkdownView compact text={shown} mentions={mentions} />
            </Suspense>
          </PlainOnError>
        )}
      </div>
      {preview !== undefined && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="mt-0.5 rounded-sm font-medium text-foreground text-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring max-lg:min-h-11"
        >
          {open ? t("comments.less") : t("comments.more")}
        </button>
      )}
    </div>
  );
}

import { lazy, Suspense } from "react";

// react-markdown with remark-gfm lives in the Markdown viewer's chunk: until it has loaded, the text is shown plain.
const MarkdownView = lazy(() => import("@/components/asset-detail/markdown-view"));

/**
 * A comment's text as Markdown (plain, no raw HTML, `@handle` highlighted). `mentions` are the handles the server
 * recognized; when absent (preview) every mention counts.
 */
export function CommentBody({ text, mentions }: { text: string; mentions?: readonly string[] }) {
  return (
    <Suspense fallback={<p className="whitespace-pre-wrap break-words text-sm">{text}</p>}>
      <MarkdownView compact text={text} mentions={mentions} />
    </Suspense>
  );
}

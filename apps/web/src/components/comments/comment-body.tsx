import { lazy, Suspense } from "react";

// react-markdown mit remark-gfm steckt im Chunk des Markdown-Viewers: Bis er da ist, steht der Text schlicht da.
const MarkdownView = lazy(() => import("@/components/asset-detail/markdown-view"));

/**
 * Text eines Kommentars als Markdown (schlicht, ohne rohes HTML, `@handle` hervorgehoben). `mentions` sind die
 * Handles, die der Server erkannt hat; ohne Angabe (Vorschau) gilt jede Erwähnung.
 */
export function CommentBody({ text, mentions }: { text: string; mentions?: readonly string[] }) {
  return (
    <Suspense fallback={<p className="whitespace-pre-wrap break-words text-sm">{text}</p>}>
      <MarkdownView compact text={text} mentions={mentions} />
    </Suspense>
  );
}

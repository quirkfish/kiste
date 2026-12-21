// Long comments are shortened until "Show more" (#28): a comment may have 20,000 characters, and every viewer's browser
// parses what it shows.

/** A comment longer than this many characters or lines shows only its start at first. */
export const COMMENT_PREVIEW_CHARS = 1500;
export const COMMENT_PREVIEW_LINES = 20;

/**
 * An expanded comment longer than this shows as plain text, not Markdown: parsing alone can take seconds for a crafted
 * 20,000 characters of nested emphasis, and the depth limit only applies after parsing.
 */
export const COMMENT_MARKDOWN_MAX_CHARS = 10_000;

/**
 * The start of a long comment for the collapsed view, ending in "…": at most `COMMENT_PREVIEW_LINES` lines and
 * `COMMENT_PREVIEW_CHARS` characters, cut at the last line break before that if there is one in the second half.
 * `undefined` if the comment fits as it is.
 */
export function commentPreview(text: string): string | undefined {
  const end = Math.min(text.length, COMMENT_PREVIEW_CHARS);
  let lines = 0;
  for (let i = 0; i < end; i++) {
    if (text[i] === "\n" && ++lines === COMMENT_PREVIEW_LINES) {
      return text.slice(i).trim() ? `${text.slice(0, i).trimEnd()} …` : undefined;
    }
  }
  if (end >= text.length) return undefined;
  const lineEnd = text.lastIndexOf("\n", end - 1);
  const cut = lineEnd > end / 2 ? lineEnd : end;
  return `${text.slice(0, cut).trimEnd()} …`;
}

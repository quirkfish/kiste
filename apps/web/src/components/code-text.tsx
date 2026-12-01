import { Fragment } from "react";

/** A translated sentence in which text between backticks appears as code (`kiste init`). */
export function CodeText({ text }: { text: string }) {
  return text.split("`").map((part, i) =>
    // Odd pieces were between backticks.
    i % 2 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: fixed pieces of a sentence without their own identity
      <code key={i} className="rounded bg-secondary px-1 font-mono text-foreground text-xs">
        {part}
      </code>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: fixed pieces of a sentence without their own identity
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

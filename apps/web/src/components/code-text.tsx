import { Fragment } from "react";

/** Ein übersetzter Satz, in dem was zwischen Backticks steht als Code erscheint (`kiste init`). */
export function CodeText({ text }: { text: string }) {
  return text.split("`").map((part, i) =>
    // Ungerade Stücke standen zwischen Backticks.
    i % 2 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: feste Stücke eines Satzes ohne eigene Identität
      <code key={i} className="rounded bg-secondary px-1 font-mono text-foreground text-xs">
        {part}
      </code>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: feste Stücke eines Satzes ohne eigene Identität
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

// A parser module for `ParserOptions.parser` (#11): it never returns and never yields, like a parser stuck in
// catastrophic backtracking.
export function parseFile(): never {
  for (;;) {
    // Synchronous on purpose: nothing but `terminate()` stops it.
  }
}
export const parsePreview = parseFile;

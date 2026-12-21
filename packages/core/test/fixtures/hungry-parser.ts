// A parser module for `ParserOptions.parser` (#11): it allocates without bound, like a file that decompresses forever.
export function parseFile(): never {
  const kept: string[][] = [];
  for (let i = 0; ; i++) kept.push(Array.from({ length: 100_000 }, (_, j) => `${i}-${j}`));
}
export const parsePreview = parseFile;

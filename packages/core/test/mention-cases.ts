/**
 * Mentions in comments (Markdown) and the handles they yield: for the parser in `@kiste/core/mentions`
 * (`src/mentions.test.ts`) and the highlighting in the web UI (`apps/web/src/mentions.test.tsx`, reads this file through
 * its relative path), which checks with the same table that it highlights exactly these places.
 */
export const MENTION_CASES: [string, string[]][] = [
  ["Hello @alex and @Anna-B!", ["alex", "anna-b"]],
  ["@alex, @alex and @ALEX", ["alex"]],
  ["(@comfy-bot) please", ["comfy-bot"]],
  ["End: @alex- @anna.", ["alex", "anna"]],
  ["**@alex** and _@anna_", ["alex", "anna"]],
  ["@alex/@anna please", ["alex", "anna"]],
  // No falling back to the start of a word that is not a handle (the umlaut is deliberately non-ASCII).
  ["@foo-bar_x @alex_x @alexäx @foo--bar @-x", []],
  [`@${"a".repeat(33)} @${"b".repeat(32)}`, ["b".repeat(32)]],
  // Email addresses, package names, domains and file names.
  ["mail@alex.org, <anna@host.org>, @alex@host", []],
  ["npm i @kiste/core @types/node", []],
  ["@host.org and @image.png", []],
  // URLs, including autolinked ones, and links with their text.
  ["https://example.com/@alex and www.example.com/@anna", []],
  ["<https://example.com/@alex> [@anna](https://example.com) ![@bot](b.png)", []],
  // Code: span and block, indented and fenced.
  ["`@alex` and ``a `@anna` b``", []],
  ["```\n@alex\n```\n\n~~~md\n@anna\n~~~", []],
  ["Paragraph\n\n    @alex in a code block\n\n@anna", ["anna"]],
  // What is not code counts: an unclosed backtick, a list, a quote, a table.
  ["`@alex without an end", ["alex"]],
  ["- @alex\n> @anna\n\n| a |\n| - |\n| @bot |", ["alex", "anna", "bot"]],
  // An escaped @ stays one.
  ["\\@alex", ["alex"]],
];

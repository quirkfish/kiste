/**
 * Erwähnungen in Kommentaren (Markdown) und die Handles, die sie ergeben: für den Parser in `@kiste/core/mentions`
 * (`src/mentions.test.ts`) und die Hervorhebung der Web-UI (`apps/web/src/mentions.test.tsx`, liest diese Datei über
 * ihren relativen Pfad), die mit derselben Tabelle prüft, dass sie genau diese Stellen hervorhebt.
 */
export const MENTION_CASES: [string, string[]][] = [
  ["Hallo @rainer und @Anna-B!", ["rainer", "anna-b"]],
  ["@rainer, @rainer und @RAINER", ["rainer"]],
  ["(@comfy-bot) bitte", ["comfy-bot"]],
  ["Ende: @rainer- @anna.", ["rainer", "anna"]],
  ["**@rainer** und _@anna_", ["rainer", "anna"]],
  ["@rainer/@anna bitte", ["rainer", "anna"]],
  // Kein Zurückfallen auf den Anfang eines Worts, das kein Handle ist.
  ["@foo-bar_x @rainer_x @raineräx @foo--bar @-x", []],
  [`@${"a".repeat(33)} @${"b".repeat(32)}`, ["b".repeat(32)]],
  // E-Mail-Adressen, Paketnamen, Domains und Dateinamen.
  ["mail@rainer.de, <anna@host.de>, @rainer@host", []],
  ["npm i @kiste/core @types/node", []],
  ["@host.de und @bild.png", []],
  // Adressen, auch automatisch erkannte, und Links samt Text.
  ["https://example.com/@rainer und www.example.com/@anna", []],
  ["<https://example.com/@rainer> [@anna](https://example.com) ![@bot](b.png)", []],
  // Code: Span und Block, eingerückt und mit Zaun.
  ["`@rainer` und ``a `@anna` b``", []],
  ["```\n@rainer\n```\n\n~~~md\n@anna\n~~~", []],
  ["Absatz\n\n    @rainer im Codeblock\n\n@anna", ["anna"]],
  // Was kein Code ist, zählt: ein offener Backtick, eine Liste, ein Zitat, eine Tabelle.
  ["`@rainer ohne Ende", ["rainer"]],
  ["- @rainer\n> @anna\n\n| a |\n| - |\n| @bot |", ["rainer", "anna", "bot"]],
  // Ein maskiertes @ bleibt eins.
  ["\\@rainer", ["rainer"]],
];

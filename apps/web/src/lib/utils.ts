import { createCn } from "cn/config";

/**
 * Klassen zusammenführen (clsx + tailwind-merge), mit den eigenen Formen und der Kante aus `index.css` (ADR 0029).
 * Ohne diese Angaben kennt der Merger `rounded-button`, `rounded-button-sm` usw. nicht als Radius und lässt beide
 * stehen (im CSS gewinnt dann die spätere Regel der Datei, nicht die spätere Klasse), und `shadow-edge` hielte er für
 * eine Schattenfarbe. Alle Bausteine importieren `cn` von hier, nie direkt aus dem Paket.
 */
export const cn = createCn({
  extend: {
    theme: {
      radius: ["tile", "panel", "row", "button", "button-sm", "field", "pill"],
      shadow: ["edge"],
    },
  },
});

// Tastenkürzel: welche Tasten eine Seite belegt und wann sie ruhen. Die Registrierung (Hook, Hilfe) steht in
// `components/shortcuts.tsx`; hier liegt nur, was sich ohne React prüfen lässt.

/** Ein Tastenkürzel: `key` ist `KeyboardEvent.key` (`c`, `?`), `description` ein Schlüssel der Übersetzungen. */
export type Shortcut = { key: string; description: string; handler: () => void };

/** Die Taste, die die Hilfe mit den Kürzeln der Seite öffnet. */
export const HELP_KEY = "?";

/** `<input>`-Arten, in die man nichts tippt: Tasten darin gehören weiter den Kürzeln. */
const NON_TEXT_INPUTS = "button checkbox color file image radio range reset submit";

/**
 * Wo Tasten nicht den Kürzeln gehören: Eingabefelder, `contenteditable`, Viewer-Bühnen (`role="application"`, sie
 * behandeln Pfeile und Zeichen selbst) sowie offene Dialoge, Menüs und Auswahllisten (die Seite dahinter ist
 * gesperrt, und ihre Tasten sind Navigation).
 */
const OWN_KEYS = [
  "textarea",
  "select",
  '[contenteditable]:not([contenteditable="false"])',
  '[role="textbox"]',
  '[role="combobox"]',
  '[role="application"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
].join(",");

function isTextInput(element: Element) {
  return (
    element instanceof HTMLInputElement &&
    !NON_TEXT_INPUTS.split(" ").includes(element.type.toLowerCase())
  );
}

/**
 * Gehört diese Taste nicht den Kürzeln? Das gilt für Tasten mit Strg, Meta oder Alt (Browser- und
 * Systemkürzel; Umschalt bleibt erlaubt, `?` braucht es), für Wiederholungen und Eingaben per IME, für Tasten,
 * die schon jemand behandelt hat, und für Tasten, die in einem Eingabefeld, einer Viewer-Bühne oder einem
 * Dialog ankommen.
 */
export function ignoresShortcuts(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.repeat) return true;
  if (event.ctrlKey || event.metaKey || event.altKey) return true;
  const { target } = event;
  if (!(target instanceof Element)) return false;
  return isTextInput(target) || target.closest(OWN_KEYS) !== null;
}

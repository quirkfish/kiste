// Tastenkürzel: welche Tasten eine Seite belegt und wann sie ruhen. Die Registrierung (Hook, Hilfe) steht in
// `components/shortcuts.tsx`; hier liegt nur, was sich ohne React prüfen lässt.

/** Ein Tastenkürzel: `key` ist `KeyboardEvent.key` (`c`, `?`), `description` ein Schlüssel der Übersetzungen. */
export type Shortcut = { key: string; description: string; handler: () => void };

/**
 * Ein Kürzel, das eine Viewer-Bühne selbst behandelt (`OWN_KEYS`: Auf ihr ruhen die Kürzel der Seite, also etwa `P` für
 * „Punkt setzen“ im Bild). Die Seite verteilt es nicht, die Hilfe führt es auf, und es teilt die Taste mit einem Kürzel
 * der Seite, ohne es zu verdecken (im Kandidaten-Set ist `p` auch „Passt“).
 */
export type StageShortcut = { key: string; description: string; stage: true };

/** Gehört das Kürzel einer Viewer-Bühne? */
export const isStageShortcut = (shortcut: Shortcut | StageShortcut): shortcut is StageShortcut =>
  "stage" in shortcut;

/** Die Taste, die die Hilfe mit den Kürzeln der Seite öffnet. */
export const HELP_KEY = "?";

/**
 * Tasten, die sich nicht als Zeichen schreiben lassen (`KeyboardEvent.key` → Schlüssel unter `shortcuts.keys` in den
 * Übersetzungen): In der Hilfe steht ihr Name oder Pfeil statt eines leeren Feldes oder eines Wortes wie `ArrowLeft`.
 */
export const KEY_NAMES: Readonly<Record<string, string>> = {
  " ": "space",
  Enter: "enter",
  Escape: "escape",
  ArrowLeft: "left",
  ArrowRight: "right",
};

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

/**
 * Wo Enter und Leertaste dem fokussierten Element gehören, weil sie es auslösen: Schaltflächen und Links (Enter),
 * Schaltflächen, Kästchen und Auswahlknöpfe (Leertaste). Ein Kürzel auf diesen Tasten würde sonst die Schaltfläche
 * stumm schalten, auf der der Fokus liegt. Buchstaben und Pfeile berührt das nicht.
 */
const ENTER_ACTIVATES =
  'button, a[href], summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"]';
const SPACE_ACTIVATES =
  'button, summary, input, [role="button"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"]';

/** Tasten, die der Player des Browsers (`<audio controls>`) selbst bedient: Abspielen, Spulen, Lautstärke. */
const MEDIA_KEYS = [" ", "Enter", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];

/**
 * Tasten, die eine gehaltene Wiederholung vertragen: Sie bewegen nur den Cursor. Durch 158 Sets zu blättern war sonst
 * Anschlag für Anschlag, weil `ignoresShortcuts` jedes `event.repeat` verworfen hat.
 */
const REPEATABLE = ["j", "J", "k", "K", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
const MEDIA_CONTROLS = "audio[controls], video[controls]";

function isTextInput(element: Element) {
  return (
    element instanceof HTMLInputElement &&
    !NON_TEXT_INPUTS.split(" ").includes(element.type.toLowerCase())
  );
}

/**
 * Gehört diese Taste nicht den Kürzeln? Das gilt für Tasten mit Strg, Meta oder Alt (Browser- und
 * Systemkürzel; Umschalt bleibt erlaubt, `?` braucht es), für Wiederholungen und Eingaben per IME, für Tasten,
 * die schon jemand behandelt hat, für Tasten, die in einem Eingabefeld, einer Viewer-Bühne oder einem
 * Dialog ankommen, für Enter und Leertaste auf einem Element, das sie auslösen (siehe `ENTER_ACTIVATES`), und für
 * Leertaste, Enter und Pfeile auf dem Player des Browsers (`MEDIA_KEYS`).
 */
export function ignoresShortcuts(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing) return true;
  // Gehalten werden darf nur, was bewegt. Eine gehaltene Entscheidungstaste (`f`, `x`) gäbe reihenweise Urteile ab.
  if (event.repeat && !REPEATABLE.includes(event.key)) return true;
  if (event.ctrlKey || event.metaKey || event.altKey) return true;
  const { target } = event;
  if (!(target instanceof Element)) return false;
  if (event.key === "Enter" && target.closest(ENTER_ACTIVATES)) return true;
  if (event.key === " " && target.closest(SPACE_ACTIVATES)) return true;
  if (MEDIA_KEYS.includes(event.key) && target.closest(MEDIA_CONTROLS)) return true;
  return isTextInput(target) || target.closest(OWN_KEYS) !== null;
}

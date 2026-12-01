// Keyboard shortcuts: which keys a page uses and when they are idle. The registration (hook, help) lives in
// `components/shortcuts.tsx`; only what can be tested without React lives here.

/** A shortcut: `key` is `KeyboardEvent.key` (`c`, `?`), `description` a translation key. */
export type Shortcut = { key: string; description: string; handler: () => void };

/**
 * A shortcut a viewer stage handles itself (`OWN_KEYS`: the page's shortcuts are idle on it, e.g. `P` for "Place point"
 * on an image). The page does not dispatch it, the help lists it, and it shares the key with a page shortcut without
 * hiding it (in a candidate set `p` is also "Fits").
 */
export type StageShortcut = { key: string; description: string; stage: true };

/** Does the shortcut belong to a viewer stage? */
export const isStageShortcut = (shortcut: Shortcut | StageShortcut): shortcut is StageShortcut =>
  "stage" in shortcut;

/** The key that opens the help with the page's shortcuts. */
export const HELP_KEY = "?";

/**
 * Keys that cannot be written as a character (`KeyboardEvent.key` → key under `shortcuts.keys` in the translations): the
 * help shows their name or arrow instead of an empty field or a word like `ArrowLeft`.
 */
export const KEY_NAMES: Readonly<Record<string, string>> = {
  " ": "space",
  Enter: "enter",
  Escape: "escape",
  ArrowLeft: "left",
  ArrowRight: "right",
};

/** `<input>` types one does not type into: keys there still belong to the shortcuts. */
const NON_TEXT_INPUTS = "button checkbox color file image radio range reset submit";

/**
 * Where keys do not belong to the shortcuts: input fields, `contenteditable`, viewer stages (`role="application"`, they
 * handle arrows and characters themselves) and open dialogs, menus and listboxes (the page behind is inert, and their keys
 * are navigation).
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
 * Where Enter and Space belong to the focused element because they activate it: buttons and links (Enter), buttons,
 * checkboxes and radio buttons (Space). A shortcut on these keys would otherwise silence the focused button. Letters and
 * arrows are not affected.
 */
const ENTER_ACTIVATES =
  'button, a[href], summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"]';
const SPACE_ACTIVATES =
  'button, summary, input, [role="button"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"]';

/** Keys the browser's player (`<audio controls>`) handles itself: play, seek, volume. */
const MEDIA_KEYS = [" ", "Enter", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];

/**
 * Keys that tolerate a held repeat: they only move the cursor. Paging through 158 sets was otherwise one keystroke at a
 * time, because `ignoresShortcuts` discarded every `event.repeat`.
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
 * Does this key not belong to the shortcuts? That applies to keys with Ctrl, Meta or Alt (browser and system shortcuts;
 * Shift stays allowed, `?` needs it), to repeats and IME input, to keys someone already handled, to keys arriving in an
 * input field, a viewer stage or a dialog, to Enter and Space on an element they activate (see `ENTER_ACTIVATES`), and
 * to Space, Enter and arrows on the browser's player (`MEDIA_KEYS`).
 */
export function ignoresShortcuts(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing) return true;
  // Only what moves may be held. A held decision key (`f`, `x`) would cast verdicts in rows.
  if (event.repeat && !REPEATABLE.includes(event.key)) return true;
  if (event.ctrlKey || event.metaKey || event.altKey) return true;
  const { target } = event;
  if (!(target instanceof Element)) return false;
  if (event.key === "Enter" && target.closest(ENTER_ACTIVATES)) return true;
  if (event.key === " " && target.closest(SPACE_ACTIVATES)) return true;
  if (MEDIA_KEYS.includes(event.key) && target.closest(MEDIA_CONTROLS)) return true;
  return isTextInput(target) || target.closest(OWN_KEYS) !== null;
}

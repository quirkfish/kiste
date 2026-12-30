/**
 * Copies text to the clipboard. The modern API only exists in secure contexts (HTTPS, localhost); Kiste often runs as
 * `http://192.168.1.5:3000` on a home network, where the fallback via a hidden text field kicks in. `false` if both fail.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused (e.g. permission): the fallback below tries again.
  }
  return copyViaField(text);
}

const DIALOG = '[role="dialog"], [role="alertdialog"]';

/**
 * Copies via a hidden text field and the `copy` event.
 *
 * The field must sit inside an open dialog: a modal dialog traps the focus and takes it from a field outside at once.
 * `execCommand` then copied nothing and still returned `true`, so "Copied" was shown over an unchanged clipboard. That
 * is why success also requires that our `copy` listener ran and put the text into the event.
 */
function copyViaField(text: string): boolean {
  const focused = document.activeElement;
  // Safari does not focus a clicked button; then the dialog opened last lies on top.
  const dialog =
    focused?.closest(DIALOG) ?? Array.from(document.querySelectorAll(DIALOG)).at(-1) ?? null;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.setAttribute("aria-hidden", "true");
  area.style.cssText = "position:fixed;opacity:0";
  (dialog ?? document.body).append(area);
  let written = false;
  const onCopy = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    written = true;
  };
  document.addEventListener("copy", onCopy);
  try {
    area.select();
    return document.execCommand("copy") && written;
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", onCopy);
    area.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

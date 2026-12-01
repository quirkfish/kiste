/**
 * Copies text to the clipboard. The modern API only exists in secure contexts (HTTPS, localhost); Kiste often runs as
 * `http://kiste.local:3000` on a home network, where the fallback via a hidden text field kicks in. `false` if both fail.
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
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;opacity:0";
  document.body.append(area);
  try {
    area.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

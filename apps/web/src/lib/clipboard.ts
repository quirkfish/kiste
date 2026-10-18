/**
 * Kopiert Text in die Zwischenablage. Die moderne API gibt es nur in sicheren Kontexten (HTTPS,
 * localhost); Kiste läuft aber oft per `http://nas:3000` im Heimnetz, dort greift der Umweg über ein
 * verstecktes Textfeld. `false`, wenn beides scheitert.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Verweigert (z. B. Berechtigung): der Umweg unten versucht es noch einmal.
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

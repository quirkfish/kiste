// „Ausblenden“ am Hinweis „Noch kein Abgleich“ der Projektseite (ADR 0029, Abschnitt 6): je Benutzer und Projekt nur in
// diesem Browser gemerkt (`localStorage`). Der Speicher kann fehlen oder den Zugriff verweigern (privates Fenster,
// gesperrte Cookies): Dann steht der Hinweis wieder da, und die Seite rendert trotzdem.

/** Der Schlüssel je Benutzer und Projekt (ID, nicht Slug: Ein umbenanntes Projekt bleibt ausgeblendet). */
export const unsyncedHintKey = (userId: string, projectId: string) =>
  `kiste.user.${userId}.unsyncedHint.${projectId}`;

/** Ob der Benutzer den Hinweis in diesem Projekt ausgeblendet hat. */
export function isUnsyncedHintHidden(userId: string, projectId: string): boolean {
  try {
    return localStorage.getItem(unsyncedHintKey(userId, projectId)) === "hidden";
  } catch {
    return false;
  }
}

/** Merkt sich, dass der Benutzer den Hinweis in diesem Projekt ausgeblendet hat; ein Fehler beim Schreiben bleibt folgenlos. */
export function hideUnsyncedHint(userId: string, projectId: string) {
  try {
    localStorage.setItem(unsyncedHintKey(userId, projectId), "hidden");
  } catch {
    // Ohne Speicher gilt das Ausblenden nur bis zum Neuladen.
  }
}

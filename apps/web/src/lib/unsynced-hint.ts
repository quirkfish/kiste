// "Hide" on the project page's "No sync yet" hint (ADR 0029, section 6): remembered per user and project only in this
// browser (`localStorage`). Storage may be missing or refuse access (private window, blocked cookies): then the hint
// shows again, and the page still renders.

/** The key per user and project (ID, not slug: a renamed project stays hidden). */
export const unsyncedHintKey = (userId: string, projectId: string) =>
  `kiste.user.${userId}.unsyncedHint.${projectId}`;

/** Whether the user has hidden the hint in this project. */
export function isUnsyncedHintHidden(userId: string, projectId: string): boolean {
  try {
    return localStorage.getItem(unsyncedHintKey(userId, projectId)) === "hidden";
  } catch {
    return false;
  }
}

/** Remembers that the user has hidden the hint in this project; a write error has no consequences. */
export function hideUnsyncedHint(userId: string, projectId: string) {
  try {
    localStorage.setItem(unsyncedHintKey(userId, projectId), "hidden");
  } catch {
    // Without storage hiding only lasts until the next reload.
  }
}

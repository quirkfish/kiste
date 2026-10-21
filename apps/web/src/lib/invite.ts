// Das Token eines Konto-Links (Einladung oder Passwort-Reset, F-71, ADR 0017). Es steht im Fragment (`#t=<token>`),
// damit weder der Request-Logger noch ein Proxy es sieht. Die Seite `/einladung` liest es einmal, entfernt es aus der
// Adresse und behält es nur im Speicher: nie in einer Adresse, im Query-Cache oder im Browser-Speicher.

/** Das Token aus dem Fragment (`#t=…` oder `t=…`, wie der Router es ohne `#` liefert); ohne Token `null`. */
export function tokenFromHash(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("t")?.trim();
  return token ? token : null;
}

/** Das zuletzt gelesene Token; lebt nur bis zum Neuladen der Seite. */
let remembered: string | null = null;

/**
 * Liest das Token aus `hash` und merkt es sich; ohne Token im Fragment gilt das gemerkte. So ist das Lesen unabhängig
 * vom Rendern: Ein zweiter Aufruf (`StrictMode`, die Route nach dem Entfernen des Fragments) findet kein Fragment mehr
 * und bekommt trotzdem das Token. Nach dem Neuladen ist der Speicher leer, die Seite zeigt den Fehlerzustand; der Link
 * aus der Nachricht öffnet sie erneut (er verbraucht sich erst bei der Annahme).
 */
export function takeInviteToken(hash = ""): string | null {
  remembered = tokenFromHash(hash) ?? remembered;
  return remembered;
}

/** Vergisst das Token, etwa nach der Annahme: Der Link ist verbraucht. */
export function forgetInviteToken() {
  remembered = null;
}

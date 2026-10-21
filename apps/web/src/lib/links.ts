/**
 * Warum sich ein Konto-Link (Einladung, Passwort-Reset) nicht ohne Weiteres weitergeben lässt (ADR 0017):
 * - `localhost`: Der Link zeigt auf diesen Rechner (`localhost`, `127.0.0.1`, `[::1]`); andere Personen erreichen ihn nicht.
 * - `http`: Der Link ist unverschlüsselt und zeigt nicht auf diesen Rechner; das Session-Cookie ist dann nicht `Secure`, und
 *   das Passwort ginge beim Annehmen im Klartext über das Netz.
 */
export type LinkWarning = "localhost" | "http";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Die Warnung zu einem Link, wie der Server ihn geliefert hat (`url` der Antwort, gebaut aus `KISTE_PUBLIC_URL`), oder
 * `undefined`. Maßgeblich ist bewusst nicht `window.location`: Die Verwaltung kann über eine andere Adresse offen sein als
 * die, die im Link steht. Eine Adresse, die sich nicht lesen lässt, ergibt keine Warnung (sie kommt vom Server).
 */
export function linkWarnings(url: string): LinkWarning | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (LOCAL_HOSTS.has(parsed.hostname)) return "localhost";
  if (parsed.protocol === "http:") return "http";
  return undefined;
}

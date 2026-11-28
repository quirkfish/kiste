import { isTransient, KisteApiError, KisteNetworkError, KisteProtocolError } from "@kiste/api";
import type { TFunction } from "i18next";

/**
 * Übersetzte Meldung zu einem API-Fehler (`error.code`) oder einem eigenen Fehler (`error.message`); ein Netzwerkfehler
 * (der Server ist nicht erreichbar) hat den Code `network`.
 * Mit `scope` hat `<scope>.errors.<code>` Vorrang vor `errors.<code>`; ohne Treffer gilt `errors.unknown`.
 */
export function errorText(t: TFunction, error: Error, scope?: string): string {
  const code =
    error instanceof KisteApiError ? error.code : isNetworkError(error) ? "network" : error.message;
  const keys = [`errors.${code}`, "errors.unknown"];
  if (scope) keys.unshift(`${scope}.errors.${code}`);
  return t(keys);
}

/**
 * Soll statt der Seite die Fehleranzeige erscheinen? Wenn die Abfrage gescheitert ist und es nichts zu zeigen gibt,
 * oder wenn die Antwort 404 lautet: Das Objekt gibt es nicht mehr, die alten Daten wären veraltet (ein gelöschtes Asset
 * bliebe sonst bis zum Neuladen stehen). Schlägt ein Auffrischen im Hintergrund sonst fehl (`isError` trotz Daten),
 * bleibt die Seite mit dem letzten Stand stehen. Zugleich eine Typprüfung: Ist die Abfrage nicht mehr am Laden und
 * ergibt sie `false`, ist `data` gesetzt. (Im Fall 404 mit alten Daten ist `data` trotz `true` gesetzt; die Fehleranzeige
 * braucht es nicht.)
 */
export function hardError<Q extends { isError: boolean; data?: unknown; error?: Error | null }>(
  query: Q,
): query is Extract<Q, { isError: true; data: undefined }> {
  return (
    query.isError && (query.data === undefined || (query.error != null && isNotFound(query.error)))
  );
}

/**
 * Ein Teil der App (Route, Viewer) ließ sich nicht laden: meist gibt es auf dem Server eine neuere Version, oder das
 * Netz ist weg. Die Meldung hängt vom Browser ab (Chrome, Firefox, Safari) und von Webpack-artigen Bundlern.
 */
export const isChunkError = (error: Error) =>
  /dynamically imported module|importing a module script failed|ChunkLoadError|Loading chunk \S+ failed/i.test(
    `${error.name}: ${error.message}`,
  );

/**
 * Der Browser kam nicht bis zum Server: `fetch` wirft einen `TypeError` („Failed to fetch“, „Load failed“, …), die
 * Hilfen des Clients (Uploads) machen daraus einen `KisteNetworkError`.
 */
export const isNetworkError = (error: Error) =>
  error instanceof KisteNetworkError ||
  (error instanceof TypeError &&
    /^(failed to fetch|load failed)$|^networkerror/i.test(error.message));

/**
 * Hat der Server ein „Passt“ oder „Keiner passt“ mit 409 `version_changed` abgewiesen (ADR 0025: die angezeigte Version
 * gehört nicht mehr zur Wahl des Laufs)? Dann ist nichts geschrieben, und ein zweiter Versuch scheiterte genauso.
 */
export const isVersionChanged = (error: Error | undefined) =>
  error instanceof KisteApiError && error.code === "version_changed";

/** Antwort 404 der API: die Ressource gibt es nicht. */
export const isNotFound = (error: Error) => error instanceof KisteApiError && error.status === 404;

/**
 * Meldung zu einem fehlgeschlagenen Upload: Antworten des Servers nach ihrem Code, eine unpassende Antwort als solche,
 * jeder andere Fehler ist ein Problem mit der Verbindung oder mit der Datei selbst (verschoben, gelöscht, geändert).
 */
export function uploadErrorText(t: TFunction, error: Error): string {
  if (error instanceof KisteApiError) return errorText(t, error, "uploads");
  if (error instanceof KisteProtocolError) return t("uploads.errors.protocol");
  const unreadable = error.name === "NotFoundError" || error.name === "NotReadableError";
  return t(unreadable ? "uploads.errors.unreadable" : "uploads.errors.network");
}

/**
 * Setzt die Upload-Leiste einen fehlgeschlagenen Upload von selbst fort, sobald der Browser wieder online ist? Nur, wenn
 * es an der Verbindung lag oder an einer Antwort, die sich beim Wiederholen ändert (`isTransient`: 502–504, eine noch
 * laufende Anfrage mit demselben Schlüssel); eine Ablehnung des Servers oder eine unlesbare Datei bleibt stehen.
 */
export const isResumable = (error: Error) => isTransient(error) || isNetworkError(error);

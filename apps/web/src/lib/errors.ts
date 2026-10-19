import { KisteApiError } from "@kiste/api";
import type { TFunction } from "i18next";

/**
 * Übersetzte Meldung zu einem API-Fehler (`error.code`) oder einem eigenen Fehler (`error.message`).
 * Mit `scope` hat `<scope>.errors.<code>` Vorrang vor `errors.<code>`; ohne Treffer gilt `errors.unknown`.
 */
export function errorText(t: TFunction, error: Error, scope?: string): string {
  const code = error instanceof KisteApiError ? error.code : error.message;
  const keys = [`errors.${code}`, "errors.unknown"];
  if (scope) keys.unshift(`${scope}.errors.${code}`);
  return t(keys);
}

/**
 * Soll statt der Seite die Fehleranzeige erscheinen? Nur, wenn die Abfrage gescheitert ist und es nichts zu zeigen
 * gibt. Schlägt ein Auffrischen im Hintergrund fehl (`isError` trotz Daten), bleibt die Seite mit dem letzten Stand
 * stehen. Zugleich eine Typprüfung: Ist die Abfrage nicht mehr am Laden und ergibt sie `false`, ist `data` gesetzt.
 */
export function hardError<Q extends { isError: boolean; data?: unknown }>(
  query: Q,
): query is Extract<Q, { isError: true; data: undefined }> {
  return query.isError && query.data === undefined;
}

/**
 * Ein Teil der App (Route, Viewer) ließ sich nicht laden: meist gibt es auf dem Server eine neuere Version, oder das
 * Netz ist weg. Die Meldung hängt vom Browser ab (Chrome, Firefox, Safari) und von Webpack-artigen Bundlern.
 */
export const isChunkError = (error: Error) =>
  /dynamically imported module|importing a module script failed|ChunkLoadError|Loading chunk \S+ failed/i.test(
    `${error.name}: ${error.message}`,
  );

/** Der Browser kam nicht bis zum Server: `fetch` wirft einen `TypeError` („Failed to fetch“, „Load failed“, …). */
export const isNetworkError = (error: Error) =>
  error instanceof TypeError &&
  /^(failed to fetch|load failed)$|^networkerror/i.test(error.message);

/** Antwort 404 der API: die Ressource gibt es nicht. */
export const isNotFound = (error: Error) => error instanceof KisteApiError && error.status === 404;

/**
 * Meldung zu einem fehlgeschlagenen Upload: Antworten des Servers nach ihrem Code, jeder andere Fehler ist ein
 * Problem mit der Verbindung oder mit der Datei selbst (verschoben, gelöscht, geändert).
 */
export function uploadErrorText(t: TFunction, error: Error): string {
  if (error instanceof KisteApiError) return errorText(t, error, "uploads");
  const unreadable = error.name === "NotFoundError" || error.name === "NotReadableError";
  return t(unreadable ? "uploads.errors.unreadable" : "uploads.errors.network");
}

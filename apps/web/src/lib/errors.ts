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

/** Antwort 404 der API: die Ressource gibt es nicht. */
export const isNotFound = (error: Error) => error instanceof KisteApiError && error.status === 404;

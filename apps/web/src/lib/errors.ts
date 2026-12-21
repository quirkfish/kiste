import {
  isTransient,
  KisteApiError,
  KisteNetworkError,
  KisteProtocolError,
} from "@quirkfish/kiste-api";
import type { TFunction } from "i18next";

/**
 * Translated message for an API error (`error.code`) or an error of our own (`error.message`); a network error (the
 * server cannot be reached) has the code `network`.
 * With `scope`, `<scope>.errors.<code>` takes precedence over `errors.<code>`; without a match `errors.unknown` applies.
 */
export function errorText(t: TFunction, error: Error, scope?: string): string {
  const code =
    error instanceof KisteApiError ? error.code : isNetworkError(error) ? "network" : error.message;
  const keys = [`errors.${code}`, "errors.unknown"];
  if (scope) keys.unshift(`${scope}.errors.${code}`);
  return t(keys);
}

/**
 * Should the error display appear instead of the page? When the query failed and there is nothing to show, or when the
 * response is 404: the object no longer exists, and the old data would be stale (a deleted asset would otherwise stay
 * until a reload). If a background refetch fails otherwise (`isError` despite data), the page stays with the last state.
 * Also a type guard: once the query is no longer loading and this returns `false`, `data` is set. (In the 404 case with
 * old data `data` is set despite `true`; the error display does not need it.)
 */
export function hardError<Q extends { isError: boolean; data?: unknown; error?: Error | null }>(
  query: Q,
): query is Extract<Q, { isError: true; data: undefined }> {
  return (
    query.isError && (query.data === undefined || (query.error != null && isNotFound(query.error)))
  );
}

/**
 * Part of the app (route, viewer) failed to load: usually the server has a newer version, or the network is gone. The
 * message depends on the browser (Chrome, Firefox, Safari) and on webpack-style bundlers.
 */
export const isChunkError = (error: Error) =>
  /dynamically imported module|importing a module script failed|ChunkLoadError|Loading chunk \S+ failed/i.test(
    `${error.name}: ${error.message}`,
  );

/**
 * The browser did not reach the server: `fetch` throws a `TypeError` ("Failed to fetch", "Load failed", …), the client
 * helpers (uploads) turn that into a `KisteNetworkError`.
 */
export const isNetworkError = (error: Error) =>
  error instanceof KisteNetworkError ||
  (error instanceof TypeError &&
    /^(failed to fetch|load failed)$|^networkerror/i.test(error.message));

/**
 * Did the server reject a "Fits" or "None fits" with 409 `version_changed` (ADR 0025: the version shown no longer belongs
 * to the run's pick)? Then nothing was written, and a second attempt would fail the same way.
 */
export const isVersionChanged = (error: Error | undefined) =>
  error instanceof KisteApiError && error.code === "version_changed";

/** API response 404: the resource does not exist. */
export const isNotFound = (error: Error) => error instanceof KisteApiError && error.status === 404;

/**
 * Message for a failed upload: server responses by their code, an unexpected response as such, and any other error is a
 * problem with the connection or with the file itself (moved, deleted, changed).
 */
export function uploadErrorText(t: TFunction, error: Error): string {
  if (error instanceof KisteApiError) return errorText(t, error, "uploads");
  if (error instanceof KisteProtocolError) return t("uploads.errors.protocol");
  const unreadable = error.name === "NotFoundError" || error.name === "NotReadableError";
  return t(unreadable ? "uploads.errors.unreadable" : "uploads.errors.network");
}

/**
 * Does the upload bar resume a failed upload on its own once the browser is back online? Only if it was due to the
 * connection or to a response that changes on retry (`isTransient`: 502–504, a request with the same key still running);
 * a rejection by the server or an unreadable file stays put.
 */
export const isResumable = (error: Error) => isTransient(error) || isNetworkError(error);

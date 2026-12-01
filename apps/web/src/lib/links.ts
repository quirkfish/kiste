/**
 * Why an account link (invitation, password reset) cannot simply be passed on (ADR 0017):
 * - `localhost`: the link points to this machine (`localhost`, `127.0.0.1`, `[::1]`); other people cannot reach it.
 * - `http`: the link is unencrypted and does not point to this machine; the session cookie is then not `Secure`, and the
 *   password would travel over the network in clear text on acceptance.
 */
export type LinkWarning = "localhost" | "http";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The warning for a link as the server returned it (`url` in the response, built from `KISTE_PUBLIC_URL`), or
 * `undefined`. Deliberately not based on `window.location`: the admin pages may be open under another URL than the one in
 * the link. A URL that cannot be parsed yields no warning (it comes from the server).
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

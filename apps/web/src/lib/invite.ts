// The token of an account link (invitation or password reset, F-71, ADR 0017). It lives in the fragment (`#t=<token>`) so
// neither the request logger nor a proxy sees it. The `/invitation` page reads it once, removes it from the URL and keeps
// it in memory only: never in a URL, the query cache or browser storage.

/** The token from the fragment (`#t=…` or `t=…`, as the router returns it without `#`); `null` without a token. */
export function tokenFromHash(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("t")?.trim();
  return token ? token : null;
}

/** The token read last; lives only until the page reloads. */
let remembered: string | null = null;

/**
 * Reads the token from `hash` and remembers it; without a token in the fragment the remembered one applies. That makes
 * reading independent of rendering: a second call (`StrictMode`, the route after the fragment was removed) finds no
 * fragment anymore and still gets the token. After a reload memory is empty and the page shows the error state; the link
 * from the message opens it again (it is only used up on acceptance).
 */
export function takeInviteToken(hash = ""): string | null {
  remembered = tokenFromHash(hash) ?? remembered;
  return remembered;
}

/** Forgets the token, e.g. after acceptance: the link is used up. */
export function forgetInviteToken() {
  remembered = null;
}

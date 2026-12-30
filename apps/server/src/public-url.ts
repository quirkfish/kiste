import type { Context } from "hono";

/**
 * The address users open, and whether a request comes from its pages (ADR 0038).
 *
 * With `KISTE_PUBLIC_URL` it is fixed. Without it, Kiste answers under every address it is reached at: a computer on
 * the home network by IP address, `localhost`, a name. Links and presigned URLs then carry the address of the request
 * they answer, which is one the caller can reach.
 */
export type PublicUrl = {
  /** Absolute address without a trailing slash, the base of links and presigned URLs. */
  (c: Context): string;
  /** Whether the `Origin` of the request is this Kiste (CSRF, N-4). */
  isOwnOrigin: (c: Context) => boolean;
  /** Why `isOwnOrigin` refused, for the error message. */
  refusal: string;
};

export function publicUrlResolver(configured?: string): PublicUrl {
  if (configured !== undefined) {
    const origin = new URL(configured).origin;
    return Object.assign(() => configured, {
      isOwnOrigin: (c: Context) => c.req.header("origin") === origin,
      refusal: `Origin does not match KISTE_PUBLIC_URL (${origin})`,
    });
  }
  return Object.assign(requestAddress, {
    isOwnOrigin,
    refusal:
      "Origin does not match the address of the request; behind a reverse proxy, set KISTE_PUBLIC_URL to the address users open",
  });
}

/**
 * Without a configured address. Browsers send `Sec-Fetch-Site` to https and localhost only; where it is present it
 * decides alone, also behind a proxy that rewrites `Host`. Otherwise `Origin` must be the plain http address of this
 * request, port included: cookies do not separate ports, so another app on the same NAS counts as foreign.
 */
function isOwnOrigin(c: Context): boolean {
  const origin = c.req.header("origin");
  if (!origin) return false;
  const site = c.req.header("sec-fetch-site");
  if (site !== undefined) return site === "same-origin";
  return origin === `http://${new URL(c.req.url).host}`;
}

function requestAddress(c: Context): string {
  const origin = c.req.header("origin");
  // A page of this Kiste names its address itself, with the right scheme.
  if (origin && isOwnOrigin(c)) return origin;
  const { protocol, host } = new URL(c.req.url);
  const forwarded = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim();
  return `${forwarded === "https" ? "https:" : protocol}//${host}`;
}

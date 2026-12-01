/** Schemes a link in rendered Markdown may have. */
const LINK_PROTOCOLS = ["http:", "https:", "mailto:"];

/**
 * The URL if a link from user Markdown may follow it, otherwise `undefined`. Only absolute URLs with `http:`, `https:` or
 * `mailto:` are allowed. Everything else, above all `javascript:`, `data:` and `vbscript:` (also with whitespace, tabs or
 * line breaks in the scheme, which the URL parser discards), but also relative and protocol-relative URLs (`//host`),
 * which lead nowhere in the app, stays text.
 */
export function safeUrl(url: string): string | undefined {
  try {
    return LINK_PROTOCOLS.includes(new URL(url).protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The target of an in-page link (`#section`, without `#` and URL-decoded), otherwise `undefined`. Such a link leads
 * nowhere but into the same document: it is harmless, but not a case for `safeUrl`.
 */
export function pageAnchor(url: string): string | undefined {
  if (!url.startsWith("#") || url.length < 2) return undefined;
  try {
    return decodeURIComponent(url.slice(1));
  } catch {
    return url.slice(1);
  }
}

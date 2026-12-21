// Pure rules for guest links in the UI (F-76, ADR 0019): choice of expiry, warnings about the URL, state as a badge, and
// who may revoke. No React, so `guest-links-lib.test.ts` tests them directly.

import { gltfFormat, SHARE_LINK_DEFAULT_DAYS, type ShareLinkState } from "@kiste/core";
import type { ShareLink, Version } from "@quirkfish/kiste-api";

/** Expiry choices in days: never "never" (the server requires 1 to `SHARE_LINK_MAX_DAYS`). */
export const GUEST_LINK_DAYS = [1, SHARE_LINK_DEFAULT_DAYS, 30, 90] as const;
export type GuestLinkDays = (typeof GUEST_LINK_DAYS)[number];
/** Default expiry. */
export const GUEST_LINK_DEFAULT_DAYS: GuestLinkDays = SHARE_LINK_DEFAULT_DAYS;

/**
 * Why a guest link cannot simply be passed on:
 * - `localhost`: it points to this machine (`localhost`, `127.0.0.1`, `[::1]`, `*.localhost`); guests cannot reach it,
 *   `KISTE_PUBLIC_URL` is wrong.
 * - `insecure`: `http:`; the token in the path travels unencrypted.
 * Both can apply at once (`http://localhost`). Not an error: development and E2E run on `localhost`.
 */
export type UrlWarning = "localhost" | "insecure";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The warnings for a URL, `localhost` before `insecure`. Before creating, this is the page's URL (the best approximation
 * of `KISTE_PUBLIC_URL`), afterwards the link from the server's response. A URL that cannot be parsed yields no warning.
 */
export function urlWarnings(url: string): UrlWarning[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }
  const host = parsed.hostname.toLowerCase();
  const warnings: UrlWarning[] = [];
  if (LOCAL_HOSTS.has(host) || host.endsWith(".localhost")) warnings.push("localhost");
  if (parsed.protocol === "http:") warnings.push("insecure");
  return warnings;
}

/** Badge colour per state: active highlighted, revoked red, dormant as a warning, expired muted. */
export const STATE_BADGE: Record<ShareLinkState, string | undefined> = {
  active: "bg-primary/10 text-primary",
  suspended: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  revoked: "bg-destructive/10 text-destructive",
  expired: undefined,
};

/** Can the link still be revoked? Only active and dormant ones (a dormant one would otherwise come back to life). */
export const revocable = (link: Pick<ShareLink, "state">) =>
  link.state === "active" || link.state === "suspended";

/**
 * Does the UI offer revoking? To the creator and to whoever may manage the project (project admin, global admins:
 * `useCan(…, "manage")`). A convenience: the server has the final say.
 */
export function mayRevoke(
  link: Pick<ShareLink, "createdBy" | "state">,
  me: { id: string } | null | undefined,
  mayManage: boolean,
): boolean {
  if (!revocable(link)) return false;
  return mayManage || (me != null && link.createdBy.id === me.id);
}

/** Do guests get more than the main file? Only with a `.gltf` main file: then all files of the version (ADR 0019). */
export function sharesExtraFiles(version: Pick<Version, "files"> | undefined): boolean {
  const main = version?.files.find((file) => file.role === "main");
  return main !== undefined && gltfFormat(main) === "gltf";
}

/** Body of `POST /share-links`: the label trimmed (the server trims too). */
export function guestLinkBody(input: {
  assetId: string;
  version: number;
  expiresInDays: GuestLinkDays;
  label: string;
}) {
  return { ...input, label: input.label.trim() };
}

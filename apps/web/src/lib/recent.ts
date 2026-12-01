// The library's "Recently viewed": the assets opened last, only in this browser (`localStorage`). The asset page writes,
// the library reads. Storage may be missing or hold foreign data (private window, another version): everything is read
// defensively, and a write error has no consequences. The row belongs to one user: if several share a browser, none sees
// the other's projects and assets.
import { ASSET_TYPES, type AssetType } from "@kiste/core";

export const recentKey = (userId: string) => `kiste.user.${userId}.recent`;
/** The old key without a user: deleted, not migrated. */
const LEGACY_KEY = "kiste.recent";

/** The row remembers at most this many assets. */
export const RECENT_MAX = 12;

export type Recent = {
  project: string;
  slug: string;
  name: string;
  type: AssetType;
  /** The thumbnail, as far as it was known on opening (the library knows it, the asset page does not). */
  thumbnailSha256?: string;
};

const SHA256 = /^[0-9a-f]{64}$/;

function valid(entry: unknown): Recent | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const { project, slug, name, type, thumbnailSha256 } = entry as Record<string, unknown>;
  if (typeof project !== "string" || typeof slug !== "string" || typeof name !== "string") {
    return undefined;
  }
  const known = ASSET_TYPES.find((candidate) => candidate === type);
  if (!known) return undefined;
  return {
    project,
    slug,
    name,
    type: known,
    thumbnailSha256:
      typeof thumbnailSha256 === "string" && SHA256.test(thumbnailSha256)
        ? thumbnailSha256
        : undefined,
  };
}

/** The user's recently viewed assets, newest first. Reading deletes the old key without a user. */
export function readRecent(userId: string): Recent[] {
  try {
    localStorage.removeItem(LEGACY_KEY);
    const stored: unknown = JSON.parse(localStorage.getItem(recentKey(userId)) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return stored.flatMap((entry) => valid(entry) ?? []).slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

/** Remembers the asset as the one viewed last; a thumbnail already known stays if no new one comes along. */
export function rememberAsset(
  userId: string,
  asset: {
    projectSlug: string;
    slug: string;
    name: string;
    type: AssetType;
    thumbnailSha256?: string | null;
  },
) {
  const previous = readRecent(userId);
  const same = (entry: Recent) => entry.project === asset.projectSlug && entry.slug === asset.slug;
  const thumbnailSha256 = asset.thumbnailSha256 ?? previous.find(same)?.thumbnailSha256;
  const entry: Recent = {
    project: asset.projectSlug,
    slug: asset.slug,
    name: asset.name,
    type: asset.type,
    thumbnailSha256,
  };
  try {
    localStorage.setItem(
      recentKey(userId),
      JSON.stringify([entry, ...previous.filter((other) => !same(other))].slice(0, RECENT_MAX)),
    );
  } catch {
    // No storage: the row stays as it was.
  }
}

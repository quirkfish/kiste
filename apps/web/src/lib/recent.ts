// „Zuletzt angesehen“ der Bibliothek: die zuletzt geöffneten Assets, nur in diesem Browser (`localStorage`). Die
// Asset-Seite schreibt, die Bibliothek liest. Der Speicher kann fehlen oder Fremdes enthalten (privates Fenster, andere
// Version): Alles wird defensiv gelesen, und ein Fehler beim Schreiben bleibt folgenlos.
import { ASSET_TYPES, type AssetType } from "@kiste/core";

const KEY = "kiste.recent";

/** So viele Assets merkt sich die Reihe höchstens. */
export const RECENT_MAX = 12;

export type Recent = {
  project: string;
  slug: string;
  name: string;
  type: AssetType;
  /** Das Thumbnail, soweit es beim Öffnen bekannt war (die Bibliothek kennt es, die Asset-Seite nicht). */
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

/** Die zuletzt angesehenen Assets, das neueste zuerst. */
export function readRecent(): Recent[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return stored.flatMap((entry) => valid(entry) ?? []).slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

/** Merkt sich das Asset als das zuletzt angesehene; ein Thumbnail, das schon bekannt war, bleibt, wenn keins hinzukommt. */
export function rememberAsset(asset: {
  projectSlug: string;
  slug: string;
  name: string;
  type: AssetType;
  thumbnailSha256?: string | null;
}) {
  const previous = readRecent();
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
      KEY,
      JSON.stringify([entry, ...previous.filter((other) => !same(other))].slice(0, RECENT_MAX)),
    );
  } catch {
    // Kein Speicher: Die Reihe bleibt, wie sie war.
  }
}

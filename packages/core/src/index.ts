// Domänenlogik und Typen, die Server, Web und CLI gemeinsam nutzen.
// Dieser Einstieg bleibt browsertauglich; Datenbankzugriff liegt unter `@kiste/core/db`.

export const PRODUCT_NAME = "Kiste";

export const ASSET_TYPES = ["image", "model", "video", "audio", "text", "other"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

export const VERSION_STATUSES = ["draft", "review", "approved", "rejected"] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

/** Fachlicher Fehler; die API bildet `code` auf einen HTTP-Status ab. */
export class DomainError extends Error {
  readonly code: "not_found" | "conflict" | "invalid";

  constructor(code: DomainError["code"], message: string) {
    super(message);
    this.name = "DomainError";
    this.code = code;
  }
}

/** UUIDv7: zeitlich sortierbar und in Postgres als `uuid` nutzbar. */
export function newId(now = Date.now()): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const view = new DataView(bytes.buffer);
  view.setUint32(0, Math.floor(now / 2 ** 16));
  view.setUint16(4, now % 2 ** 16);
  view.setUint8(6, (view.getUint8(6) & 0x0f) | 0x70);
  view.setUint8(8, (view.getUint8(8) & 0x3f) | 0x80);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const UMLAUTS: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };

/** „Bergeschlepper Rumpf“ → `bergeschlepper-rumpf`. Leerer Rest ergibt `item`. */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[äöüß]/g, (c) => UMLAUTS[c] ?? c)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64)
    .replace(/^-+|-+$/g, "");
  return slug || "item";
}

// Bild-Thumbnails als WebP (F-81). Mitgelieferte Renditions haben Vorrang (F-82).
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import sharp from "sharp";
import {
  addGeneratedRendition,
  type Conn,
  getVersionById,
  listRenditions,
  registerBlob,
} from "./db/index.ts";
import { MAX_METADATA_BYTES } from "./metadata.ts";
import type { BlobStore } from "./storage.ts";

/** Längste Kante in Pixeln; die Art heißt `thumb-<größe>`. */
export const THUMBNAIL_SIZES = [256, 1024] as const;
export const thumbnailKinds = THUMBNAIL_SIZES.map((size) => `thumb-${size}`);

/** Formate, die sharp lesen kann. SVG wird von librsvg gerastert, ohne Skripte oder Netzzugriff. */
export const canThumbnail = (mime: string) =>
  /^image\/(png|jpeg|webp|gif|avif|tiff|svg\+xml)$/.test(mime);

/** Erzeugt fehlende Thumbnails der Hauptdatei; vorhandene (auch mitgelieferte) bleiben. */
export async function createThumbnails(db: Conn, blobs: BlobStore, versionId: string) {
  const main = getVersionById(db, versionId).files.find((f) => f.role === "main");
  if (!main || !canThumbnail(main.mime)) return;
  const existing = new Set(listRenditions(db, versionId).map((r) => r.kind));
  const missing = THUMBNAIL_SIZES.filter((size) => !existing.has(`thumb-${size}`));
  if (missing.length === 0) return;
  if (main.size > MAX_METADATA_BYTES) throw new Error("Bild zu groß für Thumbnails");

  const source = await buffer(await blobs.get(main.sha256));
  for (const size of missing) {
    const webp = await sharp(source)
      .rotate()
      .resize(size, size, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    const stored = await blobs.put(Readable.from([webp]));
    registerBlob(db, { ...stored, mime: "image/webp" });
    addGeneratedRendition(db, versionId, `thumb-${size}`, stored.sha256);
  }
}

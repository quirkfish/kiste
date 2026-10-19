// Bild-Thumbnails als WebP (F-81). Mitgelieferte Renditions haben Vorrang (F-82).
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import sharp from "sharp";
import {
  addGeneratedRendition,
  type Conn,
  getVersionById,
  JobError,
  listRenditions,
  registerBlob,
} from "./db/index.ts";
import { normalizeMime } from "./index.ts";
import { MAX_METADATA_BYTES } from "./metadata.ts";
import { type BlobStore, isBlobMissing } from "./storage.ts";

/** Längste Kante in Pixeln; die Art heißt `thumb-<größe>`. */
export const THUMBNAIL_SIZES = [256, 1024] as const;
export const thumbnailKinds = THUMBNAIL_SIZES.map((size) => `thumb-${size}`);

/**
 * Zeitlimit eines Thumbnail-Jobs (ADR 0011): großzügig für ein 100-MB-Bild auf einem schwachen NAS, aber endlich, damit
 * ein Bild, an dem sharp hängt, die Warteschlange nicht aufhält. Dasselbe Limit bekommt jeder sharp-Durchlauf, damit
 * er nach dem Aufgeben des Workers nicht ewig einen Thread belegt.
 */
export const THUMBNAIL_TIME_LIMIT_MS = 2 * 60 * 1000;

/**
 * Formate, die sharp lesen kann. SVG wird von librsvg gerastert, ohne Skripte oder Netzzugriff. Parameter und
 * Schreibweise des MIME-Typs zählen nicht (`Image/PNG; charset=binary`).
 */
export const canThumbnail = (mime: string) =>
  /^image\/(png|jpeg|webp|gif|avif|tiff|svg\+xml)$/.test(normalizeMime(mime));

/**
 * Erzeugt fehlende Thumbnails der Hauptdatei; vorhandene (auch mitgelieferte) bleiben. Nach `signal` (Zeitlimit des
 * Workers) schreibt sie nichts mehr.
 */
export async function createThumbnails(
  db: Conn,
  blobs: BlobStore,
  versionId: string,
  signal?: AbortSignal,
) {
  const main = getVersionById(db, versionId).files.find((f) => f.role === "main");
  if (!main || !canThumbnail(main.mime)) return;
  const existing = new Set(listRenditions(db, versionId).map((r) => r.kind));
  const missing = THUMBNAIL_SIZES.filter((size) => !existing.has(`thumb-${size}`));
  if (missing.length === 0) return;
  if (main.size > MAX_METADATA_BYTES) {
    // Wird beim nächsten Versuch nicht kleiner.
    throw new JobError("image_too_large", "Bild zu groß für Thumbnails", {
      params: { maxMb: MAX_METADATA_BYTES / 1024 / 1024 },
      final: true,
    });
  }

  let stream: Readable;
  try {
    stream = await blobs.get(main.sha256);
  } catch (err) {
    // Wiederholt: Liegt der Speicher auf einem Laufwerk, das noch nicht eingebunden ist, ist die Datei später da.
    if (isBlobMissing(err)) throw new JobError("blob_missing", "Datei fehlt im Speicher");
    throw err;
  }
  const source = await buffer(stream);
  for (const size of missing) {
    const webp = await sharp(source)
      .timeout({ seconds: THUMBNAIL_TIME_LIMIT_MS / 1000 })
      .rotate()
      .resize(size, size, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    signal?.throwIfAborted();
    const stored = await blobs.put(Readable.from([webp]));
    signal?.throwIfAborted();
    registerBlob(db, { ...stored, mime: "image/webp" });
    addGeneratedRendition(db, versionId, `thumb-${size}`, stored.sha256);
  }
}

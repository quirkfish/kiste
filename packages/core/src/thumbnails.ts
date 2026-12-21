// Image thumbnails as WebP (F-81). Supplied renditions take precedence (F-82).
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

/** Longest edge in pixels; the kind is called `thumb-<size>`. */
export const THUMBNAIL_SIZES = [256, 1024] as const;
export const thumbnailKinds = THUMBNAIL_SIZES.map((size) => `thumb-${size}`);

/**
 * Time limit of a thumbnail job (ADR 0011): generous for a 100 MB image on a weak NAS, but finite, so an image that
 * hangs sharp does not hold up the queue. Every sharp run gets the same limit, so it does not occupy a thread forever
 * after the worker has given up.
 */
export const THUMBNAIL_TIME_LIMIT_MS = 2 * 60 * 1000;

/**
 * Largest image (width × height) that gets thumbnails. sharp decodes the whole image: 4 bytes per pixel, 8 at 16 bits,
 * more for interlaced PNG; the target hardware (N-2) has 512 MB RAM. sharp's own default is 268 MP (S-03 of #8).
 */
export const MAX_THUMBNAIL_PIXELS = 50_000_000;

/**
 * Formats sharp can read. SVG is rasterized by librsvg, without scripts or network access. Parameters and the case of
 * the MIME type do not matter (`Image/PNG; charset=binary`).
 */
export const canThumbnail = (mime: string) =>
  /^image\/(png|jpeg|webp|gif|avif|tiff|svg\+xml)$/.test(normalizeMime(mime));

/**
 * Creates missing thumbnails of the main file; existing ones (including supplied ones) stay. With `regenerate` it also
 * makes the generated ones again and replaces them in place; supplied ones stay even then. After `signal` (the
 * worker's time limit) it writes nothing more.
 */
export async function createThumbnails(
  db: Conn,
  blobs: BlobStore,
  versionId: string,
  signal?: AbortSignal,
  options: { regenerate?: boolean } = {},
) {
  const main = getVersionById(db, versionId).files.find((f) => f.role === "main");
  if (!main || !canThumbnail(main.mime)) return;
  const kept = new Set(
    listRenditions(db, versionId)
      .filter((r) => !options.regenerate || r.source === "uploaded")
      .map((r) => r.kind),
  );
  const missing = THUMBNAIL_SIZES.filter((size) => !kept.has(`thumb-${size}`));
  if (missing.length === 0) return;
  if (main.size > MAX_METADATA_BYTES) {
    // Will not get smaller on the next attempt.
    throw new JobError("image_too_large", "Image too large for thumbnails", {
      params: { maxMb: MAX_METADATA_BYTES / 1024 / 1024 },
      final: true,
    });
  }

  let stream: Readable;
  try {
    stream = await blobs.get(main.sha256);
  } catch (err) {
    // Retried: if the storage is on a drive that is not mounted yet, the file will be there later.
    if (isBlobMissing(err)) throw new JobError("blob_missing", "File missing from storage");
    throw err;
  }
  const source = await buffer(stream);
  // The header names the size without decoding; too large stays too large on the next attempt.
  const { width = 0, height = 0 } = await sharp(source).metadata();
  if (width * height > MAX_THUMBNAIL_PIXELS) {
    throw new JobError("image_too_many_pixels", `Image has ${width}×${height} pixels`, {
      params: { maxMegapixels: MAX_THUMBNAIL_PIXELS / 1_000_000 },
      final: true,
    });
  }
  for (const size of missing) {
    const webp = await sharp(source, { limitInputPixels: MAX_THUMBNAIL_PIXELS })
      .timeout({ seconds: THUMBNAIL_TIME_LIMIT_MS / 1000 })
      .rotate()
      .resize(size, size, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    signal?.throwIfAborted();
    const stored = await blobs.put(Readable.from([webp]));
    signal?.throwIfAborted();
    registerBlob(db, { ...stored, mime: "image/webp" });
    addGeneratedRendition(db, versionId, `thumb-${size}`, stored.sha256, "image/webp");
  }
}

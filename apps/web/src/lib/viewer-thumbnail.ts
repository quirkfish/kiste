// Thumbnails of 3D models from the web UI's viewer (ADR 0034): Kiste renders no models on the server, so the browser
// that shows one makes the still. Without three.js: the scene supplies the rendered canvas (`ModelStage.capture`).
import type { KisteClient } from "@quirkfish/kiste-api";
import { unwrap } from "@quirkfish/kiste-api";

/** The two thumbnail sizes the server makes for images; the viewer makes the same for models. */
export const VIEWER_THUMBNAIL_SIZES = [1024, 256] as const;

/** Has the version a thumbnail? `thumb-256` is what every list shows. */
export const hasThumbnail = (renditions: { kind: string }[]) =>
  renditions.some((r) => r.kind === "thumb-256");

/** A canvas scaled down to `size` × `size`; the browser's high-quality smoothing is enough for a factor of 4. */
export function scaled(source: HTMLCanvasElement, size: number): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = size;
  out.height = size;
  const context = out.getContext("2d");
  if (context) {
    context.imageSmoothingQuality = "high";
    context.drawImage(source, 0, 0, size, size);
  }
  return out;
}

/** The canvas as WebP; a browser that cannot encode WebP (Safari) returns PNG, the blob's `type` says which. */
export function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("The canvas gave no image"))),
      "image/webp",
      0.85,
    );
  });
}

/**
 * Uploads the stills and attaches them as `thumb-1024` and `thumb-256` with origin `viewer`; `thumb-256` last, since
 * it is what marks a version as having a thumbnail. `replace`: a human's "Use this view as thumbnail", which also
 * replaces a supplied one. Returns whether `thumb-256` is now the uploaded still (`false`: another one was there first).
 */
export async function attachViewerThumbnails(
  client: Pick<KisteClient, "uploadBlob" | "api">,
  target: { assetId: string; version: number },
  stills: { size: number; blob: Blob }[],
  replace = false,
): Promise<boolean> {
  let attached = false;
  for (const { size, blob } of [...stills].sort((a, b) => b.size - a.size)) {
    const mime = blob.type || "image/png";
    const { sha256 } = await client.uploadBlob(blob, { mime });
    const kind = `thumb-${size}`;
    const list = unwrap(
      await client.api.POST("/assets/{id}/versions/{n}/renditions", {
        params: { path: { id: target.assetId, n: target.version } },
        body: { kind, sha256, mime, origin: "viewer", ...(replace ? { replace } : {}) },
      }),
    );
    attached = list.items.some((r) => r.kind === kind && r.sha256 === sha256);
  }
  return attached;
}

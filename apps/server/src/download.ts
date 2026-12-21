// Serving stored files: range requests, ETag, safe headers (N-4).
import { Readable } from "node:stream";
import type { BlobStore } from "@kiste/core/storage";
import type { Context } from "hono";
import { errorBody } from "./errors.ts";

export type ByteRange = { start: number; end: number };

/**
 * Evaluates a `Range` header for a file of length `size`.
 * `undefined`: whole file (no header, or an unsupported one, e.g. multiple ranges);
 * `null`: range not satisfiable (416).
 */
export function parseRange(header: string | undefined, size: number): ByteRange | null | undefined {
  const match = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return undefined;
  const [, from = "", to = ""] = match;
  if (from === "" && to === "") return undefined;
  if (from === "") {
    // Suffix: the last N bytes
    const length = Number(to);
    if (length === 0 || size === 0) return null;
    return { start: Math.max(0, size - length), end: size - 1 };
  }
  const start = Number(from);
  const end = to === "" ? size - 1 : Math.min(Number(to), size - 1);
  if (start >= size || end < start) return null;
  return { start, end };
}

/**
 * Types a browser may show inline: media the app embeds itself (`<img>`, `<audio>`, `<video>`), plain text and models.
 * Everything else is an attachment, so no stored file renders as a page on this host (HTML, SVG, XML with an XSL
 * stylesheet, PDF, ...); an allowlist, because a blocklist misses types nobody thought of (`text/xsl`).
 * `Content-Disposition` does not affect `fetch` or media elements, so the viewers work either way.
 */
const INLINE =
  /^(image\/(png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)|audio\/[\w.+-]+|video\/[\w.+-]+|text\/plain|model\/[\w.+-]+)\s*(;|$)/i;

/**
 * Script and style types. A same-origin `<script src>` or `<link rel=stylesheet>` would pass the shell's
 * `script-src 'self'` (ADR 0007), and neither `nosniff` nor the file's own CSP applies to such a load; as
 * `text/plain` the browser refuses to run or apply it. The text viewer reads the body and does not care.
 */
const EXECUTABLE =
  /^(text|application)\/(x-)?(javascript|ecmascript|jscript|livescript)\b|^text\/(css|js)\b|^text\/javascript1\.\d\b/i;

/** Fetch destinations that would run or apply a file: scripts, stylesheets, workers, worklets, XSLT. */
const REFUSED_DESTINATIONS = new Set([
  "script",
  "style",
  "worker",
  "sharedworker",
  "serviceworker",
  "audioworklet",
  "paintworklet",
  "xslt",
]);

/**
 * The `Content-Type` of a file. `blobs.mime` has no parameters (`normalizeMime`); text without a charset would be read
 * with a guessed encoding by a browser opening it directly. Kiste reads and shows text as UTF-8 (text viewer), hence here.
 * Script and style types are never sent (see `EXECUTABLE`).
 */
function contentType(mime: string) {
  if (EXECUTABLE.test(mime)) return "text/plain; charset=utf-8";
  return /^text\//i.test(mime) && !/;\s*charset=/i.test(mime) ? `${mime}; charset=utf-8` : mime;
}

/** `hull v2.glb` → `inline; filename="hull v2.glb"; filename*=UTF-8''hull%20v2.glb` */
function contentDisposition(type: "inline" | "attachment", filename: string) {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** Default for files: the content of a SHA-256 never changes. */
export const IMMUTABLE_CACHE = "private, max-age=31536000, immutable";

export type ServeBlobOptions = {
  /**
   * `Cache-Control` instead of `IMMUTABLE_CACHE`. Guest links (ADR 0019) use `private, no-cache`: every fetch goes
   * through the link check, a revocation takes effect on the next request, ETag and 304 remain.
   */
  cacheControl?: string;
};

/**
 * Serves a blob. User files never run as a document, script or stylesheet of this origin:
 * CSP `sandbox` prevents scripts (e.g. in SVG), only allowlisted types come inline, script and style types are not
 * sent, and script, style and worker loads are refused.
 */
export async function serveBlob(
  c: Context,
  blobs: BlobStore,
  blob: { sha256: string; size: number; mime: string },
  filename?: string,
  options: ServeBlobOptions = {},
) {
  const destination = c.req.header("sec-fetch-dest")?.toLowerCase();
  if (destination && REFUSED_DESTINATIONS.has(destination)) {
    return c.json(
      errorBody("destination_refused", `Stored files are not served as ${destination}`),
      403,
    );
  }
  const etag = `"${blob.sha256}"`;
  const inline = INLINE.test(blob.mime);
  const headers = new Headers({
    "Content-Type": contentType(blob.mime),
    ETag: etag,
    "Cache-Control": options.cacheControl ?? IMMUTABLE_CACHE,
    "Accept-Ranges": "bytes",
    "Content-Security-Policy":
      "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  if (filename || !inline) {
    headers.set(
      "Content-Disposition",
      contentDisposition(inline ? "inline" : "attachment", filename ?? blob.sha256),
    );
  }

  if (
    c.req
      .header("if-none-match")
      ?.split(",")
      .some((t) => t.trim() === etag)
  ) {
    return new Response(null, { status: 304, headers });
  }

  const range = parseRange(c.req.header("range"), blob.size);
  if (range === null) {
    headers.set("Content-Range", `bytes */${blob.size}`);
    // The error is JSON, not the file: without this, the blob's type (and its disposition) would label it.
    headers.set("Content-Type", "application/json");
    headers.delete("Content-Disposition");
    return c.json(
      errorBody("range_not_satisfiable", "Range lies outside the file"),
      416,
      Object.fromEntries(headers),
    );
  }
  const { start, end } = range ?? { start: 0, end: blob.size - 1 };
  headers.set("Content-Length", String(Math.max(0, end - start + 1)));
  if (range) headers.set("Content-Range", `bytes ${start}-${end}/${blob.size}`);

  const status = range ? 206 : 200;
  if (c.req.method === "HEAD" || blob.size === 0) return new Response(null, { status, headers });
  const stream = await blobs.get(blob.sha256, { start, end });
  return new Response(Readable.toWeb(stream) as ReadableStream, { status, headers });
}

/**
 * Whether a response of `serveBlob` belongs in the audit log as a fetch (`file.downloaded`): only `GET` with 200 or 206.
 * 304 (the client already has the file), 416 and `HEAD` serve no content. A video with many `Range` fetches is
 * condensed into one row by `recordAccess`.
 */
export function deliversContent(c: Context, res: Response) {
  return c.req.method === "GET" && (res.status === 200 || res.status === 206);
}

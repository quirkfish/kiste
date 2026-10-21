// Auslieferung gespeicherter Dateien: Range-Requests, ETag, sichere Header (N-4).
import { Readable } from "node:stream";
import type { BlobStore } from "@kiste/core/storage";
import type { Context } from "hono";
import { errorBody } from "./errors.ts";

export type ByteRange = { start: number; end: number };

/**
 * Wertet einen `Range`-Header für eine Datei der Länge `size` aus.
 * `undefined`: ganze Datei (kein oder nicht unterstützter Header, z. B. mehrere Bereiche);
 * `null`: Bereich nicht erfüllbar (416).
 */
export function parseRange(header: string | undefined, size: number): ByteRange | null | undefined {
  const match = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return undefined;
  const [, from = "", to = ""] = match;
  if (from === "" && to === "") return undefined;
  if (from === "") {
    // Suffix: die letzten N Bytes
    const length = Number(to);
    if (length === 0 || size === 0) return null;
    return { start: Math.max(0, size - length), end: size - 1 };
  }
  const start = Number(from);
  const end = to === "" ? size - 1 : Math.min(Number(to), size - 1);
  if (start >= size || end < start) return null;
  return { start, end };
}

// Typen, die ein Browser als Dokument mit Skripten ausführen könnte.
const ACTIVE =
  /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript)\b/i;

/**
 * Der `Content-Type` einer Datei. `blobs.mime` hat keine Parameter (`normalizeMime`); Text ohne Angabe läse ein Browser,
 * der ihn direkt öffnet, mit geratener Kodierung. Kiste liest und zeigt Text als UTF-8 (Text-Viewer), darum steht es hier.
 * Aktive Typen (HTML, SVG) kommen ohnehin als Download in der Sandbox und bleiben, wie sie sind.
 */
function contentType(mime: string, active: boolean) {
  return !active && /^text\//i.test(mime) && !/;\s*charset=/i.test(mime)
    ? `${mime}; charset=utf-8`
    : mime;
}

/** `rumpf v2.glb` → `inline; filename="rumpf v2.glb"; filename*=UTF-8''rumpf%20v2.glb` */
function contentDisposition(type: "inline" | "attachment", filename: string) {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** Standard für Dateien: Inhalt zu einem SHA-256 ändert sich nie. */
export const IMMUTABLE_CACHE = "private, max-age=31536000, immutable";

export type ServeBlobOptions = {
  /**
   * `Cache-Control` statt `IMMUTABLE_CACHE`. Gast-Links (ADR 0019) nehmen `private, no-cache`: Jeder Abruf geht durch
   * die Linkprüfung, ein Widerruf wirkt beim nächsten Request, ETag und 304 bleiben.
   */
  cacheControl?: string;
};

/**
 * Liefert einen Blob aus. Nutzerdateien laufen nie als Dokument dieses Ursprungs:
 * CSP `sandbox` verhindert Skripte (z. B. in SVG), aktive Typen kommen als Download.
 */
export async function serveBlob(
  c: Context,
  blobs: BlobStore,
  blob: { sha256: string; size: number; mime: string },
  filename?: string,
  options: ServeBlobOptions = {},
) {
  const etag = `"${blob.sha256}"`;
  const active = ACTIVE.test(blob.mime);
  const headers = new Headers({
    "Content-Type": contentType(blob.mime, active),
    ETag: etag,
    "Cache-Control": options.cacheControl ?? IMMUTABLE_CACHE,
    "Accept-Ranges": "bytes",
    "Content-Security-Policy":
      "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  if (filename || active) {
    headers.set(
      "Content-Disposition",
      contentDisposition(active ? "attachment" : "inline", filename ?? blob.sha256),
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
    return c.json(
      errorBody("range_not_satisfiable", "Bereich liegt außerhalb der Datei"),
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
 * Ob eine Antwort von `serveBlob` als Abruf ins Audit-Log gehört (`file.downloaded`): nur `GET` mit 200 oder 206. 304
 * (der Client hat die Datei schon), 416 und `HEAD` liefern keinen Inhalt aus. Ein Video mit vielen `Range`-Abrufen
 * verdichtet `recordAccess` zu einer Zeile.
 */
export function deliversContent(c: Context, res: Response) {
  return c.req.method === "GET" && (res.status === 200 || res.status === 206);
}

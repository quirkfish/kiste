import { createRoute, z } from "@hono/zod-openapi";
import { DomainError } from "@kiste/core";
import { type Db, getBlob, registerBlob } from "@kiste/core/db";
import type { BlobStore } from "@kiste/core/storage";
import { FileStore } from "@tus/file-store";
import { Server as TusServer } from "@tus/server";
import { bodyLimit } from "hono/body-limit";
import type { Logger } from "pino";
import { serveBlob } from "../download.ts";
import { errorBody } from "../errors.ts";
import { createRouter, errorResponses, json } from "../openapi.ts";

export const MAX_DIRECT_UPLOAD = 50 * 1024 * 1024;

export const BlobSchema = z
  .object({
    sha256: z.string(),
    size: z.number().int(),
    mime: z.string().openapi({
      description:
        "MIME-Typ, normalisiert: ohne Parameter (`; charset=…`), klein geschrieben; `application/octet-stream`, wenn der Uploader keinen brauchbaren nannte",
      example: "image/png",
    }),
  })
  .openapi("Blob");

/** `"abc…"` oder `abc…` → `abc…` */
const unquote = (etag: string | undefined) =>
  etag?.trim().replace(/^W\//, "").replace(/^"|"$/g, "");

export function blobRoutes({
  db,
  blobs,
  uploadDir,
  logger,
}: {
  db: Db;
  blobs: BlobStore;
  uploadDir: string;
  logger: Logger;
}) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "put",
      path: "/blobs",
      tags: ["Dateien"],
      summary: "Kleine Datei direkt hochladen (bis 50 MB); große Dateien über /uploads (tus)",
      description:
        "Der MIME-Typ der Datei ist der `Content-Type` des Requests, normalisiert gespeichert (ohne Parameter, klein geschrieben; ohne brauchbare Angabe `application/octet-stream`). Er bestimmt, ob Thumbnails und Metadaten entstehen.",
      middleware: [
        bodyLimit({
          maxSize: MAX_DIRECT_UPLOAD,
          onError: (c) =>
            c.json(errorBody("too_large", "Höchstens 50 MB; größere Dateien über /uploads"), 413),
        }),
      ] as const,
      request: {
        headers: z.object({
          "if-none-match": z.string().optional().openapi({
            description: "SHA-256 der Datei; existiert der Blob schon, wird der Body nicht gelesen",
          }),
        }),
        body: {
          required: true,
          content: {
            "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) },
          },
        },
      },
      responses: {
        200: json(BlobSchema, "Blob existierte bereits"),
        201: json(BlobSchema, "Gespeichert"),
        ...errorResponses(413, 422),
      },
    }),
    async (c) => {
      const known = unquote(c.req.valid("header")["if-none-match"]);
      const existing = known ? getBlob(db, known) : undefined;
      if (existing) {
        await c.req.raw.body?.cancel();
        return c.json(existing, 200);
      }
      const body = c.req.raw.body;
      if (!body) throw new DomainError("invalid", "Leerer Body");
      const { sha256, size } = await blobs.put(body);
      const before = getBlob(db, sha256);
      registerBlob(db, { sha256, size, mime: c.req.header("content-type") });
      const blob = getBlob(db, sha256);
      if (!blob) throw new Error("Blob nach dem Speichern nicht gefunden");
      return c.json(blob, before ? 200 : 201);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/blobs/{sha256}",
      tags: ["Dateien"],
      summary: "Datei per SHA-256 herunterladen (Range, ETag, unveränderlich cachebar)",
      description:
        "Der `Content-Type` ist der gespeicherte MIME-Typ (ohne Parameter); Text (`text/*`) kommt mit `; charset=utf-8`. Aktive Typen (HTML, SVG) werden als Download ausgeliefert.",
      request: {
        params: z.object({
          sha256: z
            .string()
            .regex(/^[0-9a-f]{64}$/)
            .openapi({ param: { name: "sha256", in: "path" } }),
        }),
        headers: z.object({ range: z.string().optional().openapi({ example: "bytes=0-1023" }) }),
      },
      responses: {
        200: {
          description: "Ganze Datei",
          content: {
            "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) },
          },
        },
        206: { description: "Teilbereich" },
        304: { description: "Unverändert (ETag)" },
        416: { description: "Bereich nicht erfüllbar" },
        ...errorResponses(404),
      },
    }),
    async (c) => {
      const blob = getBlob(db, c.req.valid("param").sha256);
      if (!blob) throw new DomainError("not_found", "Blob nicht gefunden");
      return serveBlob(c, blobs, blob);
    },
  );

  // Fortsetzbarer Upload nach tus 1.0 (https://tus.io). Fertige Uploads wandern in den BlobStore;
  // der SHA-256 steht im Antwort-Header `Kiste-Blob-Sha256`.
  const datastore = new FileStore({
    directory: uploadDir,
    expirationPeriodInMilliseconds: 7 * 24 * 60 * 60 * 1000,
  });
  const tus = new TusServer({
    path: "/api/v1/uploads",
    datastore,
    relativeLocation: true,
    async onUploadFinish(_req, upload) {
      // ponytail: kopiert die fertige Datei in den BlobStore; bei sehr großen Dateien wäre Umbenennen schneller.
      const { sha256, size } = await blobs.put(datastore.read(upload.id));
      registerBlob(db, { sha256, size, mime: upload.metadata?.filetype });
      await datastore.remove(upload.id);
      return { headers: { "Kiste-Blob-Sha256": sha256 } };
    },
  });
  setInterval(
    () =>
      tus
        .cleanUpExpiredUploads()
        .catch((err) => logger.warn({ err }, "Aufräumen der Uploads fehlgeschlagen")),
    60 * 60 * 1000,
  ).unref();

  router.all("/uploads", (c) => tus.handleWeb(c.req.raw));
  router.all("/uploads/*", (c) => tus.handleWeb(c.req.raw));
  router.openAPIRegistry.registerPath({
    method: "post",
    path: "/uploads",
    tags: ["Dateien"],
    summary:
      "Fortsetzbaren Upload anlegen (tus 1.0, Erweiterungen creation, termination, expiration)",
    description:
      "Weitere Anfragen (HEAD, PATCH, DELETE) gehen an die URL aus dem `Location`-Header. Nach dem letzten PATCH enthält `Kiste-Blob-Sha256` den Hash des Blobs. Der MIME-Typ ist das Metadatum `filetype` aus `Upload-Metadata`, normalisiert gespeichert wie bei `PUT /blobs`.",
    responses: { 201: { description: "Upload angelegt" }, ...errorResponses() },
  });

  return router;
}

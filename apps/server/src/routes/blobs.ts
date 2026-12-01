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
        "MIME type, normalized: without parameters (`; charset=…`), lowercase; `application/octet-stream` if the uploader gave none that is usable",
      example: "image/png",
    }),
  })
  .openapi("Blob");

/** `"abc…"` or `abc…` → `abc…` */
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
      tags: ["Files"],
      summary: "Upload a small file directly (up to 50 MB); large files via /uploads (tus)",
      description:
        "The MIME type of the file is the `Content-Type` of the request, stored normalized (without parameters, lowercase; without a usable value `application/octet-stream`). It determines whether thumbnails and metadata are created.",
      middleware: [
        bodyLimit({
          maxSize: MAX_DIRECT_UPLOAD,
          onError: (c) =>
            c.json(errorBody("too_large", "At most 50 MB; larger files via /uploads"), 413),
        }),
      ] as const,
      request: {
        headers: z.object({
          "if-none-match": z.string().optional().openapi({
            description: "SHA-256 of the file; if the blob already exists, the body is not read",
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
        200: json(BlobSchema, "Blob already existed"),
        201: json(BlobSchema, "Stored"),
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
      if (!blob) throw new Error("Blob not found after storing");
      return c.json(blob, before ? 200 : 201);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/blobs/{sha256}",
      tags: ["Files"],
      summary: "Download a file by SHA-256 (range, ETag, immutably cacheable)",
      description:
        "The `Content-Type` is the stored MIME type (without parameters); text (`text/*`) comes with `; charset=utf-8`. Active types (HTML, SVG) are served as downloads.",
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
          description: "Whole file",
          content: {
            "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) },
          },
        },
        206: { description: "Partial content" },
        304: { description: "Not modified (ETag)" },
        416: { description: "Range not satisfiable" },
        ...errorResponses(404),
      },
    }),
    async (c) => {
      const blob = getBlob(db, c.req.valid("param").sha256);
      if (!blob) throw new DomainError("not_found", "Blob not found");
      return serveBlob(c, blobs, blob);
    },
  );

  // Resumable upload according to tus 1.0 (https://tus.io). Finished uploads move into the BlobStore; the SHA-256 is
  // in the response header `Kiste-Blob-Sha256`.
  const datastore = new FileStore({
    directory: uploadDir,
    expirationPeriodInMilliseconds: 7 * 24 * 60 * 60 * 1000,
  });
  const tus = new TusServer({
    path: "/api/v1/uploads",
    datastore,
    relativeLocation: true,
    async onUploadFinish(_req, upload) {
      // ponytail: copies the finished file into the BlobStore; renaming would be faster for very large files.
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
        .catch((err) => logger.warn({ err }, "cleaning up the uploads failed")),
    60 * 60 * 1000,
  ).unref();

  router.all("/uploads", (c) => tus.handleWeb(c.req.raw));
  router.all("/uploads/*", (c) => tus.handleWeb(c.req.raw));
  router.openAPIRegistry.registerPath({
    method: "post",
    path: "/uploads",
    tags: ["Files"],
    summary: "Create a resumable upload (tus 1.0, extensions creation, termination, expiration)",
    description:
      "Further requests (HEAD, PATCH, DELETE) go to the URL from the `Location` header. After the last PATCH, `Kiste-Blob-Sha256` contains the hash of the blob. The MIME type is the metadata item `filetype` from `Upload-Metadata`, stored normalized as with `PUT /blobs`.",
    responses: { 201: { description: "Upload created" }, ...errorResponses() },
  });

  return router;
}

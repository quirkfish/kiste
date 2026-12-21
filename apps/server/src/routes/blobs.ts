import { createRoute, z } from "@hono/zod-openapi";
import { DomainError } from "@kiste/core";
import { type Db, getBlob, readableBlobs, registerBlob, uploadedBlobView } from "@kiste/core/db";
import type { BlobStore } from "@kiste/core/storage";
import { FileStore } from "@tus/file-store";
import { Server as TusServer } from "@tus/server";
import { bodyLimit } from "hono/body-limit";
import type { Logger } from "pino";
import { type Actor, issuerOf } from "../auth.ts";
import { blobReachOf } from "../blob-reach.ts";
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

/**
 * Metadata key of a tus upload that names who created it (S-08). Set by the server on creation, over whatever the
 * client sent; only the same actor may resume, inspect or delete the upload.
 */
const OWNER_KEY = "kisteOwner";

/** Form of a tus upload ID (16 random bytes, hex). */
const UPLOAD_ID = /^[0-9a-f]{32}$/;

/** Who an actor is for ownership of an upload: kind, user and token, as for the issuer of a presigned URL. */
const ownerOf = (actor: Actor) => {
  const { kind, userId, tokenId } = issuerOf(actor);
  return `${kind}:${userId ?? ""}:${tokenId ?? ""}`;
};

/** Who uploads, for `registerBlob`: the user and the API token used (`null` for session and admin token). */
const uploaderOf = (actor: Actor) => {
  const { userId, tokenId } = issuerOf(actor);
  return { userId, tokenId };
};

/** `"abc…"` or `abc…` → `abc…` */
const unquote = (etag: string | undefined) =>
  etag?.trim().replace(/^W\//, "").replace(/^"|"$/g, "");

export function blobRoutes({
  db,
  blobs,
  uploadDir,
  logger,
  maxUploadBytes,
}: {
  db: Db;
  blobs: BlobStore;
  uploadDir: string;
  logger: Logger;
  /** KISTE_MAX_UPLOAD_BYTES: the largest upload, announced in `Upload-Length` and counted while streaming. */
  maxUploadBytes: number;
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
            description:
              "SHA-256 of the file; if the blob already exists and the caller may read it (referenced in a project the caller can see, or uploaded by the caller's user), the body is not read",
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
      const actor = c.get("actor");
      // Only a blob the actor may read counts as existing (#34): a foreign one is read and stored like a new one, and
      // its uploader may use it from then on.
      const readable = (sha: string) => readableBlobs(db, [sha], blobReachOf(actor)).has(sha);
      const known = unquote(c.req.valid("header")["if-none-match"]);
      const existing = known && readable(known) ? getBlob(db, known) : undefined;
      if (existing) {
        await c.req.raw.body?.cancel();
        return c.json(existing, 200);
      }
      const body = c.req.raw.body;
      if (!body) throw new DomainError("invalid", "Leerer Body");
      const { sha256, size } = await blobs.put(body);
      const before = readable(sha256);
      const mime = c.req.header("content-type");
      const blob = registerBlob(db, { sha256, size, mime }, uploaderOf(actor));
      if (!blob) throw new Error("Blob not found after storing");
      // The caller's own type for a blob it could not read before: the stored one would reveal an earlier upload.
      return c.json(uploadedBlobView(blob, mime, before), before ? 200 : 201);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/blobs/{sha256}",
      tags: ["Files"],
      summary: "Download a file by SHA-256 (range, ETag, immutably cacheable)",
      description:
        "The `Content-Type` is the blob's MIME type, the one of its first upload (without parameters; a version's file routes use the type declared for that file instead); text (`text/*`) comes with `; charset=utf-8`, script and style types as `text/plain`. Only images, audio, video, plain text and models come inline, everything else as a download; script, style and worker loads (`Sec-Fetch-Dest`) are refused with 403. Only a blob that a version in a project the caller can see references, or that the caller's user uploaded, can be read; any other answers 404 like an unknown one.",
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
      const { sha256 } = c.req.valid("param");
      // A blob the actor may not read looks like an unknown one (#34).
      const blob = readableBlobs(db, [sha256], blobReachOf(c.get("actor"))).has(sha256)
        ? getBlob(db, sha256)
        : undefined;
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
  /** The owner of a creating request, for `onUploadCreate`; tus passes the same `Request` through. */
  const creators = new WeakMap<Request, string>();
  const tus = new TusServer({
    path: "/api/v1/uploads",
    datastore,
    relativeLocation: true,
    // Larger than allowed: 413 when creating (`Upload-Length`) and while streaming (also with `Upload-Defer-Length`).
    maxSize: maxUploadBytes,
    // No CORS headers: only the own origin uses /uploads (the web UI), and tus would answer `*`.
    allowedOrigins: () => false,
    async onUploadCreate(req, upload) {
      const owner = creators.get(req);
      if (!owner) throw new Error("tus upload created without an owner");
      return { metadata: { ...upload.metadata, [OWNER_KEY]: owner } };
    },
    async onUploadFinish(_req, upload) {
      // ponytail: copies the finished file into the BlobStore; renaming would be faster for very large files.
      const { sha256, size } = await blobs.put(datastore.read(upload.id));
      // The creator's user and token (`ownerOf`: kind, user, token) uploaded it (#34).
      const [, userId, tokenId] = upload.metadata?.[OWNER_KEY]?.split(":") ?? [];
      registerBlob(
        db,
        { sha256, size, mime: upload.metadata?.filetype },
        { userId: userId || null, tokenId: tokenId || null },
      );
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

  /** 405 for `GET`: there is no reading path for uploads (ADR 0016); tus would serve a finished file. */
  const noReading = () =>
    new Response(JSON.stringify(errorBody("method_not_allowed", "Uploads cannot be read")), {
      status: 405,
      headers: { "content-type": "application/json", allow: "POST, HEAD, PATCH, DELETE, OPTIONS" },
    });
  router.all("/uploads", (c) => {
    if (c.req.method === "GET") return noReading();
    if (c.req.method === "POST") creators.set(c.req.raw, ownerOf(c.get("actor")));
    return tus.handleWeb(c.req.raw);
  });
  router.all("/uploads/*", async (c) => {
    if (c.req.method === "GET") return noReading();
    if (c.req.method !== "OPTIONS") {
      const id = c.req.path.split("/").at(-1) ?? "";
      // Someone else's upload looks like an unknown one (ADR 0008). One without an owner (created before this check)
      // belongs to nobody; it expires after seven days. tus IDs are 32 hex digits; anything else is no upload.
      const upload = UPLOAD_ID.test(id)
        ? await datastore.getUpload(id).catch(() => undefined)
        : undefined;
      if (!upload || upload.metadata?.[OWNER_KEY] !== ownerOf(c.get("actor"))) {
        return c.json(errorBody("not_found", "Upload not found"), 404);
      }
    }
    return tus.handleWeb(c.req.raw);
  });
  router.openAPIRegistry.registerPath({
    method: "post",
    path: "/uploads",
    tags: ["Files"],
    summary: "Create a resumable upload (tus 1.0, extensions creation, termination, expiration)",
    description:
      "Further requests (HEAD, PATCH, DELETE) go to the URL from the `Location` header; only the actor that created the upload (same kind of sign-in, user and token) may send them, anyone else gets 404. `GET` is 405: an upload cannot be read back. At most `KISTE_MAX_UPLOAD_BYTES` (default 4 GiB), otherwise 413 on creation or while sending. After the last PATCH, `Kiste-Blob-Sha256` contains the hash of the blob. The MIME type is the metadata item `filetype` from `Upload-Metadata`, stored normalized as with `PUT /blobs`.",
    responses: { 201: { description: "Upload created" }, ...errorResponses() },
  });

  return router;
}

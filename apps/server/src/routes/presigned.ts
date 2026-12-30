// Presigned URLs (F-61, ADR 0009): agents transfer files with `curl`, without a token in the request and without
// JSON or Base64. Issuing needs sign-in; redeeming does not, but needs the signature, expiry and the issuer's rights.
import { createRoute, z } from "@hono/zod-openapi";
import { DomainError, type TokenScope, uploadWarnings } from "@kiste/core";
import {
  createUploadIntent,
  type Db,
  getUploadIntent,
  getVersion,
  getVersionById,
  listRenditions,
  owningProjectId,
  type UploadIntent,
  uploadInputProject,
  uploadIntentResult,
  uploadTargetNotFound,
  uploadTargetProject,
  versionTarget,
} from "@kiste/core/db";
import { createdVersionWarnings } from "@kiste/core/jobs";
import type { BlobStore, StagedBlob } from "@kiste/core/storage";
import { type FulfilledUpload, fulfilUploadIntent } from "@kiste/core/versions";
import type { Context } from "hono";
import { allowedProjects, assertProjectRole, can, canAnywhere } from "../access.ts";
import { type AccessRecorder, auditContext, issuerContext } from "../audit.ts";
import { type Issuer, issuerActor, issuerOf } from "../auth.ts";
import { blobReachOf } from "../blob-reach.ts";
import { deliversContent, serveBlob } from "../download.ts";
import { ApiError } from "../errors.ts";
import { IdempotencyHeaders, idempotencyErrors, idempotent, replayable } from "../idempotency.ts";
import { createRouter, errorResponse, errorResponses, json, jsonBody } from "../openapi.ts";
import type { Presigner } from "../presign.ts";
import type { PublicUrl } from "../public-url.ts";
import {
  CandidateSchema,
  DownloadUrlCreate,
  DownloadUrlSchema,
  toCandidateDto,
  toVersionDto,
  UploadIntentCreate,
  UploadIntentSchema,
  VersionSchema,
  webUrl,
} from "../schemas.ts";
import { BlobSchema } from "./blobs.ts";

/** How long a download URL is valid. */
export const DOWNLOAD_URL_TTL_MS = 15 * 60 * 1000;

const tags = ["Files"];

// ---------------------------------------------------------------- Schemas

/** The signature from the URL; never build it yourself. Errors never name it, the request log writes no query. */
const Signature = z
  .string()
  .max(100)
  .openapi({ description: "Signature from the issued URL; pass it on unchanged" });

const Binary = {
  "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) },
};

const UPLOAD_INTENT_DESCRIPTION = `For agents and scripts that transfer a file without a token in the request, without tus and without JSON (F-61). The response contains a URL to which exactly one file goes via \`PUT\`, without sign-in:

\`\`\`sh
URL=$(curl -fsS -H "Authorization: Bearer $KISTE_TOKEN" -H "Content-Type: application/json" \\
  -d '{"target":{"kind":"version","assetId":"…"},"path":"image.png","mime":"image/png"}' \\
  "$KISTE_URL/api/v1/upload-intents" | jq -r .url)
curl -sS --fail-with-body -T image.png "$URL"
\`\`\`

When uploading, use \`--fail-with-body\` (curl 7.76+) instead of \`-f\`: \`-f\` drops the body of an error response, i.e. code and \`details\` (such as \`url_used\`, \`sha256_mismatch\`, \`too_large\`, \`issuer_not_authorized\`).

The URL is valid for one hour and can be redeemed once. Redeeming creates what \`target\` describes (new version, new asset with a first version, or candidate of a set), with note, metadata, provenance and supplied renditions (blobs already uploaded) of this intent; the file is the main file under \`path\`. The issuer's rights at that time count: token not revoked or expired (issued with a session: that session still open), user active, scope \`write\` and at least the role editor in the project the target is in by then. An unknown target, or one in another project, yields 404 here as with the REST routes.

A fixed \`slug\` for target \`asset\` that another asset has taken by the time of redeeming yields 409 \`conflict\` on every redemption; the URL does not expire because of it, but never succeeds. Then issue a new intent with another \`slug\` (or without).

Issuing needs the role editor in the target's project (otherwise 403 \`insufficient_role\`, without an intent being created); whoever is editor nowhere gets that 403 before anything else. A repetition with \`Idempotency-Key\` checks the role in the project the target is in now, again.

Target \`blob\` (\`{ "kind": "blob" }\`): the file only becomes a blob, without version and project, e.g. a rendition such as \`preview-glb\` for a \`.blend\`. The upload's response names its SHA-256; it then goes into \`renditions\` of a further intent or of \`POST /assets/{id}/versions\` (hash-first). \`path\` names only the file; \`note\`, \`metadata\`, \`provenance\` and \`renditions\` yield 422 \`invalid\`. There is no 404 here: instead of a role in the project, issuing and redeeming need the role editor in some reachable project (floor rule as with \`PUT /blobs\`; otherwise 403 \`insufficient_role\` when issuing, 403 \`issuer_not_authorized\` when redeeming). A blob without a version does not go into the audit log.`;

const UPLOAD_DESCRIPTION = `Without sign-in, the signature in the URL is enough (e.g. \`curl -sS --fail-with-body -T image.png "$URL"\`, not \`-f\`: it drops the body of an error response). The body is the file, raw and streamed, at most \`KISTE_MAX_UPLOAD_BYTES\` (default 4 GiB), otherwise 413. With \`X-Content-SHA256\` the server checks the content, 422 \`sha256_mismatch\` on a mismatch.

Response as with the REST routes: the new version, with target \`candidate\` the candidate; metadata and thumbnails follow via job. 403 for a wrong signature (\`invalid_signature\`), an expired (\`url_expired\`) or already used URL (\`url_used\`) and when the issuer may no longer do it or the target no longer exists (\`issuer_not_authorized\`). With \`url_used\`, \`error.details\` names what the first upload created: \`{ kind: "version" | "candidate", versionId, assetId, ref, number }\` (for a candidate \`versionId\` is the candidate ID, \`assetId\` the set ID). Whoever lost the response to their upload thus learns with a second \`PUT\` that the file arrived; \`details\` is missing if the issuer may no longer write to the project.

With target \`blob\` the response is the blob, \`{ sha256, size, mime }\`; give this SHA-256 in \`renditions\` (\`[{ kind, sha256 }]\`). Neither a version nor a job is created. \`url_used\` never has \`details\` here (there is no created object): whoever lost the response knows the SHA-256 of their file, and \`GET /blobs/{sha256}\` shows whether it arrived. A second upload to the same URL while one is running yields 409 \`upload_in_progress\` without the server reading anything. A failed attempt (409, 413, 422, abort) does not use up the URL and leaves no file behind.`;

const DOWNLOAD_URL_DESCRIPTION = `A URL that serves the file without sign-in, for 15 minutes and any number of times (also with \`Range\`), e.g. \`curl -fsS -o image.png "$URL"\`. On fetching, the issuer's rights at that time count (token not revoked or expired, or for a URL issued with a session that session still open; user active, scope \`read\`, at least viewer in the project).`;

const DOWNLOAD_DESCRIPTION = `Without sign-in, the signature in the URL is enough. Like \`GET /assets/{id}/versions/{n}/files/{path}\` or \`GET /blobs/{sha256}\`: \`Range\`, \`ETag\`, safe headers. 403 for a wrong signature (\`invalid_signature\`), an expired URL (\`url_expired\`) and when the issuer may no longer do it (\`issuer_not_authorized\`).`;

// ---------------------------------------------------------------- Download URLs

/**
 * What a download URL serves, who issued it and until when it is valid. It is the ID in the URL itself
 * (base64url JSON, signed), so download URLs need no rows in the database.
 */
const DownloadGrant = z
  .object({
    v: z.string(),
    p: z.string().optional(),
    r: z.string().optional(),
    // Kind of issuer (`ISSUER_KINDS`); `issuerActor` checks it against `u`, `t` and `s`.
    k: z.string(),
    u: z.string().nullable(),
    t: z.string().nullable(),
    // The issuing session (`getSession(…).ref`, issue #38); missing in grants from before, which then no longer apply.
    s: z.string().nullable().optional(),
    e: z.number().int(),
  })
  .strict();
type DownloadGrant = z.infer<typeof DownloadGrant>;

const encodeGrant = (grant: DownloadGrant) =>
  Buffer.from(JSON.stringify(grant)).toString("base64url");

function decodeGrant(id: string): DownloadGrant | undefined {
  try {
    return DownloadGrant.parse(JSON.parse(Buffer.from(id, "base64url").toString()));
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- Errors when redeeming

/** Instead of a project: for a target without a project (`blob`) the floor rule applies (ADR 0016). */
const ANYWHERE = Symbol("anywhere");
/** Where the issuer must be allowed: in the project (`undefined`: cannot be determined, fail closed) or `ANYWHERE`. */
type Where = string | undefined | typeof ANYWHERE;

const invalidSignature = () => new ApiError(403, "invalid_signature", "Invalid or altered URL");
const expired = () => new ApiError(403, "url_expired", "The URL has expired");
const intentExpired = () =>
  new ApiError(
    410,
    "intent_expired",
    "The upload intent for this Idempotency-Key has expired; create a new one with a new key",
  );

/** Upload over the limit: abort before reading on; `BlobStore.stage` removes the partial file. */
class TooLarge extends Error {}

/** Passes the body through and aborts as soon as it exceeds `max` bytes. */
async function* limited(body: ReadableStream<Uint8Array>, max: number) {
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > max) throw new TooLarge();
    yield chunk;
  }
}

export function presignedRoutes({
  db,
  blobs,
  publicUrl,
  presigner,
  maxUploadBytes,
  access,
}: {
  db: Db;
  blobs: BlobStore;
  /** The URLs are absolute. */
  publicUrl: PublicUrl;
  presigner: Presigner;
  maxUploadBytes: number;
  /** Writes issuing and redeeming of download URLs to the audit log (fail-open). */
  access: AccessRecorder;
}) {
  const router = createRouter();
  const apiUrl = (c: Context, path: string) => webUrl(publicUrl(c), `/api/v1${path}`);
  /** Intents an upload is currently running through. */
  const uploading = new Set<string>();

  /**
   * Whether the issuer, as they stand now, may still do it (ADR 0008, ADR 0016): token and user still valid, and they
   * may exercise `scope` in the target's project (`can`: scope, visibility and role; uploading needs editor,
   * downloading viewer). Fail closed: if the project cannot be determined (`undefined`), that counts as not allowed.
   * `ANYWHERE` (target `blob`, without a project): the floor rule, `scope` in some reachable project.
   */
  function issuerMay(issuer: Issuer, scope: TokenScope, where: Where) {
    const actor = issuerActor(db, issuer);
    if (!actor) return false;
    if (where === ANYWHERE) return canAnywhere(actor, scope);
    return where !== undefined && can(actor, scope, where);
  }

  /**
   * Like `issuerMay`, but throws 403 `issuer_not_authorized`. The message only distinguishes whether the issuer
   * itself no longer applies or the target: a target that no longer exists and one in a project the issuer may no
   * longer see look the same (ADR 0008: someone else's like unknown).
   */
  function authorizeIssuer(issuer: Issuer, scope: TokenScope, where: Where) {
    if (issuerMay(issuer, scope, where)) return;
    const issuerValid = !!issuerActor(db, issuer)?.scopes.includes(scope);
    throw new ApiError(
      403,
      "issuer_not_authorized",
      !issuerValid
        ? "Whoever issued the URL may no longer do this (signed out, token revoked or expired, user disabled)"
        : where === ANYWHERE
          ? "Whoever issued the URL no longer has the required role in any reachable project"
          : "The target of the URL no longer exists, or whoever issued it no longer has access to its project",
    );
  }

  /** Response to creating an intent, with the signed URL. */
  const intentResponse = (c: Context, intent: UploadIntent) => ({
    id: intent.id,
    url: apiUrl(
      c,
      `/upload-intents/${intent.id}?sig=${presigner.sign("upload", intent.id, intent.issuerKind)}`,
    ),
    method: "PUT" as const,
    expiresAt: intent.expiresAt.toISOString(),
  });

  const intentIssuer = (intent: UploadIntent): Issuer => ({
    kind: intent.issuerKind,
    userId: intent.issuedBy,
    tokenId: intent.tokenId,
    sessionRef: intent.sessionRef,
  });

  // Like the route `POST /upload-intents` (scope table): uploading is writing. A blob has no project, the floor rule
  // applies to it; any other target whose project cannot be determined stays fail closed.
  const authorizeUpload = (intent: UploadIntent) => {
    const issuer = intentIssuer(intent);
    authorizeIssuer(
      issuer,
      "write",
      intent.target.kind === "blob" ? ANYWHERE : uploadTargetProject(db, intent.target),
    );
    // The blobs the issuer may attach as of now (#34); `authorizeIssuer` has just found the actor.
    const actor = issuerActor(db, issuer);
    return actor && blobReachOf(actor);
  };

  /**
   * 403 `url_used` for an intent already redeemed. `details` names what redeeming created: this way an agent whose
   * response to the upload got lost learns that the file arrived and which version was created. Only as long as the
   * issuer may still write to the project it is in now; otherwise the URL reveals nothing anymore, as with
   * `issuer_not_authorized`.
   */
  function urlUsed(id: string) {
    const intent = getUploadIntent(db, id);
    const result = intent && uploadIntentResult(db, intent);
    const visible = intent && result && issuerMay(intentIssuer(intent), "write", result.projectId);
    return new ApiError(
      403,
      "url_used",
      "The URL has already been used",
      visible
        ? {
            kind: result.kind,
            versionId: result.versionId,
            assetId: result.assetId,
            ref: result.ref,
            number: result.number,
          }
        : undefined,
    );
  }

  router.openapi(
    createRoute({
      method: "post",
      path: "/upload-intents",
      tags,
      summary: "Presigned upload URL for a file (valid for 1 hour, usable once)",
      description: UPLOAD_INTENT_DESCRIPTION,
      // Only the ID is stored, never the URL with the signature; a repetition derives it anew from the intent.
      middleware: [
        idempotent(db, {
          stored: (body) => ({ id: (body as { id: string }).id }),
          replayed: (stored, actor, c) => {
            const intent = getUploadIntent(db, (stored as { id: string }).id);
            // Used: the same URL, its PUT reports `url_used`, so the client learns that the file arrived. Expired
            // (unused) or gone: nothing works with this URL anymore, a new intent needs a new key.
            if (!intent || (!intent.usedAt && intent.expiresAt <= new Date()))
              throw intentExpired();
            // A blob has no project; `authorize` has already checked the floor rule again before `idempotent`.
            if (intent.target.kind === "blob") return intentResponse(c, intent);
            // The role in the project the target is in now, as the first time; if the target is gone, the intent counts
            // as expired.
            const projectId = uploadTargetProject(db, intent.target);
            if (projectId === undefined) throw intentExpired();
            assertProjectRole(actor, projectId, "editor", uploadTargetNotFound(intent.target.kind));
            return intentResponse(c, intent);
          },
        }),
      ] as const,
      request: { ...jsonBody(UploadIntentCreate), headers: IdempotencyHeaders },
      responses: {
        201: replayable(json(UploadIntentSchema, "Created")),
        ...errorResponses(404),
        ...idempotencyErrors(),
        410: errorResponse(
          "The upload intent for this `Idempotency-Key` has expired (`intent_expired`); create a new one with a new key",
        ),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const input = c.req.valid("json");
      // First 404 like an unknown target, then the role in the target's project (ADR 0016), then as before. A blob has
      // no project: for it the floor rule suffices, which `authorize` checked before (entry with `floor`).
      if (input.target.kind !== "blob") {
        assertProjectRole(
          actor,
          uploadInputProject(db, input.target),
          "editor",
          uploadTargetNotFound(input.target.kind),
        );
      }
      const issuer = issuerOf(actor);
      const intent = createUploadIntent(
        db,
        {
          ...input,
          issuerKind: issuer.kind,
          issuedBy: issuer.userId,
          tokenId: issuer.tokenId,
          sessionRef: issuer.sessionRef,
          blobReach: blobReachOf(actor),
        },
        allowedProjects(actor),
      );
      // What the version will lack is known now: the agent reads it before it uploads (ADR 0034).
      const warnings =
        input.target.kind === "blob"
          ? []
          : uploadWarnings(
              { mime: input.mime ?? "", path: input.path },
              (input.renditions ?? []).map((r) => r.kind),
            );
      return c.json(
        { ...intentResponse(c, intent), ...(warnings.length > 0 ? { warnings } : {}) },
        201,
      );
    },
  );

  const tooLarge = () =>
    new ApiError(
      413,
      "too_large",
      `At most ${maxUploadBytes} bytes per file (KISTE_MAX_UPLOAD_BYTES)`,
    );

  router.openapi(
    createRoute({
      method: "put",
      path: "/upload-intents/{id}",
      tags,
      security: [],
      summary: "Send a file to a presigned upload URL, without sign-in (`curl -T`)",
      description: UPLOAD_DESCRIPTION,
      request: {
        params: z.object({
          id: z
            .string()
            .max(100)
            .openapi({ param: { name: "id", in: "path" } }),
        }),
        query: z.object({ sig: Signature }),
        headers: z.object({
          "x-content-sha256": z
            .string()
            .regex(/^[0-9a-fA-F]{64}$/)
            .optional()
            .openapi({ description: "SHA-256 of the file (hex); if the content differs, 422" }),
        }),
        body: { required: true, content: Binary },
      },
      responses: {
        201: json(
          z.union([CandidateSchema, VersionSchema, BlobSchema]),
          "Created: with target `candidate` the candidate, with target `blob` the blob, otherwise the new version",
        ),
        ...errorResponses(404, 409, 413, 422),
      },
    }),
    async (c) => {
      // From here the expiry counts: an upload that starts before it may finish afterwards.
      const startedAt = new Date();
      const { id } = c.req.valid("param");
      const body = c.req.raw.body;
      // Everything that can be decided without the body comes before reading: a 4 GiB upload should not run in vain.
      const intent = getUploadIntent(db, id);
      // The issuer kind decides how it was signed (admin: bound to the admin token, presign.ts).
      if (!intent || !presigner.verify("upload", id, intent.issuerKind, c.req.valid("query").sig))
        throw invalidSignature();
      if (intent.usedAt) throw urlUsed(id);
      // Early, so no expired upload runs; `fulfilUploadIntent` checks it again in the transaction.
      if (intent.expiresAt <= startedAt) throw expired();
      authorizeUpload(intent);
      if (Number(c.req.header("content-length") ?? 0) > maxUploadBytes) {
        await body?.cancel();
        throw tooLarge();
      }
      if (!body) throw new DomainError("invalid", "Leerer Body");
      // At most one upload at a time per intent, otherwise each concurrent one would write its file; the process is
      // the only one (N-2), the check is synchronous and thus atomic. If the upload ends without success, the URL is free again.
      if (uploading.has(id)) {
        throw new DomainError(
          "conflict",
          "An upload is already running through this URL",
          "upload_in_progress",
        );
      }
      uploading.add(id);
      let staged: StagedBlob | undefined;
      try {
        try {
          staged = await blobs.stage(limited(body, maxUploadBytes));
        } catch (err) {
          if (err instanceof TooLarge) throw tooLarge();
          throw err;
        }
        const expected = c.req.valid("header")["x-content-sha256"]?.toLowerCase();
        if (expected && expected !== staged.sha256) {
          throw new DomainError(
            "invalid",
            `SHA-256 of the file is ${staged.sha256}, not ${expected}`,
            "sha256_mismatch",
          );
        }
        // Single use, renewed permission check, creation and finally storing the file in one transaction: whatever
        // fails before leaves no file in the store.
        let created: FulfilledUpload;
        try {
          created = fulfilUploadIntent(
            db,
            id,
            {
              sha256: staged.sha256,
              size: staged.size,
              mime: intent.mime ?? c.req.header("content-type"),
              commit: staged.commit,
            },
            authorizeUpload,
            startedAt,
            undefined,
            // The issuer acts (ADR 0009), not the HTTP client.
            issuerContext(intentIssuer(intent), c.get("requestId") ?? null),
          );
        } catch (err) {
          // Another upload has redeemed the intent since the check above: the same response as there.
          if (err instanceof DomainError && err.reason === "url_used") throw urlUsed(id);
          throw err;
        }
        if (created.kind === "blob") return c.json(created.blob, 201);
        if (created.kind !== "candidates") {
          return c.json(
            {
              ...toVersionDto(created.version),
              warnings: createdVersionWarnings(db, created.version),
            },
            201,
          );
        }
        const [candidate] = created.candidates;
        if (!candidate) throw new Error("Upload intent redeemed without a candidate");
        // A fresh candidate is never kept; without an actor no project is visible.
        return c.json(
          {
            ...toCandidateDto(candidate, [], publicUrl(c)),
            warnings: createdVersionWarnings(db, candidate),
          },
          201,
        );
      } finally {
        uploading.delete(id);
        // After `commit` nothing is left; otherwise it is the never-stored file of a failed attempt.
        await staged?.discard();
      }
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/download-urls",
      tags,
      summary: "Presigned download URL for a file or rendition of a version (15 minutes)",
      description: DOWNLOAD_URL_DESCRIPTION,
      request: jsonBody(DownloadUrlCreate),
      responses: { 200: json(DownloadUrlSchema, "Issued"), ...errorResponses(404) },
    }),
    (c) => {
      const actor = c.get("actor");
      const { assetId, version: number, path, rendition } = c.req.valid("json");
      // An asset from another project looks like an unknown one (ADR 0008).
      assertProjectRole(actor, owningProjectId(db, "asset", assetId), "viewer", "Asset not found");
      const version = getVersion(db, assetId, number);
      if (path !== undefined && !version.files.some((f) => f.path === path)) {
        throw new DomainError("not_found", `File "${path}" not found`);
      }
      if (
        rendition !== undefined &&
        !listRenditions(db, version.id).some((r) => r.kind === rendition)
      ) {
        throw new DomainError("not_found", `Rendition "${rendition}" not found`);
      }
      const issuer = issuerOf(actor);
      const expiresAt = Date.now() + DOWNLOAD_URL_TTL_MS;
      const id = encodeGrant({
        v: version.id,
        p: path,
        r: rendition,
        k: issuer.kind,
        u: issuer.userId,
        t: issuer.tokenId,
        s: issuer.sessionRef,
        e: expiresAt,
      });
      const sig = presigner.sign("download", id, issuer.kind);
      // Only after the checks: a 404 writes nothing. Condensed, because a token with `read` can issue any number of
      // URLs; `count` counts the issuances.
      access.record(auditContext(c), () => ({
        action: "download_url.issued",
        ...versionTarget(db, assetId, number),
        // The schema requires exactly one of `path` and `rendition`.
        details: path !== undefined ? { number, path } : { number, rendition: rendition ?? "" },
      }));
      return c.json(
        {
          url: apiUrl(c, `/downloads/${id}?sig=${sig}`),
          method: "GET" as const,
          expiresAt: new Date(expiresAt).toISOString(),
        },
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/downloads/{id}",
      tags,
      security: [],
      summary: "File via a presigned download URL, without sign-in (range, ETag)",
      description: DOWNLOAD_DESCRIPTION,
      request: {
        params: z.object({
          id: z
            .string()
            .max(4096)
            .openapi({ param: { name: "id", in: "path" } }),
        }),
        query: z.object({ sig: Signature }),
        headers: z.object({ range: z.string().optional().openapi({ example: "bytes=0-1023" }) }),
      },
      responses: {
        200: { description: "Whole file", content: Binary },
        206: { description: "Partial content" },
        304: { description: "Not modified (ETag)" },
        416: { description: "Range not satisfiable" },
        ...errorResponses(404),
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      // Decoding first only parses; nothing in the grant counts before the signature (over the kind) is checked.
      const grant = decodeGrant(id);
      if (!grant || !presigner.verify("download", id, grant.k, c.req.valid("query").sig))
        throw invalidSignature();
      if (grant.e <= Date.now()) throw expired();
      // The server never issues a longer one: a grant that claims it was signed by someone else (a leaked key).
      if (grant.e > Date.now() + DOWNLOAD_URL_TTL_MS) throw invalidSignature();
      const version = getVersionById(db, grant.v);
      const issuer: Issuer = {
        kind: grant.k,
        userId: grant.u,
        tokenId: grant.t,
        sessionRef: grant.s ?? null,
      };
      authorizeIssuer(issuer, "read", owningProjectId(db, "asset", version.assetId));
      /** A fetch counts for the issuer (ADR 0009), even if someone else uses the URL. */
      const downloaded = (res: Response, details: { path: string } | { rendition: string }) => {
        if (deliversContent(c, res)) {
          access.record(issuerContext(issuer, c.get("requestId") ?? null), () => ({
            action: "file.downloaded",
            ...versionTarget(db, version.assetId, version.number),
            details: { number: version.number, ...details },
          }));
        }
        return res;
      };
      if (grant.p !== undefined) {
        const path = grant.p;
        const file = version.files.find((f) => f.path === path);
        if (!file) throw new DomainError("not_found", `File "${path}" not found`);
        return downloaded(await serveBlob(c, blobs, file, path.split("/").at(-1)), { path });
      }
      const rendition = listRenditions(db, version.id).find((r) => r.kind === grant.r);
      if (!rendition) throw new DomainError("not_found", `Rendition "${grant.r}" not found`);
      return downloaded(await serveBlob(c, blobs, rendition), { rendition: rendition.kind });
    },
  );

  return router;
}

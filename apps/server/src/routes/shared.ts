// Guest routes (F-76, ADR 0019): whoever has a guest link sees exactly the one frozen version, without an account.
// Three public routes under `/shared/{token}`: the whitelist DTO, the permitted files by path and the permitted
// renditions by kind. The guest is not an `Actor`: these routes never read `c.get("actor")`, the permission comes
// solely from the link row (`resolveShareLink`), asset and version likewise; the client only names token and path or
// kind. Files and renditions only come via `sharedFile`/`sharedRendition` from core, never via `/blobs/{sha256}`.
import { createRoute, z } from "@hono/zod-openapi";
import { ASSET_TYPES, DomainError } from "@kiste/core";
import {
  type Db,
  getSharedView,
  type ResolvedShareLink,
  resolveShareLink,
  SHARED_RENDITION_KINDS,
  type SharedView,
  sharedFile,
  sharedRendition,
  touchShareLink,
} from "@kiste/core/db";
import { MODEL_UNITS, MODEL_UP_AXES, type ModelUnit } from "@kiste/core/model-orientation";
import type { BlobStore } from "@kiste/core/storage";
import type { Context } from "hono";
import { apiMiddleware } from "../access.ts";
import { type ServeBlobOptions, serveBlob } from "../download.ts";
import { createRouter, type Env, errorResponse, json } from "../openapi.ts";
import { markSuspicious } from "../request-log.ts";

/** The one message for every invalid link (unknown, expired, revoked, binding violated), no oracle. */
export const SHARED_LINK_INVALID = "This link is not valid (anymore)";
/** The one message for a file or kind that does not exist or that guests do not get (only with a valid link). */
const SHARED_FILE_NOT_FOUND = "File not found";

/** Files and renditions: every fetch goes through the link check; ETag, range and 304 remain (ADR 0019). */
const GUEST_FILE: ServeBlobOptions = { cacheControl: "private, no-cache" };
/** JSON of the guest routes, their errors too. */
const GUEST_JSON_CACHE = "private, no-store";

const tags = ["Guest links"];

const SharedFileSchema = z
  .object({ path: z.string(), size: z.number().int(), mime: z.string() })
  .strict()
  .openapi("SharedFile", {
    description:
      "The main file of the version, available under `/shared/{token}/files/{path}` (without SHA-256)",
  });

const SharedRenditionSchema = z
  .object({ kind: z.string(), size: z.number().int(), mime: z.string() })
  .strict()
  .openapi("SharedRendition", {
    description: `A rendition, available under \`/shared/{token}/renditions/{kind}\`; only ${SHARED_RENDITION_KINDS.map((k) => `\`${k}\``).join(" and ")}`,
  });

/**
 * The guest view, a whitelist: built anew, never derived from `AssetSchema` or `VersionSchema`, `.strict()`. A new
 * internal field only appears for guests once someone writes it in here.
 */
export const SharedAssetSchema = z
  .object({
    name: z.string(),
    type: z.enum(ASSET_TYPES),
    expiresAt: z.string().openapi({ description: 'Expiry of the link ("valid until …")' }),
    version: z
      .object({
        number: z.number().int().openapi({ description: "Number of the frozen version" }),
        file: SharedFileSchema,
        renditions: z.array(SharedRenditionSchema).openapi({
          description:
            "Only what exists: shortly after uploading the thumbnail is still missing (the job is running), `[]` is valid",
        }),
        image: z
          .object({ width: z.number().positive(), height: z.number().positive() })
          .strict()
          .optional()
          .openapi({ description: "Only for images with a size read from the file" }),
        model: z
          .object({
            triangles: z.number().optional(),
            size: z.tuple([z.number(), z.number(), z.number()]).optional().openapi({
              description:
                "Edge lengths of the bounding box in meters (width, height, depth; converted with `unit` and `up` for OBJ/STL)",
            }),
            fromPreview: z.boolean().openapi({
              description:
                "The values come from the rendition `preview-glb` because the main file is not glTF, OBJ or STL",
            }),
            up: z.enum(MODEL_UP_AXES).optional().openapi({
              description:
                "OBJ/STL only: the axis that is up in the file (`metadata.model.up`, default `y`)",
            }),
            unit: z
              .enum(MODEL_UNITS as [ModelUnit, ...ModelUnit[]])
              .optional()
              .openapi({
                description:
                  "OBJ/STL only: the unit of the file (`metadata.model.unit`, default `m`)",
              }),
          })
          .strict()
          .optional()
          .openapi({
            description:
              "For models with figures read from the file (`triangles` or `size`) and for every OBJ/STL (because of `up` and `unit`)",
          }),
      })
      .strict(),
  })
  .strict()
  .openapi("SharedAsset");

/** Builds the DTO field by field from core's checked guest view. */
function toSharedAssetDto(view: SharedView): z.infer<typeof SharedAssetSchema> {
  const { version } = view;
  return {
    name: view.name,
    type: view.type,
    expiresAt: view.expiresAt.toISOString(),
    version: {
      number: version.number,
      file: { path: version.file.path, size: version.file.size, mime: version.file.mime },
      renditions: version.renditions.map((r) => ({ kind: r.kind, size: r.size, mime: r.mime })),
      ...(version.image
        ? { image: { width: version.image.width, height: version.image.height } }
        : {}),
      ...(version.model
        ? {
            model: {
              ...(version.model.triangles !== undefined
                ? { triangles: version.model.triangles }
                : {}),
              ...(version.model.size ? { size: version.model.size } : {}),
              fromPreview: version.model.fromPreview,
              ...(version.model.up ? { up: version.model.up } : {}),
              ...(version.model.unit ? { unit: version.model.unit } : {}),
            },
          }
        : {}),
    },
  };
}

const TOKEN_DESCRIPTION =
  "The token from the guest link (`/s/<token>`). It is the secret: whoever has it sees the version. No check of the form, a broken or too long token answers like an unknown one";

const TokenParam = z.object({
  token: z
    .string()
    .openapi({ param: { name: "token", in: "path" }, description: TOKEN_DESCRIPTION }),
});

const COMMON = `Without sign-in (\`security: []\`); not an agent API: an API token, a cookie or a role change nothing about the response. An invalid bearer token sent along yields 401 as everywhere. Every invalid link (unknown, expired, revoked, creator disabled or without a role from editor in the current project, asset or project archived) answers the same: 404 \`not_found\` "${SHARED_LINK_INVALID}", the same body, the same headers. No CORS: there are no \`Access-Control-*\` headers. Every response carries \`X-Robots-Tag: noindex, nofollow\`.`;

const FILES_RULE = `Permitted are the main file and, only if it is a \`.gltf\`, the extra files of the version (buffers and textures load relative to the address). Renditions only ${SHARED_RENDITION_KINDS.map((k) => `\`${k}\``).join(" and ")}. Everything else answers like an unknown file: 404 \`not_found\` "${SHARED_FILE_NOT_FOUND}". Guests get files only via these routes, never via \`/blobs/{sha256}\`.`;

const linkInvalid = (description = `Link invalid: 404 \`not_found\` "${SHARED_LINK_INVALID}"`) =>
  errorResponse(description);

const fileResponses = {
  200: {
    description: "Whole file",
    content: { "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) } },
  },
  206: { description: "Partial content (`Range`)" },
  304: { description: "Not modified (`If-None-Match`, ETag)" },
  401: errorResponse("Invalid bearer token sent along"),
  404: linkInvalid(
    `Link invalid (404 \`not_found\` "${SHARED_LINK_INVALID}") or file or kind missing or not permitted (404 \`not_found\` "${SHARED_FILE_NOT_FOUND}")`,
  ),
  416: { description: "Range not satisfiable" },
};

export function sharedRoutes(db: Db, blobs: BlobStore) {
  const router = createRouter();

  // Headers on every response of the guest routes, errors and those of `serveBlob` included. Marked so it does not
  // count as a route (otherwise it would need an entry in `ROUTE_ACCESS`, and `endpointKey` would find it first).
  router.use(
    "/shared/*",
    apiMiddleware(async (c, next) => {
      await next();
      c.res.headers.set("X-Robots-Tag", "noindex, nofollow");
      if (!c.res.headers.has("Cache-Control")) {
        c.res.headers.set("Cache-Control", GUEST_JSON_CACHE);
      }
    }),
  );

  /**
   * The link for the token or the one 404 for every invalid case, with a `warn` line in the log (without the token,
   * the request log redacts the path) and never a row in the database (ADR 0018).
   */
  const resolve = (c: Context<Env>, token: string, now: Date): ResolvedShareLink => {
    const link = resolveShareLink(db, token, now);
    if (!link) {
      markSuspicious(c, "share_link_invalid");
      throw new DomainError("not_found", SHARED_LINK_INVALID);
    }
    return link;
  };
  const fileNotFound = () => new DomainError("not_found", SHARED_FILE_NOT_FOUND);

  router.openapi(
    createRoute({
      method: "get",
      path: "/shared/{token}",
      tags,
      security: [],
      summary: "Guest view of a guest link: the frozen version, without sign-in",
      description: `The whitelist DTO \`SharedAsset\`: name and type of the asset, expiry of the link, number of the version, the main file (\`path\`, \`size\`, \`mime\`), the permitted renditions and, where read from the file, image size or figures of a model. Never: IDs, project, description, tags, status, note, creator, provenance, prompts, workflow, free metadata, SHA-256, comments, label, further files or versions. \`Cache-Control: private, no-store\`. A fetch records \`lastAccessedAt\` of the link (at most once a minute); files and renditions do not.\n\n${COMMON}\n\n${FILES_RULE}`,
      request: { params: TokenParam },
      responses: {
        200: json(SharedAssetSchema, "Guest view"),
        401: errorResponse("Invalid bearer token sent along"),
        404: linkInvalid(),
      },
    }),
    (c) => {
      const now = new Date();
      const link = resolve(c, c.req.valid("param").token, now);
      const view = getSharedView(db, link);
      if (!view) throw resolveFailed(c);
      touchShareLink(db, link.id, now);
      return c.json(toSharedAssetDto(view), 200);
    },
  );

  // Paths may contain `/` (`textures/hull.png`), hence a route of its own instead of createRoute (like the internal
  // file route). The token is in the path so a `.gltf` resolves its relative addresses under the same base.
  router.get("/shared/:token/files/:path{.+}", async (c) => {
    const link = resolve(c, c.req.param("token"), new Date());
    const path = c.req.param("path");
    const file = sharedFile(db, link, path);
    if (!file) throw fileNotFound();
    return serveBlob(c, blobs, file, path.split("/").at(-1), GUEST_FILE);
  });
  router.openAPIRegistry.registerPath({
    method: "get",
    path: "/shared/{token}/files/{path}",
    tags,
    security: [],
    summary: "Permitted file of a guest link by path (range, ETag); `path` may contain `/`",
    description: `Like the internal file route (range, ETag, 304, 416, CSP \`sandbox\`, \`nosniff\`, CORP \`same-origin\`, active types such as HTML and SVG as attachment), but \`Cache-Control: private, no-cache\`: every fetch goes through the link check, 304 and \`HEAD\` too.\n\n${COMMON}\n\n${FILES_RULE}`,
    request: {
      params: TokenParam.extend({
        path: z.string().openapi({ param: { name: "path", in: "path" } }),
      }),
    },
    responses: fileResponses,
  });

  router.openapi(
    createRoute({
      method: "get",
      path: "/shared/{token}/renditions/{kind}",
      tags,
      security: [],
      summary: "Permitted rendition of a guest link by kind (range, ETag), never by SHA-256",
      description: `Renditions by kind (${SHARED_RENDITION_KINDS.map((k) => `\`${k}\``).join(", ")}), headers as for the files (\`Cache-Control: private, no-cache\`).\n\n${COMMON}\n\n${FILES_RULE}`,
      request: {
        params: TokenParam.extend({
          kind: z.string().openapi({ param: { name: "kind", in: "path" } }),
        }),
      },
      responses: fileResponses,
    }),
    async (c) => {
      const { token, kind } = c.req.valid("param");
      const link = resolve(c, token, new Date());
      const rendition = sharedRendition(db, link, kind);
      if (!rendition) throw fileNotFound();
      return serveBlob(c, blobs, rendition, undefined, GUEST_FILE);
    },
  );

  /** Valid link, but asset, version or main file missing (broken data): answer like an invalid link. */
  function resolveFailed(c: Context<Env>) {
    markSuspicious(c, "share_link_invalid");
    return new DomainError("not_found", SHARED_LINK_INVALID);
  }

  return router;
}

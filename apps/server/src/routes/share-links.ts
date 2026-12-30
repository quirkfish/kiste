// Managing guest links (F-76, ADR 0019): create, list the links of an asset, revoke. Only a human with a session
// from editor: `noToken` in `scopes.ts` blocks tokens (403 `token_not_allowed`), the admin token has no user (403
// `forbidden`, `sessionOnly`). The list checks its project via the path (`authorize`); creating and revoking take it
// from the body or the link row and, after validation, check 404 first, then 403. No `Idempotency-Key`: ADR 0011
// stores the response, and it would contain the token. `shared.ts` serves guests.
import { createRoute, z } from "@hono/zod-openapi";
import {
  SHARE_LINK_DEFAULT_DAYS,
  SHARE_LINK_LABEL_MAX_LENGTH,
  SHARE_LINK_MAX_DAYS,
  SHARE_LINK_STATES,
} from "@kiste/core";
import {
  createShareLink,
  type Db,
  getShareLink,
  listShareLinks,
  owningProjectId,
  revokeShareLink,
  type ShareLink,
} from "@kiste/core/db";
import { createMiddleware } from "hono/factory";
import { assertProjectRole, assertRole } from "../access.ts";
import { auditContext } from "../audit.ts";
import type { Actor, AuthVariables } from "../auth.ts";
import { ApiError } from "../errors.ts";
import { createRouter, errorResponses, json, jsonBody } from "../openapi.ts";
import type { PublicUrl } from "../public-url.ts";
import { orNull, UserRef, webUrl } from "../schemas.ts";

/** Path of the guest page in the web UI; the token is in the path so relative addresses carry it (ADR 0019). */
export const SHARE_LINK_PAGE = "/s/";

const ASSET_NOT_FOUND = "Asset not found";
const LINK_NOT_FOUND = "Guest link not found";

export const ShareLinkSchema = z
  .object({
    id: z.string(),
    label: z.string().openapi({ description: "Private note of the creator; guests never see it" }),
    version: z.number().int().openapi({ description: "Number of the frozen version" }),
    createdBy: UserRef,
    createdAt: z.string(),
    expiresAt: z.string(),
    revokedAt: z.string().nullable(),
    revokedBy: orNull(
      UserRef,
      "Who revoked it; `null` without revocation and for revocation by the admin token (disabling the creator)",
    ),
    lastAccessedAt: z.string().nullable().openapi({
      description:
        "Last fetch by a guest with a valid link, accurate to the minute; `null` without",
    }),
    state: z.enum(SHARE_LINK_STATES).openapi({
      description:
        "Derived, in this order: `revoked`, `expired`, `suspended` (valid in time, but the guest would get 404: the creator no longer has a role from editor in the current project or is not active, or the asset or project is archived; the link applies again as soon as that is no longer the case), otherwise `active`",
    }),
  })
  .openapi("ShareLink");

const ShareLinkCreated = z
  .object({
    id: z.string(),
    url: z.string().openapi({
      description:
        "The link to pass on, `<address of this Kiste>/s/<token>`; the token appears only here",
    }),
    label: z.string(),
    version: z.number().int(),
    expiresAt: z.string(),
    createdAt: z.string(),
  })
  .openapi("ShareLinkCreated");

const ShareLinkCreate = z
  .object({
    assetId: z.string().max(200).openapi({ description: "ID of an asset (not a candidate set)" }),
    version: z.number().int().min(1).optional().openapi({
      description:
        "Number of the version the link shows (frozen); default the current one. Later versions and `make-current` do not change the link",
    }),
    expiresInDays: z
      .number()
      .int()
      .min(1)
      .max(SHARE_LINK_MAX_DAYS)
      .optional()
      .openapi({
        description: `Lifetime in whole days, 1 to ${SHARE_LINK_MAX_DAYS}, default ${SHARE_LINK_DEFAULT_DAYS}; never unlimited`,
      }),
    label: z
      .string()
      .trim()
      .max(SHARE_LINK_LABEL_MAX_LENGTH)
      .optional()
      .openapi({ description: "Private note, e.g. who the link is for; trimmed" }),
  })
  .strict()
  .openapi("ShareLinkCreate");

const AssetParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, description: "ID of the asset" }),
});
const LinkParam = z.object({
  id: z
    .string()
    .openapi({ param: { name: "id", in: "path" }, description: "ID of the guest link" }),
});

export const toShareLinkDto = (l: ShareLink): z.infer<typeof ShareLinkSchema> => ({
  id: l.id,
  label: l.label,
  version: l.version,
  createdBy: l.createdBy,
  createdAt: l.createdAt.toISOString(),
  expiresAt: l.expiresAt.toISOString(),
  revokedAt: l.revokedAt?.toISOString() ?? null,
  revokedBy: l.revokedBy,
  lastAccessedAt: l.lastAccessedAt?.toISOString() ?? null,
  state: l.state,
});

/**
 * Only a human with a session manages guest links (ADR 0019); `noToken` already keeps tokens out. The admin token has
 * no user (`created_by` would stay empty) and gets 403 `forbidden`, as with one's own tokens, before validation.
 */
const sessionOnly = createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
  if (c.get("actor").kind !== "session") {
    throw new ApiError(
      403,
      "forbidden",
      "Guest links only when signed in, never with a token, not even with the admin token",
    );
  }
  await next();
});

/** The signed-in human; `sessionOnly` has already rejected the admin token. */
const sessionUserId = (actor: Actor) => {
  if (actor.kind !== "session") throw new Error("sessionOnly is missing on the route");
  return actor.user.id;
};

const tags = ["Guest links"];
const WHO =
  "Only when signed in (session) with at least the role editor in the asset's project; any API token gets 403 `token_not_allowed`, the admin token 403 `forbidden`.";

export function shareLinkRoutes(db: Db, publicUrl: PublicUrl) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "post",
      path: "/share-links",
      tags,
      security: [{ cookieAuth: [] }],
      middleware: [sessionOnly] as const,
      summary: "Create a guest link; the link with the token appears only in this response",
      description: `${WHO} A guest link shows **one** frozen version of an asset without an account, view only, until expiry, until revocation, or as long as its creator is at least editor in the asset's project (otherwise it is suspended). Only the SHA-256 of the token is stored. Unknown or invisible asset 404; candidate set or asset without a version 422 \`invalid\`; archived asset or project 409 \`conflict\`; unknown version 404. No \`Idempotency-Key\`: if the response got lost, revoke the link in the list and create a new one.`,
      request: jsonBody(ShareLinkCreate),
      responses: {
        201: json(ShareLinkCreated, "Created"),
        ...errorResponses(403, 404, 409, 422),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const body = c.req.valid("json");
      assertProjectRole(
        actor,
        owningProjectId(db, "asset", body.assetId),
        "editor",
        ASSET_NOT_FOUND,
      );
      const { token, shareLink } = createShareLink(
        db,
        {
          assetId: body.assetId,
          version: body.version,
          createdBy: sessionUserId(actor),
          expiresInDays: body.expiresInDays,
          label: body.label,
        },
        undefined,
        auditContext(c),
      );
      return c.json(
        {
          id: shareLink.id,
          url: `${webUrl(publicUrl(c), SHARE_LINK_PAGE)}${token}`,
          label: shareLink.label,
          version: shareLink.version,
          expiresAt: shareLink.expiresAt.toISOString(),
          createdAt: shareLink.createdAt.toISOString(),
        },
        201,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/share-links",
      tags,
      security: [{ cookieAuth: [] }],
      middleware: [sessionOnly] as const,
      summary:
        "Guest links of an asset, newest first, including expired, revoked and suspended ones; never the token",
      description: `${WHO} Every editor sees all links of the asset, including other people's; they may only revoke their own.`,
      request: { params: AssetParam },
      responses: {
        200: json(
          z.object({ items: z.array(ShareLinkSchema) }).openapi("ShareLinkList"),
          "Guest links",
        ),
        ...errorResponses(403, 404),
      },
    }),
    (c) => {
      const { id } = c.req.valid("param");
      // `authorize` has already checked restricted actors; unrestricted ones (global admins) need the 404 here.
      assertProjectRole(
        c.get("actor"),
        owningProjectId(db, "asset", id),
        "editor",
        ASSET_NOT_FOUND,
      );
      return c.json({ items: listShareLinks(db, id).map(toShareLinkDto) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/share-links/{id}/revoke",
      tags,
      security: [{ cookieAuth: [] }],
      middleware: [sessionOnly] as const,
      summary:
        "Revoke a guest link; it stops working from the next fetch. Revoking again changes nothing",
      description: `${WHO} The creator (as long as they are editor), a project admin of the asset's current project and a global admin may revoke; another editor gets 403 \`insufficient_role\`. An unknown link or someone else's 404.`,
      request: { params: LinkParam },
      responses: { 200: json(ShareLinkSchema, "Revoked"), ...errorResponses(403, 404) },
    }),
    (c) => {
      const actor = c.get("actor");
      const userId = sessionUserId(actor);
      const link = getShareLink(db, c.req.valid("param").id);
      assertProjectRole(actor, link.projectId, "editor", LINK_NOT_FOUND);
      // Other people's links only from project admin; global admins have that role in every project.
      if (link.createdBy.id !== userId) assertRole(actor, link.projectId, "project_admin");
      const revoked = revokeShareLink(db, link.id, userId, undefined, auditContext(c));
      return c.json(toShareLinkDto(revoked), 200);
    },
  );

  return router;
}

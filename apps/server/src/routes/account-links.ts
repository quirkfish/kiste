// Public routes of the account links (F-71, ADR 0017): look up and accept, without sign-in. The token only comes in
// the body, never in the path or the query: the request logger and every proxy write the path. `authenticate` does
// the origin check against login CSRF before the test for public routes. No `Idempotency-Key`, no lock (256 bits;
// the expensive step only runs after a valid token and a free handle).
import { createRoute, z } from "@hono/zod-openapi";
import { ACCOUNT_LINK_TOKEN_MAX_LENGTH } from "@kiste/core";
import {
  createSession,
  type Db,
  deleteSession,
  lookupAccountLink,
  redeemAccountLink,
} from "@kiste/core/db";
import { getCookie } from "hono/cookie";
import { accountLinkContext } from "../audit.ts";
import { type PasswordGuard, SESSION_COOKIE, sessionCookie } from "../auth.ts";
import { createRouter, errorResponses, json, jsonBody, Name } from "../openapi.ts";
import type { PublicUrl } from "../public-url.ts";
import { Handle, NewPassword, UserSchema } from "./auth.ts";

/** Unchecked up to the maximum length: every value should lead to 404 `link_invalid`, not to another error. */
const Token = z.string().max(ACCOUNT_LINK_TOKEN_MAX_LENGTH).openapi({
  description: "The token from the fragment of the link (`#t=…`)",
});

const AccountLinkLookup = z
  .discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("invite").openapi({ description: "Invitation: create an account" }),
        expiresAt: z.string(),
        suggestedName: z
          .string()
          .optional()
          .openapi({ description: "The admin's name suggestion" }),
        invitedBy: z
          .object({ handle: z.string(), name: z.string() })
          .nullable()
          .optional()
          .openapi({ description: "Who invited; `null` with the admin token" }),
      })
      .openapi("InvitationLookup"),
    z
      .object({
        kind: z.literal("reset").openapi({ description: "Password reset: choose a new password" }),
        expiresAt: z.string(),
        account: z
          .object({ handle: z.string(), name: z.string() })
          .openapi({ description: "The account whose password the link resets" }),
      })
      .openapi("ResetLookup"),
  ])
  .openapi("AccountLinkLookup");

const tags = ["Sign-in"];
const INVALID =
  "Unknown, used, expired and revoked yield the same 404 `link_invalid` with the same body.";

export function accountLinkRoutes(db: Db, publicUrl: PublicUrl, guard: PasswordGuard) {
  const router = createRouter();
  const cookie = sessionCookie(publicUrl);

  router.openapi(
    createRoute({
      method: "post",
      path: "/account-links/lookup",
      tags,
      security: [],
      summary: "Look up a link without using it up",
      description: `Kind and expiry; for an invitation the name suggestion and issuer, for a reset the handle and name of the account. Never names note, projects or role. ${INVALID} A reset link is only valid as long as its account is active.`,
      request: jsonBody(z.object({ token: Token }).openapi("AccountLinkToken")),
      responses: { 200: json(AccountLinkLookup, "Valid"), ...errorResponses(403, 404) },
    }),
    (c) => {
      const link = lookupAccountLink(db, c.req.valid("json").token);
      if (link.kind === "reset") {
        return c.json(
          { kind: link.kind, expiresAt: link.expiresAt.toISOString(), account: link.account },
          200,
        );
      }
      return c.json(
        {
          kind: link.kind,
          expiresAt: link.expiresAt.toISOString(),
          ...(link.suggestedName === null ? {} : { suggestedName: link.suggestedName }),
          invitedBy: link.invitedBy,
        },
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/account-links/redeem",
      tags,
      security: [],
      summary: "Redeem a link: accept an invitation or set a new password, and sign in",
      description: `Ends an existing session of this browser and sets a new session cookie. ${INVALID} Invitation (201): creates a human without admin rights, including the memberships of the invitation; only after the token check: if \`handle\` or \`name\` is missing, 422 \`invalid\`; handle reserved 422 \`handle_reserved\`, taken 409 \`handle_taken\` (the link stays valid). Reset (200): sets the account's password, ends all its sessions and lifts a sign-in lock of the handle; \`handle\` or \`name\` in the body yield 422 \`invalid\`; if the account is disabled, 404 \`link_invalid\`.`,
      request: jsonBody(
        z
          .object({
            token: Token,
            password: NewPassword,
            handle: Handle.optional(),
            name: Name.optional(),
          })
          .openapi("AccountLinkRedeem"),
      ),
      responses: {
        200: json(UserSchema, "Password set anew (reset); session cookie set"),
        201: json(UserSchema, "Account created (invitation); session cookie set"),
        ...errorResponses(403, 404, 409, 422, 429),
      },
    }),
    async (c) => {
      const requestId = c.get("requestId") ?? null;
      const { kind, user } = await redeemAccountLink(db, c.req.valid("json"), undefined, (userId) =>
        accountLinkContext(userId, requestId),
      );
      // Whoever triggered someone else's failed attempts should not keep locking out the new password.
      if (kind === "reset") guard.reset(user.handle);
      const previous = getCookie(c, SESSION_COOKIE);
      if (previous) deleteSession(db, previous);
      cookie.set(c, createSession(db, user.id));
      return kind === "reset" ? c.json(user, 200) : c.json(user, 201);
    },
  );

  return router;
}

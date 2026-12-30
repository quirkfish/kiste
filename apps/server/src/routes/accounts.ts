// Human accounts (F-70, F-71, ADR 0017): list, change name and admin rights, disable and enable, issue password reset
// links, only with an admin session or the admin token, never with an API token (`no-token`). `/agents` manages
// agents; an agent as the target of an `/accounts` route is 404.
import { createRoute, z } from "@hono/zod-openapi";
import { RESET_DEFAULT_HOURS, RESET_HOURS_MAX, RESET_HOURS_MIN } from "@kiste/core";
import {
  type Account,
  createPasswordReset,
  type Db,
  getHuman,
  listAccounts,
  setUserDisabled,
  updateAccount,
} from "@kiste/core/db";
import { adminOnly } from "../access.ts";
import { auditContext } from "../audit.ts";
import { actingUser } from "../auth.ts";
import { createRouter, errorResponses, json, jsonBody, Name } from "../openapi.ts";
import type { PublicUrl } from "../public-url.ts";
import { webUrl } from "../schemas.ts";
import { INVITATION_PAGE } from "./invitations.ts";

const AccountSchema = z
  .object({
    id: z.string(),
    handle: z.string().openapi({ example: "anna" }),
    name: z.string(),
    isAdmin: z.boolean(),
    disabledAt: z
      .string()
      .nullable()
      .openapi({ description: "Set as long as the account is disabled" }),
    createdAt: z.string(),
    lastActiveAt: z.string().nullable().openapi({
      description:
        "Most recent use of a session or a personal token; `null` without either (also after signing out without a token)",
    }),
    resetLink: z.object({ expiresAt: z.string() }).nullable().openapi({
      description: "The open password reset link (at most one), never its token; `null` without",
    }),
  })
  .openapi("Account");

const toAccountDto = (a: Account): z.infer<typeof AccountSchema> => ({
  id: a.id,
  handle: a.handle,
  name: a.name,
  isAdmin: a.isAdmin,
  disabledAt: a.disabledAt?.toISOString() ?? null,
  createdAt: a.createdAt.toISOString(),
  lastActiveAt: a.lastActiveAt?.toISOString() ?? null,
  resetLink: a.resetLink && { expiresAt: a.resetLink.expiresAt.toISOString() },
});

const AccountParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, description: "ID of the account" }),
});

const AccountUpdate = z
  .object({ name: Name.optional(), isAdmin: z.boolean().optional() })
  .strict()
  .refine((body) => body.name !== undefined || body.isAdmin !== undefined, {
    message: "At least one of `name` and `isAdmin`",
  })
  .openapi("AccountUpdate");

const PasswordResetCreate = z
  .object({
    revokeTokens: z.boolean().optional().openapi({
      description:
        "Revoke all personal tokens of the account immediately (and with them their presigned URLs); default `false`",
    }),
    expiresInHours: z
      .number()
      .int()
      .min(RESET_HOURS_MIN)
      .max(RESET_HOURS_MAX)
      .optional()
      .openapi({
        description: `Lifetime in hours, ${RESET_HOURS_MIN} to ${RESET_HOURS_MAX}, default ${RESET_DEFAULT_HOURS}`,
      }),
  })
  .strict()
  .openapi("PasswordResetCreate");

const PasswordResetCreated = z
  .object({
    id: z.string(),
    url: z.string().openapi({
      description:
        "The link to pass on: `<address of this Kiste>/invitation#t=<token>`, only in this response",
    }),
    token: z
      .string()
      .openapi({ description: "The token in plain text (`rst_…`), only in this response" }),
    expiresAt: z.string(),
    revokedTokens: z.number().int().openapi({
      description: "How many tokens were revoked along with it; already revoked ones do not count",
    }),
  })
  .openapi("PasswordResetCreated");

const tags = ["Accounts"];
const ADMIN_ONLY = "Only with admin sign-in or admin token. An agent as the target is 404.";
const GUARDS =
  "Nobody disables or demotes themselves (409 `self_change`, even if there are other admins); if no active admin with a password would remain, 409 `last_admin`. The admin token is only subject to `last_admin`.";

export function accountRoutes(db: Db, publicUrl: PublicUrl) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/accounts",
      tags,
      middleware: [adminOnly] as const,
      summary: "All humans, including disabled ones, by handle",
      description: ADMIN_ONLY,
      responses: {
        200: json(z.object({ items: z.array(AccountSchema) }).openapi("AccountList"), "Accounts"),
        ...errorResponses(403),
      },
    }),
    (c) => c.json({ items: listAccounts(db).map(toAccountDto) }, 200),
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/accounts/{id}",
      tags,
      middleware: [adminOnly] as const,
      summary: "Change name and admin rights of a human, both in one transaction",
      description: `${ADMIN_ONLY} The handle stays fixed; a \`handle\` or \`email\` in the body and an empty body yield 400. ${GUARDS} If a check fails, the name stays unchanged too.`,
      request: { params: AccountParam, ...jsonBody(AccountUpdate) },
      responses: { 200: json(AccountSchema, "Changed"), ...errorResponses(403, 404, 409, 422) },
    }),
    (c) => {
      const account = updateAccount(
        db,
        c.req.valid("param").id,
        c.req.valid("json"),
        actingUser(c.get("actor")).userId,
        auditContext(c),
      );
      return c.json(toAccountDto(account), 200);
    },
  );

  for (const action of ["disable", "enable"] as const) {
    router.openapi(
      createRoute({
        method: "post",
        path: `/accounts/{id}/${action}`,
        tags,
        middleware: [adminOnly] as const,
        summary:
          action === "disable"
            ? "Disable a human: sessions end, their tokens are suspended, their guest links are revoked for good, they are missing from `GET /users`"
            : "Enable a human again: their tokens that are not revoked or expired apply again, sessions do not",
        description:
          action === "disable"
            ? `${ADMIN_ONLY} Idempotent. The handle stays taken. ${GUARDS}`
            : `${ADMIN_ONLY} Idempotent.`,
        request: { params: AccountParam },
        responses: {
          200: json(AccountSchema, action === "disable" ? "Disabled" : "Enabled"),
          ...(action === "disable" ? errorResponses(403, 404, 409) : errorResponses(403, 404)),
        },
      }),
      (c) => {
        const { id } = c.req.valid("param");
        setUserDisabled(
          db,
          id,
          "human",
          action === "disable",
          actingUser(c.get("actor")).userId,
          auditContext(c),
        );
        return c.json(toAccountDto(getHuman(db, id)), 200);
      },
    );
  }

  router.openapi(
    createRoute({
      method: "post",
      path: "/accounts/{id}/password-reset",
      tags,
      middleware: [adminOnly] as const,
      summary: "Issue a password reset link; token and link appear only in this response",
      description: `${ADMIN_ONLY} Single use; with it the human chooses their new password, there is no interim password. An open reset link of the account is revoked, so at most one is open. Sessions only end on redemption. Disabled account 409 \`account_disabled\`; disabling revokes an open link. No \`Idempotency-Key\`: if the response got lost, just issue a new one.`,
      request: { params: AccountParam, ...jsonBody(PasswordResetCreate) },
      responses: {
        201: json(PasswordResetCreated, "Issued"),
        ...errorResponses(403, 404, 409),
      },
    }),
    (c) => {
      const body = c.req.valid("json");
      const created = createPasswordReset(
        db,
        {
          userId: c.req.valid("param").id,
          createdBy: actingUser(c.get("actor")).userId,
          revokeTokens: body.revokeTokens,
          expiresInHours: body.expiresInHours,
        },
        undefined,
        auditContext(c),
      );
      return c.json(
        {
          id: created.id,
          url: `${webUrl(publicUrl(c), INVITATION_PAGE)}#t=${created.token}`,
          token: created.token,
          expiresAt: created.expiresAt.toISOString(),
          revokedTokens: created.revokedTokens,
        },
        201,
      );
    },
  );

  return router;
}

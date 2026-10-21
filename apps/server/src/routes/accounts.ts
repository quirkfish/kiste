// Konten der Menschen (F-70, F-71, ADR 0017): auflisten, Name und Admin-Recht ändern, deaktivieren und aktivieren, nur
// mit Admin-Session oder Admin-Token, nie mit einem API-Token (`no-token`). Agenten verwaltet `/agents`; ein Agent als
// Ziel einer `/accounts`-Route ist 404.
import { createRoute, z } from "@hono/zod-openapi";
import {
  type Account,
  type Db,
  getHuman,
  listAccounts,
  setUserDisabled,
  updateAccount,
} from "@kiste/core/db";
import { adminOnly } from "../access.ts";
import { actingUser } from "../auth.ts";
import { createRouter, errorResponses, json, jsonBody, Name } from "../openapi.ts";

const AccountSchema = z
  .object({
    id: z.string(),
    handle: z.string().openapi({ example: "anna" }),
    name: z.string(),
    isAdmin: z.boolean(),
    disabledAt: z
      .string()
      .nullable()
      .openapi({ description: "Gesetzt, solange das Konto deaktiviert ist" }),
    createdAt: z.string(),
    lastActiveAt: z.string().nullable().openapi({
      description:
        "Jüngste Nutzung einer Session oder eines persönlichen Tokens; `null` ohne beides (auch nach dem Abmelden ohne Token)",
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
});

const AccountParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, description: "ID des Kontos" }),
});

const AccountUpdate = z
  .object({ name: Name.optional(), isAdmin: z.boolean().optional() })
  .strict()
  .refine((body) => body.name !== undefined || body.isAdmin !== undefined, {
    message: "Mindestens eins von `name` und `isAdmin`",
  })
  .openapi("AccountUpdate");

const tags = ["Konten"];
const ADMIN_ONLY = "Nur mit Admin-Anmeldung oder Admin-Token. Ein Agent als Ziel ist 404.";
const GUARDS =
  "Niemand deaktiviert oder stuft sich selbst herab (409 `self_change`, auch wenn es weitere Admins gibt); bliebe danach kein aktiver Admin mit Passwort, 409 `last_admin`. Das Admin-Token unterliegt nur `last_admin`.";

export function accountRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/accounts",
      tags,
      middleware: [adminOnly] as const,
      summary: "Alle Menschen, auch deaktivierte, nach Handle",
      description: ADMIN_ONLY,
      responses: {
        200: json(z.object({ items: z.array(AccountSchema) }).openapi("AccountList"), "Konten"),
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
      summary: "Name und Admin-Recht eines Menschen ändern, beides in einer Transaktion",
      description: `${ADMIN_ONLY} Der Handle bleibt fest; ein \`handle\` oder \`email\` im Body und ein leerer Body ergeben 400. ${GUARDS} Scheitert eine Prüfung, bleibt auch der Name unverändert.`,
      request: { params: AccountParam, ...jsonBody(AccountUpdate) },
      responses: { 200: json(AccountSchema, "Geändert"), ...errorResponses(403, 404, 409, 422) },
    }),
    (c) => {
      const account = updateAccount(
        db,
        c.req.valid("param").id,
        c.req.valid("json"),
        actingUser(c.get("actor")).userId,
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
            ? "Menschen deaktivieren: Sessions enden, seine Tokens ruhen, er fehlt in `GET /users`"
            : "Menschen wieder aktivieren: seine nicht widerrufenen, nicht abgelaufenen Tokens gelten wieder, Sessions nicht",
        description:
          action === "disable"
            ? `${ADMIN_ONLY} Idempotent. Der Handle bleibt vergeben. ${GUARDS}`
            : `${ADMIN_ONLY} Idempotent.`,
        request: { params: AccountParam },
        responses: {
          200: json(AccountSchema, action === "disable" ? "Deaktiviert" : "Aktiviert"),
          ...(action === "disable" ? errorResponses(403, 404, 409) : errorResponses(403, 404)),
        },
      }),
      (c) => {
        const { id } = c.req.valid("param");
        setUserDisabled(db, id, "human", action === "disable", actingUser(c.get("actor")).userId);
        return c.json(toAccountDto(getHuman(db, id)), 200);
      },
    );
  }

  return router;
}

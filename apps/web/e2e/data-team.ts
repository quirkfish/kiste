// Menschen mit Rollen auf dem echten Weg: über die Einladung (F-71, F-72, ADR 0016, ADR 0017, #196). Die einzige Stelle
// der E2E-Tests, die Einladungen anlegt (`POST /invitations`) und einlöst (`POST /account-links/redeem`); Nutzer sind die
// Annahme-Seite (#202), die Verwaltung (#203, #204), der anonyme Besucher (#215), die Rollenmatrix (`roles.spec.ts`, #198)
// und jede andere Spec, die einen Menschen ohne Admin-Rechte braucht. Kein zweiter Helfer mit denselben Aufrufen.
//
// Kosten: Jede Annahme rechnet einen Argon2-Hash, jede Anmeldung (`openAs`) einen weiteren. Je Test höchstens ein Mensch
// mit Rolle und zwei Kontexte.
import { createKisteClient, unwrap } from "@kiste/api";
import type { ProjectRole } from "@kiste/core";
import type { APIResponse, BrowserContext } from "@playwright/test";
import { ADMIN_TOKEN, originOf } from "./fixtures.ts";

/** Zugangsdaten eines eingeladenen Menschen. */
export type Person = { handle: string; name: string; password: string };

/** Eine Mitgliedschaft der Einladung: Projekt per ID oder Slug, Rolle darin. */
export type Membership = { project: string; role: ProjectRole };

/**
 * Feste Zugangsdaten je Projektrolle, nur für den Wegwerf-Server eines Tests (wie `ADMIN` in `data.ts`). Passwörter mit
 * mindestens 12 Zeichen (F-71).
 */
export const ROLE_USERS: Record<ProjectRole, Person> = {
  viewer: { handle: "e2e-viewer", name: "E2E Viewer", password: "e2e-viewer-pass-1234" },
  commenter: {
    handle: "e2e-commenter",
    name: "E2E Commenter",
    password: "e2e-commenter-pass-1234",
  },
  editor: { handle: "e2e-editor", name: "E2E Editor", password: "e2e-editor-pass-1234" },
  project_admin: {
    handle: "e2e-project-admin",
    name: "E2E Project Admin",
    password: "e2e-project-admin-pass-1234",
  },
};

/** Ein Mensch, der (zunächst) in keinem Projekt Mitglied ist; Zugangsdaten wie bei `ROLE_USERS`. */
export const OUTSIDER: Person = {
  handle: "e2e-outsider",
  name: "E2E Outsider",
  password: "e2e-outsider-pass-1234",
};

/**
 * Stellt eine Einladung mit dem Admin-Token aus, optional mit Mitgliedschaften (Projekt per ID oder Slug), und liefert
 * ihr Token (`inv_…`) und den Link. Erst nach `setupAdmin`: Solange die Einrichtung offen ist, antwortet der Server 409
 * `setup_required`.
 */
export async function createInvitation(
  baseURL: string,
  options: { memberships?: Membership[]; suggestedName?: string; note?: string } = {},
) {
  const client = createKisteClient({ baseUrl: baseURL, token: ADMIN_TOKEN });
  const { token, url, id } = unwrap(await client.api.POST("/invitations", { body: options }));
  return { id, token, url };
}

/**
 * Löst die Einladung `token` ein, wie die Annahme-Seite es täte: öffentlich, ohne Cookie und ohne `Origin`. Das neue
 * Konto bekommt die Mitgliedschaften der Einladung; das Session-Cookie der Antwort wird verworfen (angemeldet wird mit
 * `openAs`).
 */
export async function acceptInvitation(baseURL: string, token: string, person: Person) {
  const client = createKisteClient({ baseUrl: baseURL });
  return unwrap(await client.api.POST("/account-links/redeem", { body: { token, ...person } }));
}

/** Legt einen Menschen mit Mitgliedschaften über die Einladung an, wie ein Admin es täte; liefert den `User`. */
export async function inviteMember(
  baseURL: string,
  { memberships = [], ...person }: Person & { memberships?: Membership[] },
) {
  const { token } = await createInvitation(baseURL, { memberships });
  return acceptInvitation(baseURL, token, person);
}

/**
 * Stellt mit dem Admin-Token einen Reset-Link für das Konto `accountId` aus (`POST /accounts/{id}/password-reset`, #201)
 * und liefert sein Token und den Link (`<KISTE_PUBLIC_URL>/einladung#t=…`).
 */
export async function createPasswordReset(
  baseURL: string,
  accountId: string,
  options: { expiresInHours?: number; revokeTokens?: boolean } = {},
) {
  const client = createKisteClient({ baseUrl: baseURL, token: ADMIN_TOKEN });
  const { token, url, id } = unwrap(
    await client.api.POST("/accounts/{id}/password-reset", {
      params: { path: { id: accountId } },
      body: options,
    }),
  );
  return { id, token, url };
}

/**
 * Ein Request mit der Session von `context` und dem Header `Origin` des Test-Servers. Ohne ihn lehnt der Server jeden
 * ändernden Request mit Cookie als 403 `forbidden` ab (CSRF-Schutz, `authenticate` im Server); lesende Requests
 * brauchen ihn nicht, schaden aber nicht. `context` stammt aus `context`, `openAs` oder `visitor` (siehe `originOf`).
 */
export async function apiAs(
  context: BrowserContext,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<APIResponse> {
  return context.request.fetch(path, {
    method,
    headers: { Origin: originOf(context) },
    ...(body === undefined ? {} : { data: body }),
  });
}

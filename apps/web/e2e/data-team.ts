// Humans with roles the real way: through an invitation (F-71, F-72, ADR 0016, ADR 0017). The only place in the E2E
// tests that creates invitations (`POST /invitations`) and redeems them (`POST /account-links/redeem`); used by the
// accept page, the admin area, the anonymous visitor, the role matrix (`roles.spec.ts`) and every other spec that needs
// a human without admin rights. No second helper with the same calls.
//
// Cost: every acceptance computes an Argon2 hash, every sign-in (`openAs`) another one. At most one human with a role
// and two contexts per test.

import type { ProjectRole } from "@kiste/core";
import type { APIResponse, BrowserContext } from "@playwright/test";
import { createKisteClient, unwrap } from "@quirkfish/kiste-api";
import { ADMIN_TOKEN, originOf } from "./fixtures.ts";

/** Credentials of an invited human. */
export type Person = { handle: string; name: string; password: string };

/** A membership of the invitation: project by ID or slug, role in it. */
export type Membership = { project: string; role: ProjectRole };

/**
 * Fixed credentials per project role, only for a test's throwaway server (like `ADMIN` in `data.ts`). Passwords with
 * at least 12 characters (F-71).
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

/** A human who is (at first) a member of no project; credentials as with `ROLE_USERS`. */
export const OUTSIDER: Person = {
  handle: "e2e-outsider",
  name: "E2E Outsider",
  password: "e2e-outsider-pass-1234",
};

/**
 * Issues an invitation with the admin token, optionally with memberships (project by ID or slug), and returns its
 * token (`inv_…`) and the link. Only after `setupAdmin`: while setup is open, the server answers 409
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
 * Redeems the invitation `token` the way the accept page would: publicly, without a cookie and without `Origin`. The
 * new account gets the invitation's memberships; the session cookie of the response is discarded (sign in with
 * `openAs`).
 */
export async function acceptInvitation(baseURL: string, token: string, person: Person) {
  const client = createKisteClient({ baseUrl: baseURL });
  return unwrap(await client.api.POST("/account-links/redeem", { body: { token, ...person } }));
}

/** Creates a human with memberships through an invitation, as an admin would; returns the `User`. */
export async function inviteMember(
  baseURL: string,
  { memberships = [], ...person }: Person & { memberships?: Membership[] },
) {
  const { token } = await createInvitation(baseURL, { memberships });
  return acceptInvitation(baseURL, token, person);
}

/**
 * Issues a reset link for the account `accountId` with the admin token (`POST /accounts/{id}/password-reset`) and
 * returns its token and the link (`<KISTE_PUBLIC_URL>/invitation#t=…`).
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
 * A request with the session of `context` and the test server's `Origin` header. Without it the server rejects every
 * mutating request with a cookie as 403 `forbidden` (CSRF protection, `authenticate` in the server); reading requests
 * do not need it, but it does no harm. `context` comes from `context`, `openAs` or `visitor` (see `originOf`).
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

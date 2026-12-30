# ADR 0004: Sessions for the web UI, tokens for scripts and agents

- Status: accepted
- Date: 2026-10-18
- Amended by: [ADR 0008](0008-api-tokens-scopes-and-project-restriction.md) (API tokens, scopes, project restriction, actor kinds), [ADR 0016](0016-project-roles-and-membership.md) (project role of the actor), [ADR 0017](0017-accounts-invitation-and-reset.md) (more accounts, password reset, checks during first setup, resettable lockout), [ADR 0018](0018-audit-log.md) (audit log), [ADR 0038](0038-setup-and-connecting-an-agent.md) (Kiste works without `KISTE_PUBLIC_URL`; setup code instead of a generated admin token)

## Context

The web UI, comment authors and agent tokens all need identities, so Kiste has local accounts (F-70). N-4 requires Argon2id for passwords, tokens stored only as hashes, and CSRF protection.

People work in the browser; scripts and agents use REST, CLI and MCP. A token in the browser's `localStorage` can be read through XSS. A cookie can be hidden from scripts with `HttpOnly`, but then needs CSRF protection.

## Decision

- **Web UI: session cookie.** `POST /api/v1/auth/login` sets `kiste_session` (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` when `KISTE_PUBLIC_URL` uses `https`). The token is 32 random bytes; the `sessions` table stores only its SHA-256. Lifetime 30 days, extended on use; the extension is written at most once per hour (N-2).
- **Scripts and agents: `Authorization: Bearer`** with the admin token or an API token. Only the hash of a token is stored ([ADR 0008](0008-api-tokens-scopes-and-project-restriction.md)).
- **One actor per request.** Middleware turns the bearer token or the cookie into an `actor` (kinds `admin`, `session`, `token`, see ADR 0008). If a request carries both, the bearer token wins.
- **CSRF:** Mutating requests (everything except GET/HEAD/OPTIONS) that carry a cookie or an `Origin` header must have exactly the origin of `KISTE_PUBLIC_URL`, otherwise 403. Browsers always send `Origin` on such requests. Hono's `csrf()` only checks form content types; Kiste's own check also covers JSON and uploads. Because `POST /auth/login` is checked too, login CSRF is covered. Bearer requests are exempt: browsers never send the token on their own.
- **Passwords:** Argon2id via `@node-rs/argon2` (MIT, prebuilt binaries for glibc and musl, no build step) with its defaults (19 MiB, 2 iterations, the OWASP recommendation).
- **Brute force:** After 10 failed attempts per handle within 15 minutes, the handle is locked for 15 minutes (429). The counter lives in process memory and is shared by login and password change. Unknown handles get the same answer as wrong passwords and are checked against a dummy hash.
- **First setup:** `POST /api/v1/setup` creates the first person as admin and requires the admin token; otherwise whoever reaches the server first would become admin. After that it returns 409.

## Rejected

- **Token in `localStorage` for the web UI:** readable by any injected script.
- **Hono `csrf()` alone:** does not cover JSON bodies and uploads.

## Consequences

- `KISTE_PUBLIC_URL` must be the address browsers use to open Kiste, or mutating requests from the web UI fail with 403. In development with Vite: `KISTE_PUBLIC_URL=http://localhost:5173`.
- The lockout is per process and empty after a restart. With several instances it would have to move into the database.
- An attacker can lock a known handle for 15 minutes with failed attempts. That is the usual price of such a lockout.
- Expired sessions are removed by the next login; there is no separate cleanup job.
- OIDC (later) would set the same session after a successful sign-in; cookie and middleware stay.

// The context of a row in the audit log (F-75, ADR 0018): who acts, how authenticated, by which way, with which
// request ID. Never a token, hash or handle in it: `recordAudit` reads handle and token prefix itself when writing.
import type { AuditAccessAction, AuditAuth, AuditContext, AuditEvent, AuditVia } from "@kiste/core";
import {
  AUDIT_LOCK_WINDOW_MS,
  type Db,
  recordAccess,
  userIdByHandle,
  userTarget,
} from "@kiste/core/db";
import type { Context } from "hono";
import type { Logger } from "pino";
import type { Issuer, PasswordLock } from "./auth.ts";
import type { Env } from "./openapi.ts";

/**
 * The context from the request's actor (`authenticate`) and its request ID (`requestId()` in `app.ts`). The ID comes
 * from `X-Request-Id` if the client sends a valid header, otherwise it is a UUID: it links to the request log but
 * proves nothing. Without an actor (public route) this is a programming error; there the issuer acts
 * (`issuerContext`), the account of a link (`accountLinkContext`) or Kiste itself (`systemContext`).
 */
export function auditContext(c: Context<Env>, via: AuditVia = "direct"): AuditContext {
  const actor = c.get("actor");
  if (!actor) throw new Error("auditContext: the request has no actor");
  const requestId = c.get("requestId") ?? null;
  switch (actor.kind) {
    case "admin":
      return { auth: "admin", actorId: null, tokenId: null, via, requestId };
    case "session":
      return { auth: "session", actorId: actor.user.id, tokenId: null, via, requestId };
    case "token":
      return { auth: "token", actorId: actor.user.id, tokenId: actor.tokenId, via, requestId };
  }
}

const ISSUER_AUTH: Record<string, Exclude<AuditAuth, "system">> = {
  admin: "admin",
  session: "session",
  token: "token",
};

/**
 * When a presigned URL is redeemed, the issuer acts (ADR 0009), not the HTTP client: kind, user and token come from
 * the signature or the intent. An unknown kind is an error, never the admin token.
 */
export function issuerContext(issuer: Issuer, requestId: string | null): AuditContext {
  const auth = Object.hasOwn(ISSUER_AUTH, issuer.kind) ? ISSUER_AUTH[issuer.kind] : undefined;
  if (!auth) throw new Error(`issuerContext: unknown kind of issuer: ${issuer.kind}`);
  return {
    auth,
    actorId: auth === "admin" ? null : issuer.userId,
    tokenId: auth === "token" ? issuer.tokenId : null,
    via: "presigned",
    requestId,
  };
}

/**
 * When an invitation or reset link is accepted, the new or reset account acts; it gets a session with the acceptance
 * (ADR 0017), hence `auth = session`.
 */
export function accountLinkContext(userId: string, requestId: string | null): AuditContext {
  return { auth: "session", actorId: userId, tokenId: null, via: "account_link", requestId };
}

/** Kiste itself acts: lock after failed attempts (`login.locked`) and cleanup (`audit.pruned`). */
export function systemContext(requestId?: string | null): AuditContext {
  return {
    auth: "system",
    actorId: null,
    tokenId: null,
    via: "direct",
    requestId: requestId ?? null,
  };
}

/**
 * Writes accesses (class access) to the audit log without ever preventing a response. `windowMs`: window of the
 * condensation (default `AUDIT_ACCESS_WINDOW_MS`; `login.locked` uses `AUDIT_LOCK_WINDOW_MS`).
 */
export type AccessRecorder = {
  record(audit: AuditContext, event: () => AuditEvent<AuditAccessAction>, windowMs?: number): void;
};

/**
 * Accesses fail-open (ADR 0018): a download or download URL must never fail because the audit log does not write. Any
 * error, also while building the event (looking up the target), is logged with `warn` and swallowed. `createApp`
 * builds the recorder once and passes it to the routes that serve files or issue URLs.
 */
export function createAccessRecorder({ db, logger }: { db: Db; logger: Logger }): AccessRecorder {
  return {
    record(audit, event, windowMs) {
      let action: string | undefined;
      try {
        const built = event();
        action = built.action;
        recordAccess(db, audit, built, windowMs);
      } catch (err) {
        logger.warn({ err, reqId: audit.requestId, action }, "access not written to the audit log");
      }
    },
  };
}

/**
 * The lock of a handle after failed attempts as `login.locked` (ADR 0018): Kiste acts (`systemContext` with the
 * request ID of the triggering attempt), target is the user, condensed per user and day (`AUDIT_LOCK_WINDOW_MS`).
 * Only for a handle that exists (disabled ones too): nobody writes a row for unknown handles, otherwise signed-out
 * users would fill the table. An observation, not a change: errors are logged with `warn` and swallowed.
 */
export function createLockRecorder({ db, logger }: { db: Db; logger: Logger }) {
  const access = createAccessRecorder({ db, logger });
  return (lock: PasswordLock) => {
    try {
      const userId = userIdByHandle(db, lock.handle);
      if (!userId) return;
      access.record(
        systemContext(lock.requestId),
        () => ({
          action: "login.locked",
          projectId: null,
          target: userTarget(db, userId),
          details: { lockedUntil: lock.lockedUntil.toISOString() },
        }),
        AUDIT_LOCK_WINDOW_MS,
      );
    } catch (err) {
      logger.warn(
        { err, reqId: lock.requestId, action: "login.locked" },
        "access not written to the audit log",
      );
    }
  };
}

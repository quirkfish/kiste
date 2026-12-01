// Idempotency of creating requests (ADR 0011): if a client repeats a request with the same `Idempotency-Key`, say
// because the response got lost, it gets the stored response instead of a second asset being created. The HTTP side
// (header, fingerprint, response) lives in the server.
import { and, eq, isNull, lte } from "drizzle-orm";
import { newId } from "../index.ts";
import type { Conn } from "./index.ts";
import { idempotencyKeys } from "./schema.ts";

/** How long the stored response for a key is valid. */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * How long a running request holds its key in case it never finishes (crash). None runs longer: Node aborts a request
 * whose body is not there after 5 minutes (`requestTimeout`), and the routes then work synchronously in one transaction.
 */
export const IDEMPOTENCY_PENDING_MS = 10 * 60 * 1000;

/** What a key applies to: a namespace of its own per actor and route. */
export type IdempotencyScope = { actor: string; route: string; key: string };

export type IdempotencyClaim =
  /** The key is now taken for this request; pass `claim` to `complete…` or `release…`. */
  | { state: "claimed"; claim: string }
  /** A request with the same key is still running. */
  | { state: "in_progress" }
  /** The response of the first request. */
  | { state: "done"; fingerprint: string; status: number; body: unknown };

const sameScope = (scope: IdempotencyScope) =>
  and(
    eq(idempotencyKeys.actor, scope.actor),
    eq(idempotencyKeys.route, scope.route),
    eq(idempotencyKeys.key, scope.key),
  );

/**
 * Takes the key or reports what already exists for it, in one transaction: of two simultaneous requests exactly one
 * takes it. Clears expired entries along the way (responses after 24 hours, abandoned claims).
 */
export function claimIdempotencyKey(
  db: Conn,
  scope: IdempotencyScope,
  now = new Date(),
): IdempotencyClaim {
  return db.transaction((tx) => {
    tx.delete(idempotencyKeys).where(lte(idempotencyKeys.expiresAt, now)).run();
    const row = tx.select().from(idempotencyKeys).where(sameScope(scope)).get();
    if (row) {
      return row.responseStatus === null || row.fingerprint === null
        ? { state: "in_progress" }
        : {
            state: "done",
            fingerprint: row.fingerprint,
            status: row.responseStatus,
            body: row.responseBody,
          };
    }
    const claim = newId();
    tx.insert(idempotencyKeys)
      .values({
        ...scope,
        claim,
        expiresAt: new Date(now.getTime() + IDEMPOTENCY_PENDING_MS),
        createdAt: now,
      })
      .run();
    return { state: "claimed", claim };
  });
}

/** Stores the response of a successful request for its claim, valid for `IDEMPOTENCY_TTL_MS`. */
export function completeIdempotencyKey(
  db: Conn,
  scope: IdempotencyScope,
  claim: string,
  response: { fingerprint: string; status: number; body: unknown },
  now = new Date(),
) {
  db.update(idempotencyKeys)
    .set({
      fingerprint: response.fingerprint,
      responseStatus: response.status,
      responseBody: response.body,
      expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
    })
    .where(
      and(
        sameScope(scope),
        eq(idempotencyKeys.claim, claim),
        isNull(idempotencyKeys.responseStatus),
      ),
    )
    .run();
}

/** Releases the key if the request failed: errors are not stored. */
export function releaseIdempotencyKey(db: Conn, scope: IdempotencyScope, claim: string) {
  db.delete(idempotencyKeys)
    .where(
      and(
        sameScope(scope),
        eq(idempotencyKeys.claim, claim),
        isNull(idempotencyKeys.responseStatus),
      ),
    )
    .run();
}

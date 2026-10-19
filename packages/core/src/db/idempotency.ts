// Idempotenz anlegender Anfragen (ADR 0011): Wiederholt ein Client eine Anfrage mit demselben `Idempotency-Key`, etwa
// weil die Antwort verloren ging, bekommt er die gespeicherte Antwort, statt dass ein zweites Asset entsteht. Die
// HTTP-Seite (Header, Fingerabdruck, Antwort) liegt im Server.
import { and, eq, isNull, lte } from "drizzle-orm";
import { newId } from "../index.ts";
import type { Conn } from "./index.ts";
import { idempotencyKeys } from "./schema.ts";

/** So lange gilt die gespeicherte Antwort zu einem Schlüssel. */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * So lange hält eine laufende Anfrage ihren Schlüssel, falls sie nie fertig wird (Absturz). Länger läuft keine: Node
 * bricht eine Anfrage ab, deren Body nach 5 Minuten (`requestTimeout`) nicht da ist, und die Routen arbeiten danach
 * synchron in einer Transaktion.
 */
export const IDEMPOTENCY_PENDING_MS = 10 * 60 * 1000;

/** Wofür ein Schlüssel gilt: je Akteur und Route ein eigener Namensraum. */
export type IdempotencyScope = { actor: string; route: string; key: string };

export type IdempotencyClaim =
  /** Der Schlüssel ist jetzt für diese Anfrage belegt; `claim` übergeben an `complete…` bzw. `release…`. */
  | { state: "claimed"; claim: string }
  /** Eine Anfrage mit demselben Schlüssel läuft noch. */
  | { state: "in_progress" }
  /** Die Antwort der ersten Anfrage. */
  | { state: "done"; fingerprint: string; status: number; body: unknown };

const sameScope = (scope: IdempotencyScope) =>
  and(
    eq(idempotencyKeys.actor, scope.actor),
    eq(idempotencyKeys.route, scope.route),
    eq(idempotencyKeys.key, scope.key),
  );

/**
 * Belegt den Schlüssel oder meldet, was es zu ihm schon gibt, in einer Transaktion: Von zwei gleichzeitigen Anfragen
 * belegt genau eine. Räumt dabei abgelaufene Einträge auf (Antworten nach 24 Stunden, liegen gebliebene Belegungen).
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

/** Speichert die Antwort einer erfolgreichen Anfrage zu ihrer Belegung, gültig `IDEMPOTENCY_TTL_MS`. */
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

/** Gibt den Schlüssel wieder frei, wenn die Anfrage scheiterte: Fehler werden nicht gespeichert. */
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

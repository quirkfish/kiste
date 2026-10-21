// `Idempotency-Key` für anlegende Routen (ADR 0011): Wiederholt ein Client eine Anfrage mit demselben Schlüssel, weil
// die Antwort verloren ging, bekommt er die Antwort der ersten, statt dass ein zweites Asset entsteht.
import { createHash } from "node:crypto";
import { z } from "@hono/zod-openapi";
import {
  claimIdempotencyKey,
  completeIdempotencyKey,
  type Db,
  type IdempotencyScope,
  releaseIdempotencyKey,
} from "@kiste/core/db";
import { createMiddleware } from "hono/factory";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { endpointKey } from "./access.ts";
import type { Actor, AuthVariables } from "./auth.ts";
import { errorBody } from "./errors.ts";
import { errorResponse } from "./openapi.ts";

/** Sichtbare ASCII-Zeichen ohne Leerzeichen, höchstens 255: eine UUID, ein Hash oder eine eigene Kennung. */
const KEY_PATTERN = /^[\x21-\x7e]{1,255}$/;

/** Ein gültiger `Idempotency-Key`, etwa als Eingabe der MCP-Werkzeuge, die ihn an die Route weiterreichen. */
export const IdempotencyKey = z.string().regex(KEY_PATTERN);

/** Der Header für die OpenAPI-Beschreibung (`request.headers`); geprüft wird er in `idempotent`. */
export const IdempotencyHeaders = z.object({
  "idempotency-key": IdempotencyKey.optional().openapi({
    description:
      "Eigener, zufälliger Schlüssel je Vorgang (z. B. eine UUID), bei Wiederholungen derselbe. Dann legt die Route nichts noch einmal an, sondern antwortet wie beim ersten Mal (24 Stunden lang, Header `Idempotent-Replayed: true`). Derselbe Schlüssel mit anderem Body: 422 `idempotency_key_reused`; läuft die erste Anfrage noch: 409 `idempotency_in_progress`. Fehlerantworten werden nicht gespeichert.",
    example: "0f8c4c4e-2f0b-4b52-9a59-5f6d2d1b7e10",
  }),
});

/** Die erfolgreiche Antwort einer Route mit `Idempotency-Key` (wie `json(…)`), dazu der Header einer Wiederholung. */
export const replayable = <T extends { description: string }>(response: T) => ({
  ...response,
  headers: {
    "Idempotent-Replayed": {
      description:
        "`true`, wenn die Antwort die gespeicherte einer früheren Anfrage mit demselben `Idempotency-Key` ist; sonst fehlt er",
      schema: { type: "string" as const, enum: ["true"] },
    },
  },
});

/**
 * Fehlerantworten zum `Idempotency-Key`; sie ersetzen 400, 409 und 422 aus `errorResponses`. `conflict` und `invalid`:
 * was die Route sonst als 409 bzw. 422 meldet (ohne `conflict` gibt es 409 nur für eine laufende Anfrage).
 */
export function idempotencyErrors(conflict?: string, invalid = "Fachlich ungültig") {
  const inProgress =
    "eine Anfrage mit demselben `Idempotency-Key` läuft noch (`idempotency_in_progress`)";
  return {
    400: errorResponse(
      "Ungültige Anfrage, auch ein ungültiger `Idempotency-Key` (`invalid_idempotency_key`)",
    ),
    409: errorResponse(conflict ? `${conflict}, oder ${inProgress}` : `Konflikt: ${inProgress}`),
    422: errorResponse(
      `${invalid}, oder derselbe \`Idempotency-Key\` gehört zu einer anderen Anfrage (\`idempotency_key_reused\`)`,
    ),
  };
}

/**
 * Wem gespeicherte Antworten gehören: dem Admin-Token, dem Benutzer einer Session oder einem API-Token (Benutzer und
 * Token). Ein anderes Token desselben Agenten ist ein anderer Akteur und sieht die Antworten des ersten nie.
 */
export function idempotencyActor(actor: Actor): string {
  switch (actor.kind) {
    case "admin":
      return "admin";
    case "session":
      return `user:${actor.user.id}`;
    case "token":
      return `token:${actor.user.id}:${actor.tokenId}`;
  }
}

export type IdempotentOptions = {
  /**
   * Was von einer erfolgreichen Antwort gespeichert wird (Standard: der ganze Body). Ohne Geheimnisse: Eine vorsignierte
   * URL etwa leitet `replayed` neu ab.
   */
  stored?: (body: unknown) => unknown;
  /**
   * Der Body einer Wiederholung aus dem Gespeicherten (Standard: unverändert). Bekommt den Akteur, damit Routen mit
   * Projekt im Body die Rolle erneut prüfen (ADR 0016): Ein Fehler, den sie werfen, ist die Antwort der Wiederholung.
   */
  replayed?: (stored: unknown, actor: Actor) => unknown;
};

/**
 * Middleware einer anlegenden Route (`createRoute({ middleware })`), läuft nach Anmeldung und Scope-Prüfung, vor der
 * Validierung. Ohne Header ändert sie nichts. Mit Header belegt sie den Schlüssel, bevor sie den Body liest: Eine
 * gleichzeitige zweite Anfrage bekommt 409, solange die erste läuft, auch während deren Body noch unterwegs ist (mit
 * `Content-Length`; ohne liest das JSON-Limit ihn schon vorher). Nur eine erfolgreiche Antwort (2xx) wird gespeichert;
 * nach einem Fehler ist der Schlüssel wieder frei.
 */
export function idempotent(db: Db, options: IdempotentOptions = {}) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const key = c.req.header("idempotency-key");
    const actor = c.get("actor");
    if (key === undefined || !actor) return next();
    if (!KEY_PATTERN.test(key)) {
      return c.json(
        errorBody(
          "invalid_idempotency_key",
          "Idempotency-Key: 1 bis 255 sichtbare ASCII-Zeichen ohne Leerzeichen",
        ),
        400,
      );
    }
    const scope: IdempotencyScope = {
      actor: idempotencyActor(actor),
      route: endpointKey(c) ?? `${c.req.method} ${c.req.routePath}`,
      key,
    };

    const claim = claimIdempotencyKey(db, scope);
    if (claim.state === "in_progress") {
      return c.json(
        errorBody(
          "idempotency_in_progress",
          "Eine Anfrage mit diesem Idempotency-Key läuft noch; später wiederholen",
        ),
        409,
      );
    }

    let fingerprint: string;
    try {
      // Methode, Pfad samt Query und Body, so wie sie kamen: Eine Wiederholung schickt dieselben Bytes.
      const { pathname, search } = new URL(c.req.url);
      fingerprint = createHash("sha256")
        .update(`${c.req.method} ${pathname}${search}\n`)
        .update(new Uint8Array(await c.req.arrayBuffer()))
        .digest("hex");
    } catch (err) {
      if (claim.state === "claimed") releaseIdempotencyKey(db, scope, claim.claim);
      throw err;
    }

    if (claim.state === "done") {
      if (claim.fingerprint !== fingerprint) {
        return c.json(
          errorBody(
            "idempotency_key_reused",
            "Dieser Idempotency-Key gehört zu einer anderen Anfrage (anderer Pfad oder Body)",
          ),
          422,
        );
      }
      const body = options.replayed ? options.replayed(claim.body, actor) : claim.body;
      c.header("Idempotent-Replayed", "true");
      return c.json(body, claim.status as ContentfulStatusCode);
    }

    let created = false;
    try {
      await next();
      // Ab einer erfolgreichen Antwort gibt es, was die Route anlegte. Scheitert danach das Speichern der Antwort, bleibt
      // der Schlüssel belegt (Antwort 500): Eine Wiederholung bekommt 409, bis die Belegung verfällt, statt noch
      // einmal anzulegen.
      created = c.res.status >= 200 && c.res.status < 300;
      if (created) {
        const body: unknown = await c.res.clone().json();
        completeIdempotencyKey(db, scope, claim.claim, {
          fingerprint,
          status: c.res.status,
          body: options.stored ? options.stored(body) : body,
        });
      }
    } finally {
      if (!created) releaseIdempotencyKey(db, scope, claim.claim);
    }
  });
}

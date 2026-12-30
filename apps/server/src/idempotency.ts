// `Idempotency-Key` for creating routes (ADR 0011): if a client repeats a request with the same key because the
// response was lost, it gets the response of the first one instead of a second asset being created.
import { createHash } from "node:crypto";
import { z } from "@hono/zod-openapi";
import {
  claimIdempotencyKey,
  completeIdempotencyKey,
  type Db,
  type IdempotencyScope,
  releaseIdempotencyKey,
} from "@kiste/core/db";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { routePath } from "hono/route";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { endpointKey } from "./access.ts";
import type { Actor, AuthVariables } from "./auth.ts";
import { errorBody } from "./errors.ts";
import { errorResponse } from "./openapi.ts";

/** Visible ASCII characters without spaces, at most 255: a UUID, a hash or an identifier of your own. */
const KEY_PATTERN = /^[\x21-\x7e]{1,255}$/;

/** A valid `Idempotency-Key`, e.g. as input of the MCP tools, which pass it on to the route. */
export const IdempotencyKey = z.string().regex(KEY_PATTERN);

/** The header for the OpenAPI description (`request.headers`); it is checked in `idempotent`. */
export const IdempotencyHeaders = z.object({
  "idempotency-key": IdempotencyKey.optional().openapi({
    description:
      "Your own random key per operation (e.g. a UUID), the same on repetitions. Then the route creates nothing again but answers as the first time (for 24 hours, header `Idempotent-Replayed: true`). The same key with a different body: 422 `idempotency_key_reused`; if the first request is still running: 409 `idempotency_in_progress`. Error responses are not stored.",
    example: "0f8c4c4e-2f0b-4b52-9a59-5f6d2d1b7e10",
  }),
});

/** The successful response of a route with `Idempotency-Key` (like `json(…)`), plus the header of a repetition. */
export const replayable = <T extends { description: string }>(response: T) => ({
  ...response,
  headers: {
    "Idempotent-Replayed": {
      description:
        "`true` if the response is the stored one of an earlier request with the same `Idempotency-Key`; otherwise missing",
      schema: { type: "string" as const, enum: ["true"] },
    },
  },
});

/**
 * Error responses for the `Idempotency-Key`; they replace 400, 409 and 422 from `errorResponses`. `conflict` and
 * `invalid`: what the route otherwise reports as 409 or 422 (without `conflict`, 409 only exists for a running request).
 */
export function idempotencyErrors(conflict?: string, invalid = "Semantically invalid") {
  const inProgress =
    "a request with the same `Idempotency-Key` is still running (`idempotency_in_progress`)";
  return {
    400: errorResponse(
      "Invalid request, including an invalid `Idempotency-Key` (`invalid_idempotency_key`)",
    ),
    409: errorResponse(conflict ? `${conflict}, or ${inProgress}` : `Conflict: ${inProgress}`),
    422: errorResponse(
      `${invalid}, or the same \`Idempotency-Key\` belongs to another request (\`idempotency_key_reused\`)`,
    ),
  };
}

/**
 * Who stored responses belong to: the admin token, the user of a session or an API token (user and token). Another
 * token of the same agent is a different actor and never sees the first one's responses.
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
   * What is stored of a successful response (default: the whole body). Without secrets: a presigned URL, for
   * example, is derived anew by `replayed`.
   */
  stored?: (body: unknown) => unknown;
  /**
   * The body of a repetition from what was stored (default: unchanged). Gets the actor so routes with the project in
   * the body check the role again (ADR 0016): an error they throw is the response of the repetition. `c` is the
   * repetition's context, for absolute URLs.
   */
  replayed?: (stored: unknown, actor: Actor, c: Context) => unknown;
};

/**
 * Middleware of a creating route (`createRoute({ middleware })`), runs after authentication and the scope check,
 * before validation. Without the header it changes nothing. With the header it reserves the key: a concurrent second
 * request gets 409 while the first is running. The body it hashes is the copy the JSON limit in `app.ts` has already
 * read (at most 2 MB), never the raw stream. Only a successful response (2xx) is stored; after an error the key is
 * free again.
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
          "Idempotency-Key: 1 to 255 visible ASCII characters without spaces",
        ),
        400,
      );
    }
    const scope: IdempotencyScope = {
      actor: idempotencyActor(actor),
      route: endpointKey(c) ?? `${c.req.method} ${routePath(c)}`,
      key,
    };

    const claim = claimIdempotencyKey(db, scope);
    if (claim.state === "in_progress") {
      return c.json(
        errorBody(
          "idempotency_in_progress",
          "A request with this Idempotency-Key is still running; retry later",
        ),
        409,
      );
    }

    let fingerprint: string;
    try {
      // Method, path including query, and body as they came: a repetition sends the same bytes.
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
            "This Idempotency-Key belongs to another request (different path or body)",
          ),
          422,
        );
      }
      const body = options.replayed ? options.replayed(claim.body, actor, c) : claim.body;
      c.header("Idempotent-Replayed", "true");
      return c.json(body, claim.status as ContentfulStatusCode);
    }

    let created = false;
    try {
      await next();
      // From a successful response on, what the route created exists. If storing the response fails afterwards, the
      // key stays reserved (response 500): a repetition gets 409 until the reservation expires, instead of creating
      // again.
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

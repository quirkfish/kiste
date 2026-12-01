import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import {
  claimIdempotencyKey,
  completeIdempotencyKey,
  type Db,
  IDEMPOTENCY_PENDING_MS,
  IDEMPOTENCY_TTL_MS,
  openDb,
  releaseIdempotencyKey,
  schema,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(mkdtempSync(join(tmpdir(), "kiste-idem-")));
});

const scope = { actor: "token:u1:t1", route: "POST /api/v1/assets", key: "k1" };
const response = { fingerprint: "f1", status: 201, body: { id: "a1" } };
const t0 = new Date("2026-10-19T12:00:00Z");
const at = (ms: number) => new Date(t0.getTime() + ms);

const claimed = (result: ReturnType<typeof claimIdempotencyKey>) => {
  if (result.state !== "claimed") throw new Error(`not claimed: ${result.state}`);
  return result.claim;
};

test("claim, claimed while it runs, afterwards the stored response", () => {
  const claim = claimed(claimIdempotencyKey(db, scope, t0));
  expect(claimIdempotencyKey(db, scope, at(1))).toEqual({ state: "in_progress" });
  completeIdempotencyKey(db, scope, claim, response, at(2));
  expect(claimIdempotencyKey(db, scope, at(3))).toEqual({ state: "done", ...response });
});

test("a separate entry per actor, route and key", () => {
  claimed(claimIdempotencyKey(db, scope, t0));
  for (const other of [
    { ...scope, actor: "token:u1:t2" },
    { ...scope, route: "POST /api/v1/upload-intents" },
    { ...scope, key: "k2" },
  ]) {
    expect(claimIdempotencyKey(db, other, t0).state).toBe("claimed");
  }
});

test("release after an error: nothing stored, the next attempt claims anew", () => {
  const claim = claimed(claimIdempotencyKey(db, scope, t0));
  releaseIdempotencyKey(db, scope, claim);
  expect(db.select().from(schema.idempotencyKeys).all()).toEqual([]);
  expect(claimIdempotencyKey(db, scope, at(1)).state).toBe("claimed");
});

test("a finished response cannot be released or overwritten", () => {
  const claim = claimed(claimIdempotencyKey(db, scope, t0));
  completeIdempotencyKey(db, scope, claim, response, at(1));
  releaseIdempotencyKey(db, scope, claim);
  completeIdempotencyKey(db, scope, claim, { ...response, body: { id: "a2" } }, at(2));
  expect(claimIdempotencyKey(db, scope, at(3))).toEqual({ state: "done", ...response });
});

test("responses are valid for 24 hours from the response; expired ones are cleared when claiming", () => {
  const claim = claimed(claimIdempotencyKey(db, scope, t0));
  completeIdempotencyKey(db, scope, claim, response, at(1000));
  const other = { ...scope, key: "other" };
  expect(claimIdempotencyKey(db, scope, at(1000 + IDEMPOTENCY_TTL_MS - 1)).state).toBe("done");
  expect(claimIdempotencyKey(db, other, at(1000 + IDEMPOTENCY_TTL_MS)).state).toBe("claimed");
  // The expired entry disappeared when the other key was claimed.
  expect(
    db
      .select()
      .from(schema.idempotencyKeys)
      .all()
      .map((r) => r.key),
  ).toEqual(["other"]);
});

test("an abandoned claim (crash) expires; its late completion overwrites nothing", () => {
  const stale = claimed(claimIdempotencyKey(db, scope, t0));
  expect(claimIdempotencyKey(db, scope, at(IDEMPOTENCY_PENDING_MS - 1)).state).toBe("in_progress");
  const fresh = claimed(claimIdempotencyKey(db, scope, at(IDEMPOTENCY_PENDING_MS)));
  completeIdempotencyKey(db, scope, stale, { ...response, body: { id: "alt" } }, at(1));
  releaseIdempotencyKey(db, scope, stale);
  completeIdempotencyKey(db, scope, fresh, response, at(IDEMPOTENCY_PENDING_MS + 1));
  expect(claimIdempotencyKey(db, scope, at(IDEMPOTENCY_PENDING_MS + 2))).toEqual({
    state: "done",
    ...response,
  });
});

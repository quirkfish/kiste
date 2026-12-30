// Getting started (ADR 0038): the code of the initial setup, and connecting an agent in one step.
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { AGENT_TOKEN_SCOPES, type AuditContext, DomainError, suggestHandle } from "../index.ts";
import type { Conn } from "./index.ts";
import { settings, users } from "./schema.ts";
import { createApiToken, listApiTokens, revokeApiToken } from "./tokens.ts";
import { assertHandleFree, createAgent, setupRequired } from "./users.ts";

const SETUP_CODE = "setup_code";
/** Crockford's base32: no I, L, O and U, so nobody has to tell 0 from O or 1 from I. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const GROUPS = 3;
const GROUP_LENGTH = 4;

/**
 * The code that allows the initial setup, created on the first call; `undefined` once there is a human. It stays the
 * same until then, so a restart does not invalidate what someone was already given. Stored in plain text for that
 * reason: whoever can read the database of a Kiste without accounts already owns it. 60 random bits, so guessing it over
 * the network is hopeless without a lock.
 */
export function setupCode(db: Conn): string | undefined {
  return db.transaction((tx) => {
    if (!setupRequired(tx)) {
      tx.delete(settings).where(eq(settings.key, SETUP_CODE)).run();
      return undefined;
    }
    const stored = tx.select().from(settings).where(eq(settings.key, SETUP_CODE)).get();
    if (stored) return stored.value;
    const group = () =>
      Array.from({ length: GROUP_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    const value = Array.from({ length: GROUPS }, group).join("-");
    tx.insert(settings).values({ key: SETUP_CODE, value }).run();
    return value;
  });
}

/** Lenient towards how people type a code: case, spaces and dashes do not count, O is 0, I and L are 1. */
const normalizeCode = (code: string) =>
  code.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");

/** Whether `code` allows the initial setup now; never after it. */
export function isSetupCode(db: Conn, code: string): boolean {
  if (!setupRequired(db)) return false;
  const stored = db.select().from(settings).where(eq(settings.key, SETUP_CODE)).get();
  if (!stored) return false;
  const hash = (value: string) => createHash("sha256").update(normalizeCode(value)).digest();
  return timingSafeEqual(hash(code), hash(stored.value));
}

/** Name of the token `connectAgent` creates; it also recognizes its own earlier ones by it. */
const CONNECT_TOKEN_NAME = "Setup";
/** A year: an agent someone connected once should not stop working after a few weeks. */
const CONNECT_TOKEN_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * An agent named `name` with a new token for all projects, in one step. An existing agent with the username of that name
 * gets a further token. A token from an earlier call that was never used is revoked: it got lost on the way, for example
 * because the command it was meant for failed.
 */
export function connectAgent(
  db: Conn,
  name: string,
  audit?: AuditContext,
  now = new Date(),
): string {
  const handle = suggestHandle(name);
  if (!handle) {
    throw new DomainError("invalid", `No username can be made from the name "${name}"`);
  }
  // Immediate: this runs in a second process next to the server (`apps/server/src/setup.ts`). Taking the write lock
  // first means waiting for the server's transaction instead of failing in the middle of the own one.
  return db.transaction(
    (tx) => {
      const existing = tx.select().from(users).where(eq(users.handle, handle)).get();
      if (existing && existing.kind !== "agent") assertHandleFree(tx, handle);
      const { id } = existing ?? createAgent(tx, { handle, name }, audit);
      for (const token of listApiTokens(tx, id)) {
        if (token.name === CONNECT_TOKEN_NAME && !token.lastUsedAt && !token.revokedAt) {
          revokeApiToken(tx, id, token.id, now, audit);
        }
      }
      return createApiToken(
        tx,
        {
          userId: id,
          name: CONNECT_TOKEN_NAME,
          scopes: [...AGENT_TOKEN_SCOPES],
          expiresAt: new Date(now.getTime() + CONNECT_TOKEN_MS),
        },
        now,
        audit,
      ).token;
    },
    { behavior: "immediate" },
  );
}

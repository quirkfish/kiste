// Random secrets for links (ADR 0017 invitation and reset, ADR 0019 guest links): 256 bits; only the SHA-256 is
// stored. No Argon2: with 256 random bits a slow hash gains nothing. Sessions and API tokens have their own code and
// are not affected.
import { createHash, randomBytes } from "node:crypto";

/** `prefix` plus 32 random bytes as base64url (43 characters); the prefix may be empty (guest links). */
export const newSecret = (prefix: string) => `${prefix}${randomBytes(32).toString("base64url")}`;

/** SHA-256 of the secret as hex, as stored in the database. */
export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");

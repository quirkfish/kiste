// Signatures of presigned URLs (F-61, ADR 0009): HMAC-SHA256 over purpose and ID with a key from the data directory.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "@kiste/core/db";

/** The key file in the data directory, readable only by the server's user. */
export const PRESIGN_KEY_FILE = "presign.key";

/** Where older versions kept the key: in the database, so every copy of `kiste.db` could forge URLs. */
const LEGACY_SETTING = "presign_hmac_secret";

/**
 * The signing key, from `<dataDir>/presign.key` (0600), generated on first start. It is deliberately not in the
 * database: a database copy (a backup without the key file, a `kiste.db` attached to a bug report) must not be enough
 * to sign a URL. A key still in `settings` from an older version is deleted, not moved: it is in every backup made so
 * far, so a new key is generated instead. Outstanding URLs (at most one hour) become invalid once.
 *
 * `replacedLegacy` says whether that happened on this start, for a log line.
 */
export function presignSecret(
  dataDir: string,
  db: Db,
): { secret: Buffer; replacedLegacy: boolean } {
  const replacedLegacy =
    db.$client.prepare("DELETE FROM settings WHERE key = ?").run(LEGACY_SETTING).changes > 0;
  const file = join(dataDir, PRESIGN_KEY_FILE);
  if (existsSync(file)) {
    const secret = Buffer.from(readFileSync(file, "utf8").trim(), "base64url");
    if (secret.length < 32) throw new Error(`${file} does not hold a key of 32 bytes (base64url)`);
    return { secret, replacedLegacy };
  }
  const secret = randomBytes(32);
  // `wx`: never overwrite a key another process wrote in the meantime.
  writeFileSync(file, `${secret.toString("base64url")}\n`, { mode: 0o600, flag: "wx" });
  return { secret, replacedLegacy };
}

/** What a signature is for; this way the signature of an upload URL never matches a download URL with the same ID. */
export type PresignPurpose = "upload" | "download";

export type Presigner = ReturnType<typeof createPresigner>;

/**
 * `adminTokenHash`: SHA-256 of the current admin token. A URL issued with the admin token (`issuerKind` `admin`) is
 * signed over it as well, so changing `KISTE_ADMIN_TOKEN` revokes it: unlike a user or API token, the admin token has
 * no row that could be disabled.
 */
export function createPresigner(secret: Buffer, adminTokenHash: Buffer) {
  const sign = (purpose: PresignPurpose, id: string, issuerKind: string) => {
    const hmac = createHmac("sha256", secret).update(`${purpose}\n${id}`);
    if (issuerKind === "admin") hmac.update(`\nadmin\n${adminTokenHash.toString("hex")}`);
    return hmac.digest("base64url");
  };
  return {
    sign,
    /**
     * Checks the signature in constant time. The string is compared, not the decoded bytes: base64url decodes
     * leniently, so a slightly altered signature would pass otherwise.
     */
    verify(purpose: PresignPurpose, id: string, issuerKind: string, sig: string): boolean {
      const expected = Buffer.from(sign(purpose, id, issuerKind));
      const given = Buffer.from(sig);
      return given.length === expected.length && timingSafeEqual(given, expected);
    },
  };
}

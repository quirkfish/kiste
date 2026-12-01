// Signatures of presigned URLs (F-61, ADR 0009): HMAC-SHA256 over purpose and ID with a secret from `settings`.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { type Db, getSetting, setSetting } from "@kiste/core/db";

const SECRET_SETTING = "presign_hmac_secret";

/**
 * The signing secret. Unlike the admin token (hash only), the server must be able to read it; it is therefore stored
 * in plain text in `settings` and generated on first start.
 */
export function presignSecret(db: Db): Buffer {
  const stored = getSetting(db, SECRET_SETTING);
  if (stored) return Buffer.from(stored, "base64url");
  const secret = randomBytes(32);
  setSetting(db, SECRET_SETTING, secret.toString("base64url"));
  return secret;
}

/** What a signature is for; this way the signature of an upload URL never matches a download URL with the same ID. */
export type PresignPurpose = "upload" | "download";

export type Presigner = ReturnType<typeof createPresigner>;

export function createPresigner(secret: Buffer) {
  const sign = (purpose: PresignPurpose, id: string) =>
    createHmac("sha256", secret).update(`${purpose}\n${id}`).digest("base64url");
  return {
    sign,
    /**
     * Checks the signature in constant time. The string is compared, not the decoded bytes: base64url decodes
     * leniently, so a slightly altered signature would pass otherwise.
     */
    verify(purpose: PresignPurpose, id: string, sig: string): boolean {
      const expected = Buffer.from(sign(purpose, id));
      const given = Buffer.from(sig);
      return given.length === expected.length && timingSafeEqual(given, expected);
    },
  };
}

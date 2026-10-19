// Signaturen vorsignierter URLs (F-61, ADR 0009): HMAC-SHA256 über Zweck und ID mit einem Geheimnis aus `settings`.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { type Db, getSetting, setSetting } from "@kiste/core/db";

const SECRET_SETTING = "presign_hmac_secret";

/**
 * Das Geheimnis der Signaturen. Anders als beim Admin-Token (nur der Hash) muss der Server es lesen können; es liegt
 * deshalb im Klartext in `settings` und wird beim ersten Start erzeugt.
 */
export function presignSecret(db: Db): Buffer {
  const stored = getSetting(db, SECRET_SETTING);
  if (stored) return Buffer.from(stored, "base64url");
  const secret = randomBytes(32);
  setSetting(db, SECRET_SETTING, secret.toString("base64url"));
  return secret;
}

/** Wofür eine Signatur gilt; so passt die Signatur einer Upload-URL nie zu einer Download-URL mit derselben ID. */
export type PresignPurpose = "upload" | "download";

export type Presigner = ReturnType<typeof createPresigner>;

export function createPresigner(secret: Buffer) {
  const sign = (purpose: PresignPurpose, id: string) =>
    createHmac("sha256", secret).update(`${purpose}\n${id}`).digest("base64url");
  return {
    sign,
    /**
     * Prüft die Signatur in konstanter Zeit. Verglichen wird die Zeichenkette, nicht die dekodierten Bytes: base64url
     * dekodiert nachsichtig, sonst gälte auch eine leicht veränderte Signatur.
     */
    verify(purpose: PresignPurpose, id: string, sig: string): boolean {
      const expected = Buffer.from(sign(purpose, id));
      const given = Buffer.from(sig);
      return given.length === expected.length && timingSafeEqual(given, expected);
    },
  };
}

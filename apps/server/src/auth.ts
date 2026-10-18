// Vorläufige Authentifizierung: ein Admin-Token. Benutzer, Agenten und Rollen folgen in M4/M5.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { type Db, getSetting, setSetting } from "@kiste/core/db";
import { createMiddleware } from "hono/factory";
import { errorBody } from "./errors.ts";

/** Wer einen Request stellt; später auch Benutzer und Service-Accounts. */
export type Actor = { kind: "admin"; id: "admin" };
export type AuthVariables = { actor: Actor };

const sha256 = (value: string) => createHash("sha256").update(value).digest();

/**
 * Hash des gültigen Admin-Tokens. Ist `configured` (KISTE_ADMIN_TOKEN) leer, wird beim ersten Start
 * ein Token erzeugt und nur sein Hash gespeichert; `generated` enthält es dann dieses eine Mal.
 */
export function adminTokenHash(db: Db, configured?: string): { hash: Buffer; generated?: string } {
  if (configured) return { hash: sha256(configured) };
  const stored = getSetting(db, "admin_token_sha256");
  if (stored) return { hash: Buffer.from(stored, "hex") };
  const token = randomBytes(32).toString("base64url");
  const hash = sha256(token);
  setSetting(db, "admin_token_sha256", hash.toString("hex"));
  return { hash, generated: token };
}

/** Prüft `Authorization: Bearer <token>`; Vergleich der Hashes in konstanter Zeit. */
export function bearerAuth(expectedHash: Buffer) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    if (!token || !timingSafeEqual(sha256(token), expectedHash)) {
      c.header("WWW-Authenticate", 'Bearer realm="kiste"');
      return c.json(errorBody("unauthorized", "Token fehlt oder ist ungültig"), 401);
    }
    c.set("actor", { kind: "admin", id: "admin" });
    await next();
  });
}

// Der Kontext einer Zeile im Audit-Log (F-75, ADR 0018): wer handelt, wie angemeldet, auf welchem Weg, mit welcher
// Request-ID. Nie Token, Hash oder Handle darin: Handle und Token-Präfix liest `recordAudit` beim Schreiben selbst.
import type { AuditAuth, AuditContext, AuditVia } from "@kiste/core";
import type { Context } from "hono";
import type { Issuer } from "./auth.ts";
import type { Env } from "./openapi.ts";

/**
 * Der Kontext aus dem Akteur des Requests (`authenticate`) und seiner Request-ID (`requestId()` in `app.ts`). Die ID
 * stammt aus `X-Request-Id`, wenn der Client einen gültigen Header schickt, sonst ist sie eine UUID: Sie verknüpft mit
 * dem Request-Log, beweist aber nichts. Ohne Akteur (öffentliche Route) ist das ein Programmierfehler; dort handelt der
 * Aussteller (`issuerContext`), das Konto eines Links (`accountLinkContext`) oder Kiste selbst (`systemContext`).
 */
export function auditContext(c: Context<Env>, via: AuditVia = "direct"): AuditContext {
  const actor = c.get("actor");
  if (!actor) throw new Error("auditContext: Der Request hat keinen Akteur");
  const requestId = c.get("requestId") ?? null;
  switch (actor.kind) {
    case "admin":
      return { auth: "admin", actorId: null, tokenId: null, via, requestId };
    case "session":
      return { auth: "session", actorId: actor.user.id, tokenId: null, via, requestId };
    case "token":
      return { auth: "token", actorId: actor.user.id, tokenId: actor.tokenId, via, requestId };
  }
}

const ISSUER_AUTH: Record<string, Exclude<AuditAuth, "system">> = {
  admin: "admin",
  session: "session",
  token: "token",
};

/**
 * Beim Einlösen einer vorsignierten URL handelt der Aussteller (ADR 0009), nicht der HTTP-Client: Art, Benutzer und
 * Token kommen aus der Signatur bzw. der Absicht. Eine unbekannte Art ist ein Fehler, nie das Admin-Token.
 */
export function issuerContext(issuer: Issuer, requestId: string | null): AuditContext {
  const auth = Object.hasOwn(ISSUER_AUTH, issuer.kind) ? ISSUER_AUTH[issuer.kind] : undefined;
  if (!auth) throw new Error(`issuerContext: unbekannte Art des Ausstellers: ${issuer.kind}`);
  return {
    auth,
    actorId: auth === "admin" ? null : issuer.userId,
    tokenId: auth === "token" ? issuer.tokenId : null,
    via: "presigned",
    requestId,
  };
}

/**
 * Bei der Annahme eines Einladungs- oder Reset-Links handelt das neue bzw. zurückgesetzte Konto; es erhält mit der
 * Annahme eine Session (ADR 0017), daher `auth = session`.
 */
export function accountLinkContext(userId: string, requestId: string | null): AuditContext {
  return { auth: "session", actorId: userId, tokenId: null, via: "account_link", requestId };
}

/** Kiste selbst handelt: Sperre nach Fehlversuchen (`login.locked`) und Aufräumen (`audit.pruned`). */
export function systemContext(requestId?: string | null): AuditContext {
  return {
    auth: "system",
    actorId: null,
    tokenId: null,
    via: "direct",
    requestId: requestId ?? null,
  };
}

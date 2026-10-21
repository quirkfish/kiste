// Welche API-Route welche Zeilen im Audit-Log schreibt (F-75, ADR 0018): eine Tabelle wie `ROUTE_ACCESS` (`scopes.ts`),
// damit eine vergessene Route ein roter Test ist statt einer stillen Lücke. `audit-routes.test.ts` prüft, dass jede
// Route außer `GET` einen Eintrag hat, von den `GET`-Routen genau die zwei Datei-Routen (`AUDITED_READS`), und dass
// jeder Eintrag zu einer Route gehört. Eigene Datei, damit `scopes.ts` nicht zur Konfliktstelle paralleler Issues wird.
//
// Schlüssel wie in `ROUTE_ACCESS`: Methode, mit der die Route registriert ist (`ALL` bei `router.all`), und ihr Pfad,
// wie Hono ihn kennt. Jede andere `GET`-Route hat keinen Eintrag, auch `GET /blobs/:sha256` (benannte Lücke, ADR 0018).
import type { AuditAction } from "@kiste/core";

/**
 * Gruppen, deren Hooks noch fehlen: `accounts` (#206). Jedes dieser Issues
 * ersetzt die Einträge seiner Gruppe durch Aktionen und streicht die Gruppe hier; ist die Liste leer, prüft der Test
 * von selbst auch, dass jede Katalogaktion in einem Eintrag vorkommt.
 */
export const ALLOWED_PENDING = ["accounts"] as const;
export type PendingGroup = (typeof ALLOWED_PENDING)[number];

export type RouteAudit =
  /** Die Aktionen, die die Route je nach Ausgang schreiben kann. */
  | readonly AuditAction[]
  /** Bewusst nicht protokolliert, mit Grund in einem Satz. */
  | { none: string }
  /** Nur als Übergang: Die Route schreibt, ihr Hook kommt mit dem Issue der Gruppe. */
  | { pending: PendingGroup };

/** Die einzigen `GET`-Routen mit Eintrag: Sie liefern Dateien aus (`file.downloaded`). */
export const AUDITED_READS: ReadonlySet<string> = new Set([
  "GET /api/v1/assets/:id/versions/:n{[0-9]+}/files/:path{.+}",
  "GET /api/v1/downloads/:id",
]);

/** Aktionen, die keine Route schreibt. */
export const AUDIT_WITHOUT_ROUTE: readonly AuditAction[] = [
  // Das Aufräumen läuft im Hintergrund (#209).
  "audit.pruned",
];

const accounts = { pending: "accounts" } as const;

export const ROUTE_AUDIT: ReadonlyMap<string, RouteAudit> = new Map(
  Object.entries({
    // System und Anmeldung; Login und Passwortwechsel schreiben `login.locked` über den Guard.
    "POST /api/v1/setup": accounts,
    "POST /api/v1/auth/login": accounts,
    "POST /api/v1/auth/logout": { none: "Abmelden ändert nur die eigene Session." },
    "POST /api/v1/auth/password": accounts,

    // Tokens und Agenten
    "POST /api/v1/tokens": accounts,
    "POST /api/v1/tokens/:id/revoke": accounts,
    "POST /api/v1/agents": accounts,
    "PATCH /api/v1/agents/:id": accounts,
    "POST /api/v1/agents/:id/disable": accounts,
    "POST /api/v1/agents/:id/enable": accounts,
    "POST /api/v1/agents/:id/tokens": accounts,
    "POST /api/v1/agents/:id/tokens/:tokenId/revoke": accounts,

    // Konten und Einladungen: `user.renamed`, `user.admin_granted`, `user.admin_revoked`, `user.disabled`,
    // `user.enabled` (#206).
    "PATCH /api/v1/accounts/:id": accounts,
    "POST /api/v1/accounts/:id/disable": accounts,
    "POST /api/v1/accounts/:id/enable": accounts,
    // `reset.issued` (#206).
    "POST /api/v1/accounts/:id/password-reset": accounts,
    "PATCH /api/v1/auth/me": accounts,
    // `invitation.created`, `invitation.revoked`; die Annahme `invitation.redeemed` mit `user.created` und je
    // Mitgliedschaft `member.added`, das Einlösen eines Reset-Links `reset.redeemed` (#206).
    "POST /api/v1/invitations": accounts,
    "POST /api/v1/invitations/:id/revoke": accounts,
    "POST /api/v1/account-links/redeem": accounts,
    "POST /api/v1/account-links/lookup": { none: "Nachschlagen verbraucht nichts." },

    // Mitglieder: `member.added`, `member.role_changed`, `member.removed` (#206); dieselbe Rolle schreibt nichts.
    "POST /api/v1/projects/:project/members": accounts,
    "PATCH /api/v1/projects/:project/members/:userId": accounts,
    "DELETE /api/v1/projects/:project/members/:userId": accounts,

    // Projekte
    "POST /api/v1/projects": ["project.created"],
    "PATCH /api/v1/projects/:project": ["project.updated"],
    "POST /api/v1/projects/:project/archive": ["project.archived"],
    "POST /api/v1/projects/:project/unarchive": ["project.unarchived"],

    // Assets; Tags beim Anlegen schreiben keine eigene Zeile.
    "POST /api/v1/assets": ["asset.created", "version.created"],
    "PATCH /api/v1/assets/:id": ["asset.updated"],
    "POST /api/v1/assets/:id/archive": ["asset.archived"],
    "POST /api/v1/assets/:id/unarchive": ["asset.unarchived"],
    "POST /api/v1/assets/:id/move": ["asset.moved"],
    "PUT /api/v1/assets/:id/tags": ["asset.tags_changed"],

    // Versionen, Status und Dateien; eine Version eines Kandidaten-Sets ist ein Kandidat.
    "POST /api/v1/assets/:id/versions": ["version.created", "candidates.added"],
    "PATCH /api/v1/assets/:id/versions/:n": ["version.updated"],
    "POST /api/v1/assets/:id/versions/:n/make-current": ["version.made_current"],
    "POST /api/v1/assets/:id/versions/:n/status": ["version.status_changed"],
    "POST /api/v1/assets/:id/versions/:n/renditions/regenerate": {
      none: "Renditions sind abgeleitet und ändern die Version nicht.",
    },
    // Anzeigen im Viewer zählt wie Herunterladen; nur `GET` mit 200 oder 206 (`deliversContent`).
    "GET /api/v1/assets/:id/versions/:n{[0-9]+}/files/:path{.+}": ["file.downloaded"],

    // Kommentare: Autor und Zeit eigener Kommentare stehen in `comments`; protokolliert wird, was andere tun.
    "POST /api/v1/assets/:id/comments": { none: "Autor und Zeit stehen in `comments`." },
    "PATCH /api/v1/comments/:id": ["comment.edited_by_other"],
    "DELETE /api/v1/comments/:id": ["comment.deleted"],
    "POST /api/v1/comments/:id/resolve": {
      none: "Wer erledigt hat und wann, steht in `comments`.",
    },
    "POST /api/v1/comments/:id/reopen": ["comment.reopened"],

    // Kandidaten-Sets
    "POST /api/v1/projects/:project/candidate-sets": ["candidate_set.created"],
    "POST /api/v1/candidate-sets/:id/candidates": ["candidates.added"],
    "PATCH /api/v1/candidate-sets/:id/candidates": {
      none: "Markieren ist hochfrequent; der Zustand steht in `candidates.marked_by`.",
    },
    // Übernehmen auf ein neues Asset schreibt dazu `asset.created` (ADR 0018).
    "POST /api/v1/candidate-sets/:id/promote": ["candidates.promoted", "asset.created"],
    "PUT /api/v1/candidate-sets/:id/outcome": ["set.outcome_set"],
    "DELETE /api/v1/candidate-sets/:id/outcome": ["set.outcome_cleared"],

    // Dateien und Uploads: Die Version protokolliert die Datei, nicht ihr Weg in den Speicher.
    "PUT /api/v1/blobs": { none: "Die Version protokolliert die Datei." },
    "ALL /api/v1/uploads": { none: "Die Version protokolliert die Datei." },
    "ALL /api/v1/uploads/*": { none: "Die Version protokolliert die Datei." },

    // Vorsignierte URLs: Das Einlösen protokolliert, mit dem Aussteller als Akteur (`issuerContext`).
    "POST /api/v1/upload-intents": { none: "Erst das Einlösen der Upload-URL protokolliert." },
    "PUT /api/v1/upload-intents/:id": ["version.created", "asset.created", "candidates.added"],
    "POST /api/v1/download-urls": ["download_url.issued"],
    "GET /api/v1/downloads/:id": ["file.downloaded"],
  } satisfies Record<string, RouteAudit>),
);

// Welche API-Route welche Zeilen im Audit-Log schreibt (F-75, ADR 0018): eine Tabelle wie `ROUTE_ACCESS` (`scopes.ts`),
// damit eine vergessene Route ein roter Test ist statt einer stillen Lücke. `audit-routes.test.ts` prüft, dass jede
// Route außer `GET` einen Eintrag hat, von den `GET`-Routen genau die zwei Datei-Routen (`AUDITED_READS`), und dass
// jeder Eintrag zu einer Route gehört. Eigene Datei, damit `scopes.ts` nicht zur Konfliktstelle paralleler Issues wird.
//
// Schlüssel wie in `ROUTE_ACCESS`: Methode, mit der die Route registriert ist (`ALL` bei `router.all`), und ihr Pfad,
// wie Hono ihn kennt. Jede andere `GET`-Route hat keinen Eintrag, auch `GET /blobs/:sha256` (benannte Lücke, ADR 0018).
import type { AuditAction } from "@kiste/core";

/**
 * Gruppen, deren Hooks noch fehlen; leer, seit #206 die letzte (`accounts`) verdrahtet hat. Kommt eine neue Gruppe
 * dazu, ersetzt ihr Issue die Einträge durch Aktionen und streicht sie wieder; solange die Liste leer ist, prüft der
 * Test auch, dass jede Katalogaktion in einem Eintrag vorkommt.
 */
export const ALLOWED_PENDING = [] as const;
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
  // Der Ausgang eines Laufs (ADR 0014) mit seinen Routen `PUT`/`DELETE /candidate-sets/:id/outcome` entfiel mit #295;
  // alte Zeilen bleiben im Katalog, damit sie lesbar und filterbar bleiben.
  "set.outcome_set",
  "set.outcome_cleared",
];

export const ROUTE_AUDIT: ReadonlyMap<string, RouteAudit> = new Map(
  Object.entries({
    // System und Anmeldung. Login und Passwortwechsel schreiben `login.locked` über den Guard, nur beim Eintritt der
    // Sperre eines bestehenden Handles; erfolgreiche Anmeldungen und einfache Fehlversuche stehen nur im Request-Log.
    "POST /api/v1/setup": ["setup.completed"],
    "POST /api/v1/auth/login": ["login.locked"],
    "POST /api/v1/auth/logout": { none: "Abmelden ändert nur die eigene Session." },
    "POST /api/v1/auth/password": ["password.changed", "login.locked"],

    // Tokens und Agenten; Deaktivieren eines Agenten ist `user.disabled` mit `kind: "agent"`.
    "POST /api/v1/tokens": ["token.created"],
    "POST /api/v1/tokens/:id/revoke": ["token.revoked"],
    "POST /api/v1/agents": ["agent.created"],
    "PATCH /api/v1/agents/:id": ["agent.renamed"],
    "POST /api/v1/agents/:id/disable": ["user.disabled"],
    "POST /api/v1/agents/:id/enable": ["user.enabled"],
    "POST /api/v1/agents/:id/tokens": ["token.created"],
    "POST /api/v1/agents/:id/tokens/:tokenId/revoke": ["token.revoked"],

    // Konten: je geändertem Feld eine Zeile.
    "PATCH /api/v1/accounts/:id": ["user.renamed", "user.admin_granted", "user.admin_revoked"],
    // Deaktivieren eines Menschen widerruft seine aktiven Gast-Links, je Link eine Zeile (ADR 0019).
    "POST /api/v1/accounts/:id/disable": ["user.disabled", "share_link.revoked"],
    "POST /api/v1/accounts/:id/enable": ["user.enabled"],
    "POST /api/v1/accounts/:id/password-reset": ["reset.issued"],
    "PATCH /api/v1/auth/me": ["user.renamed"],
    // Einladungen; die Annahme schreibt `user.created`, `invitation.redeemed` und je Mitgliedschaft `member.added`,
    // das Einlösen eines Reset-Links `reset.redeemed`, beides mit dem Konto als Akteur (`via = account_link`).
    "POST /api/v1/invitations": ["invitation.created"],
    "POST /api/v1/invitations/:id/revoke": ["invitation.revoked"],
    "POST /api/v1/account-links/redeem": [
      "user.created",
      "invitation.redeemed",
      "member.added",
      "reset.redeemed",
    ],
    "POST /api/v1/account-links/lookup": { none: "Nachschlagen verbraucht nichts." },

    // Mitglieder; dieselbe Rolle schreibt nichts.
    "POST /api/v1/projects/:project/members": ["member.added"],
    "PATCH /api/v1/projects/:project/members/:userId": ["member.role_changed"],
    "DELETE /api/v1/projects/:project/members/:userId": ["member.removed"],

    // Gast-Links; die Liste (`GET`) und die Abrufe der Gäste stehen nicht hier (ADR 0018, 0019).
    "POST /api/v1/share-links": ["share_link.created"],
    "POST /api/v1/share-links/:id/revoke": ["share_link.revoked"],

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
    "POST /api/v1/assets/:id/trash": ["asset.trashed"],
    "POST /api/v1/assets/:id/restore": ["asset.restored"],
    "POST /api/v1/projects/:project/cast/trash": ["asset.trashed"],
    "PUT /api/v1/assets/:id/needed": ["asset.needed_set"],
    "DELETE /api/v1/assets/:id/needed": ["asset.needed_cleared"],
    "DELETE /api/v1/assets/:id": ["asset.purged"],
    "PUT /api/v1/assets/:id/deletion-suggestion": ["asset.deletion_suggested"],
    "DELETE /api/v1/assets/:id/deletion-suggestion": ["asset.deletion_suggestion_cleared"],
    "POST /api/v1/assets/:id/move": ["asset.moved"],
    "PUT /api/v1/assets/:id/tags": ["asset.tags_changed"],

    // Versionen, Status und Dateien; eine Version eines Kandidaten-Sets ist ein Kandidat.
    "POST /api/v1/assets/:id/versions": ["version.created", "candidates.added"],
    "PATCH /api/v1/assets/:id/versions/:n": ["version.updated"],
    "POST /api/v1/assets/:id/versions/:n/make-current": ["version.made_current"],
    "POST /api/v1/assets/:id/versions/:n/status": ["version.status_changed"],
    "POST /api/v1/assets/:id/versions/:n/renditions": {
      none: "Renditions sind abgeleitet und ändern die Version nicht; `source` nennt die mitgelieferten. Auch die, die beim Anlegen einer Version mitkommen, haben kein eigenes Ereignis.",
    },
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
    // Behalten legt ein neues Asset an und schreibt dazu `asset.created` (ADR 0018, 0020).
    "POST /api/v1/candidate-sets/:id/promote": ["candidates.promoted", "asset.created"],
    // Ein Favorit oder eine Wahl ohne Ziel legt es an (`asset.created`); die Entscheidung setzt den Status der Wahl
    // (`version.status_changed`: bei `none` verworfen, bei `picked` von verworfen zurück auf Entwurf).
    "PUT /api/v1/candidate-sets/:id/favorite": ["set.favorite_set", "asset.created"],
    // Eine gebaute Version melden ist reine Buchführung (ADR 0021); ein neues Ziel entsteht dabei nie.
    "PUT /api/v1/candidate-sets/:id/built": ["set.built"],
    // „Im Spiel“ (ADR 0023): nur wenn sich die Liste ändert.
    "PUT /api/v1/projects/:project/usage": ["usage.synced"],
    "DELETE /api/v1/projects/:project/consumers/:consumer": ["usage.consumer_removed"],
    // Die Marke „gesehen bis“ (ADR 0025) ist persönlicher Anzeigezustand und ändert nichts an Inhalten.
    "PUT /api/v1/projects/:project/seen": {
      none: "Persönlicher Anzeigezustand, keine Änderung an Inhalten.",
    },
    "PUT /api/v1/candidate-sets/:id/decision": [
      "set.decided",
      "asset.created",
      "version.status_changed",
    ],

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

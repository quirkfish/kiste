// Welche API-Route welches Recht braucht (ADR 0008): eine Tabelle für alle Routen unter /api/v1, auch die
// handregistrierten (Dateien einer Version, tus-Uploads). `access.test.ts` prüft, dass jede registrierte Route einen
// Eintrag hat und jeder Eintrag eine Route; zur Laufzeit bekommt ein API-Token ohne Eintrag 403 (fail closed).
//
// Schlüssel ist die Methode, mit der die Route registriert ist (`ALL` bei `router.all`), und ihr Pfad, wie Hono ihn
// kennt (`c.req.routePath`): mit `/api/v1` davor und `:param` statt `{param}`.
import type { ProjectRole, TokenScope } from "@kiste/core";

/** Woher die Projektbeschränkung eines Tokens das Projekt einer Route nimmt. */
export type ProjectRule =
  /**
   * Aus dem Pfad: `/projects/{project}…`, `/assets/{id}…`, `/candidate-sets/{id}…`, `/comments/{id}…`. Prüft die
   * Middleware `authorize`, bevor der Handler läuft.
   */
  | "path"
  /** Aus Query oder Body, oder die Route filtert eine Liste; das erledigt der Handler (Hilfen in `access.ts`). */
  | "handler"
  /** Die Route hat kein Projekt: Dateien per SHA-256, Uploads, Benutzer. */
  | "none";

export type RouteAccess =
  /** Ohne Anmeldung. */
  | "public"
  /** Jeder angemeldete Akteur, auch ein Token ohne passenden Scope (`GET /auth/me` für `kiste whoami`). */
  | "any"
  /**
   * Nie mit einem API-Token: eigenes Konto, Tokens, Agenten, Ersteinrichtung. Ob Session oder Admin-Token genügt,
   * prüft die Route.
   */
  | "no-token"
  /**
   * Ein Token braucht alle diese Scopes (meist einen); Admin-Token und Session haben alle. Dazu die Rolle (ADR 0016):
   * - `role`: Mindestrolle im Projekt; ohne Angabe `minRole(scopes)`. Nur an den Ausnahmen der Leiter.
   * - `floor`: Boden-Regel; der Akteur braucht die Mindestrolle in irgendeinem erreichbaren Projekt, bevor
   *   `idempotent` und der Handler laufen (Routen, deren Projekt erst der Body nennt oder die keines haben).
   * - `noToken`: nie mit einem API-Token (403 `token_not_allowed` noch vor dem Scope); Sessions durchlaufen Pfadregel
   *   und Mindestrolle wie sonst, das Admin-Token geht durch.
   * - `tokens: "unrestricted-agent"`: von den API-Tokens nur die von Agenten ohne Projektbeschränkung (gespeicherte
   *   Projektliste leer, ADR 0020); jedes andere 403 `token_not_allowed` noch vor dem Scope. Sessions und Admin-Token
   *   wie sonst; wer von ihnen darf, prüft die Route.
   */
  | {
      scopes: readonly TokenScope[];
      project: ProjectRule;
      role?: ProjectRole;
      floor?: true;
      noToken?: true;
      tokens?: "unrestricted-agent";
    };

const read = (project: ProjectRule) => ({ scopes: ["read"], project }) as const;
const write = (project: ProjectRule) => ({ scopes: ["write"], project }) as const;
const comment = (project: ProjectRule) => ({ scopes: ["comment"], project }) as const;
/** Projektverwaltung und Verschieben (ADR 0016): `write`, aber erst ab Projekt-Admin; ein Token kommt nie so weit. */
const projectAdmin = (project: ProjectRule) =>
  ({ scopes: ["write"], project, role: "project_admin" }) as const;
/** Mitglieder verwalten (ADR 0016): ab Projekt-Admin, auch das Lesen, und nie mit einem API-Token. */
const members = (scope: "read" | "write") =>
  ({ scopes: [scope], project: "path", role: "project_admin", noToken: true }) as const;
/**
 * Schreiben mit Projekt aus dem Body oder ohne Projekt: Boden-Regel vor `idempotent`, ein Projekt im Body prüft danach
 * der Handler.
 */
const writeWithFloor = (project: ProjectRule) =>
  ({ scopes: ["write"], project, floor: true }) as const;
/** Lesen ohne Projekt (Dateien per SHA-256): Boden-Regel, also Betrachter in irgendeinem Projekt. */
const readWithFloor = (project: ProjectRule) =>
  ({ scopes: ["read"], project, floor: true }) as const;
/**
 * Gast-Links verwalten (ADR 0019): ab Bearbeiter und nie mit einem API-Token; das Admin-Token weist die Route ab (keine
 * Session). Die Liste ist lesend und trotzdem Bearbeiter, Anlegen und Widerrufen nehmen ihr Projekt aus Body bzw. Link.
 */
const shareLinks = (scope: "read" | "write") =>
  scope === "read"
    ? ({ scopes: ["read"], project: "path", role: "editor", noToken: true } as const)
    : ({ scopes: ["write"], project: "handler", floor: true, noToken: true } as const);

export const ROUTE_ACCESS: ReadonlyMap<string, RouteAccess> = new Map(
  Object.entries({
    // System und Anmeldung
    "GET /api/v1/health": "public",
    "GET /api/v1/openapi.json": "public",
    "GET /api/v1/setup": "public",
    "POST /api/v1/setup": "no-token",
    "POST /api/v1/auth/login": "public",
    "POST /api/v1/auth/logout": "public",
    "GET /api/v1/auth/me": "any",
    "POST /api/v1/auth/password": "no-token",

    // Tokens und Agenten: Tokens verwalten weder Tokens noch Agenten.
    "GET /api/v1/tokens": "no-token",
    "POST /api/v1/tokens": "no-token",
    "POST /api/v1/tokens/:id/revoke": "no-token",
    "GET /api/v1/agents": "no-token",
    "POST /api/v1/agents": "no-token",
    "PATCH /api/v1/agents/:id": "no-token",
    "POST /api/v1/agents/:id/disable": "no-token",
    "POST /api/v1/agents/:id/enable": "no-token",
    "GET /api/v1/agents/:id/tokens": "no-token",
    "POST /api/v1/agents/:id/tokens": "no-token",
    "POST /api/v1/agents/:id/tokens/:tokenId/revoke": "no-token",

    // Konten und Einladungen (ADR 0017): nur globale Admins (`adminOnly`), den eigenen Namen jeder Mensch per Session.
    "GET /api/v1/accounts": "no-token",
    "PATCH /api/v1/accounts/:id": "no-token",
    "POST /api/v1/accounts/:id/disable": "no-token",
    "POST /api/v1/accounts/:id/enable": "no-token",
    "POST /api/v1/accounts/:id/password-reset": "no-token",
    "PATCH /api/v1/auth/me": "no-token",
    "GET /api/v1/invitations": "no-token",
    "POST /api/v1/invitations": "no-token",
    "POST /api/v1/invitations/:id/revoke": "no-token",
    // Nachschlagen und Annehmen eines Links ohne Anmeldung; das Token steht im Body, nie im Pfad.
    "POST /api/v1/account-links/lookup": "public",
    "POST /api/v1/account-links/redeem": "public",

    // Projekte: Die Liste filtert. Anlegen globale Admins und Agenten-Tokens ohne Projektbeschränkung (ADR 0020; die
    // Route prüft, wer von Sessions und Admin-Token), kein anderes Token; ändern und archivieren Projekt-Admins, den
    // Slug nur globale Admins (prüft die Route).
    "GET /api/v1/projects": read("handler"),
    "POST /api/v1/projects": { scopes: ["write"], project: "none", tokens: "unrestricted-agent" },
    "GET /api/v1/projects/:project": read("path"),
    "PATCH /api/v1/projects/:project": projectAdmin("path"),
    "POST /api/v1/projects/:project/archive": projectAdmin("path"),
    "POST /api/v1/projects/:project/unarchive": projectAdmin("path"),

    // Mitglieder: ab Projekt-Admin, auch die Liste (sie nennt Rolle und Deaktivierung der anderen); ein Token bekommt
    // 403 `token_not_allowed` vor dem Scope, auch das eines Projekt-Admins oder globalen Admins.
    "GET /api/v1/projects/:project/members": members("read"),
    "POST /api/v1/projects/:project/members": members("write"),
    "PATCH /api/v1/projects/:project/members/:userId": members("write"),
    "DELETE /api/v1/projects/:project/members/:userId": members("write"),

    // Assets: Liste und Referenz filtern bzw. prüfen im Handler, ebenso das Projekt im Body.
    "GET /api/v1/assets": read("handler"),
    "POST /api/v1/assets": writeWithFloor("handler"),
    "GET /api/v1/assets/by-ref": read("handler"),
    "GET /api/v1/assets/:id": read("path"),
    "PATCH /api/v1/assets/:id": write("path"),
    "POST /api/v1/assets/:id/archive": write("path"),
    "POST /api/v1/assets/:id/unarchive": write("path"),
    // Papierkorb (ADR 0024): nur Menschen per Session; vorzeitig endgültig löschen nur Projekt-Admins.
    "POST /api/v1/assets/:id/trash": { ...write("path"), noToken: true },
    "POST /api/v1/assets/:id/restore": { ...write("path"), noToken: true },
    "PUT /api/v1/assets/:id/needed": write("path"),
    "DELETE /api/v1/assets/:id/needed": write("path"),
    "DELETE /api/v1/assets/:id": { ...projectAdmin("path"), noToken: true },
    "PUT /api/v1/assets/:id/deletion-suggestion": write("path"),
    "DELETE /api/v1/assets/:id/deletion-suggestion": write("path"),
    // Quelle aus dem Pfad (Projekt-Admin); das Zielprojekt im Body prüft der Handler (Bearbeiter).
    "POST /api/v1/assets/:id/move": projectAdmin("path"),

    // Versionen und Dateien
    "GET /api/v1/assets/:id/versions": read("path"),
    "POST /api/v1/assets/:id/versions": write("path"),
    "GET /api/v1/assets/:id/versions/:n": read("path"),
    "PATCH /api/v1/assets/:id/versions/:n": write("path"),
    "POST /api/v1/assets/:id/versions/:n/make-current": write("path"),
    "GET /api/v1/assets/:id/versions/:n/renditions": read("path"),
    "POST /api/v1/assets/:id/versions/:n/renditions": write("path"),
    "POST /api/v1/assets/:id/versions/:n/renditions/regenerate": write("path"),
    "GET /api/v1/assets/:id/versions/:n{[0-9]+}/files/:path{.+}": read("path"),

    // Status
    "POST /api/v1/assets/:id/versions/:n/status": write("path"),
    "GET /api/v1/assets/:id/versions/:n/status-history": read("path"),
    "GET /api/v1/assets/:id/status-history": read("path"),

    // Tags und Suche
    "PUT /api/v1/assets/:id/tags": write("path"),
    "GET /api/v1/tags": read("handler"),
    "GET /api/v1/search": read("handler"),

    // Kommentare
    "GET /api/v1/assets/:id/comments": read("path"),
    "POST /api/v1/assets/:id/comments": comment("path"),
    "GET /api/v1/comments/:id": read("path"),
    // Eigene ändern und löschen ab Kommentator; fremde nur, wer moderiert (entscheidet der Core, `mayModerate`).
    "PATCH /api/v1/comments/:id": comment("path"),
    "DELETE /api/v1/comments/:id": comment("path"),
    "POST /api/v1/comments/:id/resolve": comment("path"),
    "POST /api/v1/comments/:id/reopen": comment("path"),

    // Kandidaten-Sets: Behalten, Favorit und Entscheidung sind Schreiben.
    "POST /api/v1/projects/:project/candidate-sets": write("path"),
    // „Im Spiel“ (ADR 0023): `kiste sync` ersetzt die Liste, ab Bearbeiter; lesen je Asset.
    "PUT /api/v1/projects/:project/usage": write("path"),
    "GET /api/v1/assets/:id/usage": read("path"),
    "GET /api/v1/projects/:project/consumers": read("path"),
    // Abmelden (ADR 0026): ab Projekt-Admin und nie mit einem API-Token, wie endgültiges Löschen.
    "DELETE /api/v1/projects/:project/consumers/:consumer": {
      ...projectAdmin("path"),
      noToken: true,
    },
    "GET /api/v1/projects/:project/candidate-sets": read("path"),
    "GET /api/v1/candidate-sets/:id": read("path"),
    // Läufe eines Assets (ADR 0021): die Sets mit diesem Ziel, Asset aus dem Pfad.
    "GET /api/v1/assets/:id/runs": read("path"),
    "POST /api/v1/candidate-sets/:id/candidates": write("path"),
    // Behalten (ADR 0020): Set aus dem Pfad, das neue Asset entsteht in dessen Projekt.
    "POST /api/v1/candidate-sets/:id/promote": write("path"),
    // Favorit (nur Agenten) und Entscheidung (nur Menschen), ADR 0020; `none` braucht dazu `comment`, das prüft der Handler.
    "PUT /api/v1/candidate-sets/:id/favorite": write("path"),
    // Gebaute Version eines Rohmaterial-Sets melden (nur Agenten, ADR 0021).
    "PUT /api/v1/candidate-sets/:id/built": write("path"),
    "PUT /api/v1/candidate-sets/:id/decision": write("path"),

    // Offenes Feedback des Akteurs: Die Domänenlogik filtert nach den erlaubten Projekten, `?project` prüft sie.
    "GET /api/v1/feedback/open": read("handler"),

    // Eingang des Akteurs und seine Zähler: gefiltert nach den erlaubten Projekten, `?project` prüft die Domänenlogik.
    "GET /api/v1/inbox": read("handler"),
    "GET /api/v1/inbox/counts": read("handler"),

    // Besetzung eines Projekts (ADR 0025): Lesen auch mit Token; die Marke „gesehen bis“ ist persönlicher Anzeigezustand.
    "GET /api/v1/projects/:project/cast": read("path"),
    "PUT /api/v1/projects/:project/seen": { ...read("path"), noToken: true },
    "POST /api/v1/projects/:project/cast/trash": { ...write("path"), noToken: true },
    "GET /api/v1/cast/counts": read("handler"),

    // Benutzer: global, für @Erwähnungen.
    "GET /api/v1/users": read("none"),

    // Dateien und Uploads haben kein Projekt (ADR 0008): Lesen braucht `read`, Schreiben `write`, dazu die Boden-Regel
    // (ADR 0016): Lesen ab Betrachter, Schreiben ab Bearbeiter in irgendeinem Projekt.
    "PUT /api/v1/blobs": writeWithFloor("none"),
    "GET /api/v1/blobs/:sha256": readWithFloor("none"),
    // tus: Anlegen, Fortsetzen (HEAD), Hochladen (PATCH) und Abbrechen gehören alle zum Schreiben. Uploads sind nicht an
    // den Akteur gebunden (#109); die Boden-Regel gilt bei jedem Request, auch beim Fortsetzen.
    "ALL /api/v1/uploads": writeWithFloor("none"),
    "ALL /api/v1/uploads/*": writeWithFloor("none"),

    // Vorsignierte URLs (ADR 0009): Ausstellen braucht den Scope der Übertragung, das Ziel prüft der Handler. Einlösen
    // geht ohne Anmeldung; die Route prüft die Signatur und die Rechte des Ausstellers (Scope, Projekt) erneut.
    "POST /api/v1/upload-intents": writeWithFloor("handler"),
    "PUT /api/v1/upload-intents/:id": "public",
    "POST /api/v1/download-urls": read("handler"),
    "GET /api/v1/downloads/:id": "public",

    // Gast-Links (F-76, ADR 0019): nur Menschen mit Session ab Bearbeiter; widerrufen dürfen der Ersteller, Projekt-Admins
    // und globale Admins (prüft die Route).
    "POST /api/v1/share-links": shareLinks("write"),
    "GET /api/v1/assets/:id/share-links": shareLinks("read"),
    "POST /api/v1/share-links/:id/revoke": shareLinks("write"),
    // Gast-Routen (ADR 0019): ohne Anmeldung; die Route prüft das Token selbst (`resolveShareLink`), Asset und Version
    // kommen aus der Link-Zeile. Kein Akteur, keine Rolle.
    "GET /api/v1/shared/:token": "public",
    "GET /api/v1/shared/:token/files/:path{.+}": "public",
    "GET /api/v1/shared/:token/renditions/:kind": "public",

    // Protokoll (F-75, ADR 0018): nur Admin-Session und Admin-Token, nie ein API-Token; `adminOnly` an der Route.
    "GET /api/v1/audit": "no-token",
  } satisfies Record<string, RouteAccess>),
);

/**
 * Routen, deren Body eine Datei ist und eine eigene Grenze hat: Für sie gilt das JSON-Limit (2 MB) nicht, auch wenn die
 * Datei `Content-Type: application/json` hat. Schlüssel wie in `ROUTE_ACCESS`; `access.test.ts` prüft, dass es die
 * Routen gibt. tus (`/uploads`) braucht keinen Eintrag, seine Bodies haben nie diesen Content-Type.
 */
export const RAW_BODY_ROUTES: ReadonlySet<string> = new Set([
  "PUT /api/v1/blobs",
  "PUT /api/v1/upload-intents/:id",
]);

/**
 * Routen ohne Anmeldung (siehe `authenticate`). Verglichen wird mit der Route, die den Request beantwortet (wie bei
 * `authorize`), nicht mit dem Pfad: Die vorsignierten URLs haben eine ID im Pfad, ihre Signatur prüft die Route.
 */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set(
  [...ROUTE_ACCESS].filter(([, access]) => access === "public").map(([key]) => key),
);

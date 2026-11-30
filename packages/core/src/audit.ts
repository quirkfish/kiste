// Katalog des Audit-Logs (F-75, ADR 0018): Aktionen mit Klasse und Zieltyp, die Form ihrer `details`, der Kontext des
// Handelnden und die Helfer für Zeitgrenzen über UUIDv7. Ohne Datenbank- und Node-Importe, damit der Einstieg
// `@kiste/core` browsertauglich bleibt; Schreiben und Lesen liegen in `db/audit.ts`.

import type {
  AssetType,
  OutcomeReason,
  ProjectColor,
  SetDecisionKind,
  TokenScope,
  UserKind,
  VersionStatus,
} from "./index.ts";
import type { ProjectRole } from "./roles.ts";

/** Wie der Handelnde angemeldet war: Admin-Token, Session, API-Token oder Kiste selbst (Aufräumen, Sperren). */
export const AUDIT_AUTH = ["admin", "session", "token", "system"] as const;
export type AuditAuth = (typeof AUDIT_AUTH)[number];

/**
 * Auf welchem Weg: direkt, über eine vorsignierte URL (der Aussteller handelt, ADR 0009) oder über einen Einladungs- bzw.
 * Reset-Link (das neue bzw. zurückgesetzte Konto handelt, ADR 0017).
 */
export const AUDIT_VIA = ["direct", "presigned", "account_link"] as const;
export type AuditVia = (typeof AUDIT_VIA)[number];

/** Zieltypen; ein Set ist ein `asset`. */
export const AUDIT_TARGET_TYPES = [
  "project",
  "asset",
  "version",
  "comment",
  "user",
  "token",
  "invitation",
  "share_link",
] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

/**
 * Klassen mit eigener Aufbewahrung: `security` (Sicherheit und Konten) und `content` (Inhalt) nach
 * `KISTE_AUDIT_RETENTION_DAYS`, `access` (Zugriffe, verdichtet) nach `KISTE_AUDIT_ACCESS_RETENTION_DAYS`.
 */
export const AUDIT_CLASSES = ["security", "content", "access"] as const;
export type AuditClass = (typeof AUDIT_CLASSES)[number];

type CatalogEntry = { class: AuditClass; target: AuditTargetType | null };

// Die Klasse bleibt ein Literaltyp, damit `AuditAccessAction` sich aus dem Katalog ableiten lässt.
const content = <T extends AuditTargetType>(target: T) => ({ class: "content", target }) as const;
const security = <T extends AuditTargetType | null>(target: T) =>
  ({ class: "security", target }) as const;
const access = <T extends AuditTargetType>(target: T) => ({ class: "access", target }) as const;

/** Alle Aktionen mit Klasse und Zieltyp (`null`: ohne Ziel). Maßgeblich ist der Katalog im Issue #179. */
export const AUDIT_CATALOG = {
  "project.created": content("project"),
  "project.updated": content("project"),
  "project.archived": content("project"),
  "project.unarchived": content("project"),
  "asset.created": content("asset"),
  "asset.updated": content("asset"),
  "asset.archived": content("asset"),
  "asset.unarchived": content("asset"),
  "asset.trashed": content("asset"),
  "asset.restored": content("asset"),
  "asset.purged": content("asset"),
  "asset.deletion_suggested": content("asset"),
  "asset.deletion_suggestion_cleared": content("asset"),
  "asset.moved": content("asset"),
  "asset.tags_changed": content("asset"),
  "asset.needed_set": content("asset"),
  "asset.needed_cleared": content("asset"),
  "version.created": content("version"),
  "candidates.added": content("asset"),
  "candidate_set.created": content("asset"),
  "version.updated": content("version"),
  "version.made_current": content("version"),
  "version.status_changed": content("version"),
  "candidates.promoted": content("asset"),
  // Ausgang eines Laufs (ADR 0014): schreibt seit #295 niemand mehr; alte Zeilen bleiben lesbar und filterbar.
  "set.outcome_set": content("asset"),
  "set.outcome_cleared": content("asset"),
  "set.favorite_set": content("asset"),
  "set.decided": content("asset"),
  "set.built": content("asset"),
  "usage.synced": content("project"),
  "usage.consumer_removed": content("project"),
  "comment.deleted": content("comment"),
  "comment.edited_by_other": content("comment"),
  "comment.reopened": content("comment"),
  "setup.completed": security("user"),
  "password.changed": security("user"),
  "token.created": security("token"),
  "token.revoked": security("token"),
  "agent.created": security("user"),
  "agent.renamed": security("user"),
  "user.created": security("user"),
  "invitation.created": security("invitation"),
  "invitation.revoked": security("invitation"),
  "invitation.redeemed": security("invitation"),
  "reset.issued": security("user"),
  "reset.redeemed": security("user"),
  "user.renamed": security("user"),
  "user.disabled": security("user"),
  "user.enabled": security("user"),
  "user.admin_granted": security("user"),
  "user.admin_revoked": security("user"),
  "member.added": security("user"),
  "member.role_changed": security("user"),
  "member.removed": security("user"),
  "share_link.created": security("share_link"),
  "share_link.revoked": security("share_link"),
  "audit.pruned": security(null),
  "login.locked": access("user"),
  "file.downloaded": access("version"),
  "download_url.issued": access("version"),
} as const satisfies Record<string, CatalogEntry>;

export type AuditAction = keyof typeof AUDIT_CATALOG;
export const AUDIT_ACTIONS = Object.keys(AUDIT_CATALOG) as AuditAction[];

/** Aktionen der Klasse Zugriff: verdichtet, fail-open, kurze Aufbewahrung (`recordAccess`). */
export type AuditAccessAction = {
  [A in AuditAction]: (typeof AUDIT_CATALOG)[A]["class"] extends "access" ? A : never;
}[AuditAction];
/** Aktionen der Klassen Sicherheit und Inhalt: eine Zeile je Änderung (`recordAudit`). */
export type AuditChangeAction = Exclude<AuditAction, AuditAccessAction>;
export const AUDIT_ACCESS_ACTIONS = AUDIT_ACTIONS.filter(
  (a) => AUDIT_CATALOG[a].class === "access",
) as AuditAccessAction[];

export function auditClassOf(action: AuditAction): AuditClass {
  return AUDIT_CATALOG[action].class;
}

/**
 * Alle Aktionen, die mit `prefix` beginnen (`asset.`), in Katalogreihenfolge; leer, wenn keine passt. Ein Präfix wird so
 * zu `action IN (…)` statt `LIKE` oder einem Bereich (ADR 0018, Abschnitt „Lesen“).
 */
export function actionsWithPrefix(prefix: string): AuditAction[] {
  return AUDIT_ACTIONS.filter((a) => a.startsWith(prefix));
}

// Obergrenzen der Listen in `details` (ADR 0018): So bleiben `details` im Schlimmstfall unter 2 KB; wo gekürzt wird,
// steht daneben ein Zähler mit der vollen Zahl.
/** Höchstzahl der Tags je Liste in `asset.tags_changed`. */
export const AUDIT_TAGS_MAX = 10;
/** Höchstlänge eines Tags in `asset.tags_changed`, in Zeichen. */
export const AUDIT_TAG_MAX_LENGTH = 60;
/** Höchstzahl der Mitgliedschaften in `invitation.created`. */
export const AUDIT_MEMBERSHIPS_MAX = 20;
/** Höchstzahl der Projekt-IDs in `token.created`. */
export const AUDIT_TOKEN_PROJECTS_MAX = 20;

type FromTo<T> = { from: T; to: T };
type Empty = Record<string, never>;
type ProjectRef = { projectId: string; projectSlug: string };
/** Was `assets.set_outcome` vor Migration 0028 auch enthalten konnte: den alten Ausgang `refine` (ADR 0014). */
type StoredOutcome = SetDecisionKind | "refine";
type OutcomeRef = { outcome: StoredOutcome; byId: string | null };
/** Das Ziel eines Sets, in das ein Favorit oder eine Wahl kam (ADR 0020). */
type PickTarget = { assetId: string; ref: string; isNew: boolean };
/** Was ausgeliefert bzw. verlinkt wurde: eine Datei der Version oder eine Rendition. */
type FileRef = { number: number; path: string } | { number: number; rendition: string };

/**
 * Die Form von `details` je Aktion. Nur Bezeichner und Zahlen (Slugs, Handles, Pfade, Tags, Rollen, Status, IDs, Namen
 * bis 200 Zeichen, Zeitpunkte als ISO-String), nie Freitext, Metadaten, Token, Hash, Passwort oder Link.
 */
export type AuditDetailsMap = {
  "project.created": { name: string; slug: string };
  "project.updated": {
    name?: FromTo<string>;
    slug?: FromTo<string>;
    color?: FromTo<ProjectColor>;
    description?: true;
  };
  "project.archived": Empty;
  "project.unarchived": Empty;
  "asset.created": { name: string; type: AssetType };
  "asset.updated": {
    name?: FromTo<string>;
    slug?: FromTo<string>;
    type?: FromTo<AssetType>;
    description?: true;
  };
  "asset.archived": Empty;
  "asset.unarchived": Empty;
  "asset.trashed": Empty;
  /** „Gebraucht für“ (ADR 0028): der Zweck, beim Wegnehmen der bisherige. */
  "asset.needed_set": { purpose: string };
  "asset.needed_cleared": { purpose: string };
  "asset.restored": Empty;
  /** `admin`: vorzeitig von einem Projekt-Admin; `deadline`: nach `KISTE_TRASH_DAYS`. */
  "asset.purged": { name: string; versions: number; reason: "admin" | "deadline" };
  "asset.deletion_suggested": { reason: string };
  "asset.deletion_suggestion_cleared": Empty;
  /** Zwei Zeilen: `out` mit dem Quellprojekt, `in` mit dem Zielprojekt als `project_id`. */
  "asset.moved": {
    direction: "out" | "in";
    from: ProjectRef;
    to: ProjectRef;
    slugBefore: string;
    slugAfter: string;
  };
  /** Listen höchstens `AUDIT_TAGS_MAX`, jedes Tag höchstens `AUDIT_TAG_MAX_LENGTH` Zeichen; die Zähler nennen alle. */
  "asset.tags_changed": {
    added: string[];
    removed: string[];
    addedCount: number;
    removedCount: number;
  };
  /** `intentId` nur beim Einlösen einer Upload-URL (`via = presigned`). */
  "version.created": {
    number: number;
    mainPath: string;
    sha256: string;
    size: number;
    intentId?: string;
  };
  "candidates.added": { count: number; firstNumber: number; lastNumber: number };
  /** `derivedFrom`: Zahl der Verweise, nur wenn größer 0. */
  "candidate_set.created": {
    name: string;
    derivedFrom?: number;
    /** Das Ziel des Sets (ADR 0020), angegeben oder geerbt; nur mit Ziel. */
    target?: { assetId: string; ref: string };
  };
  "version.updated": { number: number; fields: ("note" | "metadata")[] };
  "version.made_current": { number: number; previousNumber: number | null };
  "version.status_changed": {
    number: number;
    from: VersionStatus;
    to: VersionStatus;
    statusChangeId: string;
  };
  /** `isNew`: Ziel war ein neues Asset (dann gibt es dazu eine Zeile `asset.created`). */
  "candidates.promoted": {
    numbers: number[];
    target: { assetId: string; ref: string; isNew: boolean };
    versionNumbers: number[];
  };
  /**
   * Nur noch in alten Zeilen (der Ausgang eines Laufs, ADR 0014, bis #295): `basis` höchstens 100 Nummern der Favoriten,
   * `basisCount` alle; `rejected` die Zahl der dabei verworfenen Kandidaten.
   */
  "set.outcome_set": {
    outcome: "refine" | "none";
    reasons: OutcomeReason[];
    basis: number[];
    basisCount: number;
    rejectAll: boolean;
    rejected: number;
    replaced?: OutcomeRef;
  };
  /** Nur noch in alten Zeilen: Zurücknehmen des Ausgangs (bis #295). */
  "set.outcome_cleared": { previous: OutcomeRef };
  /**
   * Favorit eines Agenten (ADR 0020): `number` ist der Kandidat, `target` das Ziel (`isNew`: dafür entstand es, dann mit
   * einer Zeile `asset.created`), `versionNumber` seine Version dort (`created`: neu angelegt, sonst wieder aktuell),
   * `previous` der Favorit davor.
   */
  "set.favorite_set": {
    number: number;
    target: PickTarget;
    versionNumber: number;
    created: boolean;
    previous: number | null;
  };
  /**
   * Entscheidung eines Menschen (ADR 0020, ADR 0021): `number` die Wahl (bei `none` die gespeicherte, sonst `null`);
   * `target` und `versionNumber` nur mit Wahl, das Ziel und die Version des Kandidaten dort. `makeCurrent` nur bei
   * `picked` (in alten Zeilen fehlt es): `true` bei „Nehmen“, dann wie bei `set.favorite_set` (neu angelegt oder wieder
   * aktuell); `false` bei „Passt“, dann nennen `target`/`versionNumber` die schon vorhandene Version der Wahl
   * (`isNew: false`), und die aktuelle Version des Ziels bleibt. Bei einer nicht gebauten Wahl in einem Rohmaterial-Set
   * (ADR 0021) fehlt `versionNumber`, und `target` (`isNew: false`) steht nur da, wenn das Set ein Ziel hat. `replaced`
   * die Entscheidung davor (in alten Zeilen auch ein Ausgang `refine`).
   */
  "set.decided": {
    kind: SetDecisionKind;
    number: number | null;
    reasons: OutcomeReason[];
    target?: PickTarget;
    versionNumber?: number;
    makeCurrent?: boolean;
    replaced?: { kind: StoredOutcome; byId: string | null };
  };
  /**
   * Der Agent meldet eine gebaute Version (ADR 0021, `set_built`): `number` ist der Kandidat, `target` das Ziel des Sets
   * (hatte es keins, wurde es dieses), `versionNumber` die Version dort, die nun dem Kandidaten gehört.
   */
  "set.built": {
    number: number;
    target: { assetId: string; ref: string };
    versionNumber: number;
  };
  /**
   * `kiste sync` hat die Liste „im Spiel“ eines Verbrauchers geändert (ADR 0023, 0026): wie viele Pfade neu, entfernt,
   * geändert. Einträge von vor ADR 0026 haben kein `consumer` (gemeint war `default`).
   */
  "usage.synced": { consumer: string; added: number; removed: number; changed: number };
  /** Ein Verbraucher wurde abgemeldet (ADR 0026): `closed` offene Zeilen geschlossen. */
  "usage.consumer_removed": { consumer: string; closed: number };
  "comment.deleted": {
    assetId: string;
    version: number;
    authorId: string | null;
    authorHandle: string | null;
    replies: number;
  };
  "comment.edited_by_other": {
    assetId: string;
    authorId: string | null;
    authorHandle: string | null;
  };
  "comment.reopened": { assetId: string; previousResolvedById: string | null };
  "setup.completed": Empty;
  "password.changed": { endedSessions: number };
  /** `projectIds` höchstens `AUDIT_TOKEN_PROJECTS_MAX`, `projectCount` alle; leer heißt alle Projekte. */
  "token.created": {
    name: string;
    scopes: TokenScope[];
    projectCount: number;
    projectIds: string[];
    expiresAt: string | null;
    ownerHandle: string;
  };
  "token.revoked": { name: string; ownerHandle: string };
  "agent.created": { name: string };
  "agent.renamed": FromTo<string>;
  "user.created": { invitationId: string };
  /** `memberships` höchstens `AUDIT_MEMBERSHIPS_MAX`, `membershipsCount` alle. */
  "invitation.created": {
    expiresAt: string;
    memberships: { projectId: string; role: ProjectRole }[];
    membershipsCount: number;
  };
  "invitation.revoked": Empty;
  /** `memberships`: Zahl der Mitgliedschaften, die die Annahme anlegte. */
  "invitation.redeemed": { userId: string; memberships: number };
  "reset.issued": {
    linkId: string;
    expiresAt: string;
    revokeTokens: boolean;
    revokedTokens: number;
    supersededLinks: number;
  };
  "reset.redeemed": { linkId: string; endedSessions: number };
  "user.renamed": FromTo<string>;
  /**
   * `revokedLinks`: widerrufene offene Reset-Links (nicht Gast-Links); `revokedShareLinks`: widerrufene Gast-Links des
   * Menschen (je Link zusätzlich eine Zeile `share_link.revoked`), bei Agenten `0`.
   */
  "user.disabled": {
    kind: UserKind;
    endedSessions: number;
    revokedLinks: number;
    revokedShareLinks: number;
  };
  "user.enabled": { kind: UserKind };
  "user.admin_granted": Empty;
  "user.admin_revoked": Empty;
  "member.added": { role: ProjectRole; invitationId?: string };
  "member.role_changed": FromTo<ProjectRole>;
  "member.removed": { role: ProjectRole };
  /** Nie Token, Hash oder Etikett (kein Freitext, F-75). */
  "share_link.created": { versionNumber: number; expiresAt: string };
  "share_link.revoked": Empty;
  /** `olderThan`: Zeitpunkt, bis zu dem abgelaufene Zeilen gelöscht wurden. */
  "audit.pruned": { deleted: number; olderThan: string };
  /** `lockedUntil` der ersten Sperre des Tages; `count` und `last_at` zählen die weiteren. */
  "login.locked": { lockedUntil: string };
  "file.downloaded": FileRef;
  "download_url.issued": FileRef;
};

export type AuditDetails<A extends AuditAction = AuditAction> = AuditDetailsMap[A];

/** Ziel einer Zeile: Typ, ID und lesbare Referenz zum Zeitpunkt (`projekt/asset`, `projekt/asset@3`, `@handle`, Präfix). */
export type AuditTarget = { type: AuditTargetType; id: string; ref: string };

/** Ein Ereignis, wie eine Domänenfunktion es meldet; diskriminiert über `action`. */
export type AuditEvent<A extends AuditAction = AuditAction> = {
  [K in A]: {
    action: K;
    /** Projekt, zu dem das Ereignis gehört; `null` bei Konten, Tokens, Einladungen und Sperren. */
    projectId: string | null;
    target: AuditTarget | null;
    details: AuditDetailsMap[K];
  };
}[A];

/**
 * Wer handelt. Handle und Token-Präfix stehen bewusst nicht darin: `recordAudit` liest sie beim Schreiben aus `users` und
 * `api_tokens`, damit der Schnappschuss eine Quelle hat.
 */
export type AuditContext = {
  auth: AuditAuth;
  /** `users.id`; `null` bei `admin` und `system`. */
  actorId: string | null;
  /** Bei `auth = token`, auch beim Einlösen einer vorsignierten URL des Tokens. */
  tokenId: string | null;
  via: AuditVia;
  requestId: string | null;
};

/** Millisekunden aus dem Zeitstempel einer UUIDv7 (die ersten 48 Bit). */
export function idTimestamp(id: string): number {
  const hex = id.slice(0, 8) + id.slice(9, 13);
  if (!/^[0-9a-f]{12}$/i.test(hex)) throw new Error(`Keine UUIDv7: ${id}`);
  return Number.parseInt(hex, 16);
}

/**
 * Die kleinste UUIDv7 zu einem Zeitpunkt (Zeitstempel vorn, der Rest null). Jede ID mit `idTimestamp(id) >= ms` ist
 * mindestens so groß, jede frühere kleiner: Ein Zeitfilter wird so zu einem Bereich auf dem Primärschlüssel.
 */
export function idBoundary(ms: number): string {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms >= 2 ** 48) {
    throw new Error(`Zeitpunkt außerhalb von UUIDv7: ${ms}`);
  }
  const hex = ms.toString(16).padStart(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8)}-0000-0000-000000000000`;
}

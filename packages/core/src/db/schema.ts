import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { Anchor } from "../anchors.ts";
import {
  ACCOUNT_LINK_KINDS,
  ASSET_KINDS,
  ASSET_TYPES,
  AUDIT_AUTH,
  AUDIT_VIA,
  COMMENT_STATES,
  ISSUER_KINDS,
  type OutcomeReason,
  PROJECT_COLORS,
  PROJECT_ROLES,
  type ProjectRole,
  SET_DECISIONS,
  type TokenScope,
  USER_KINDS,
  VERSION_STATUSES,
} from "../index.ts";
import type { UploadTarget } from "./uploads.ts";

// Zeitstempel als Millisekunden, im App-Code gesetzt (keine SQLite-Spezialitäten, Postgres bleibt möglich).
// IDs als UUIDv7 (sortierbar, siehe ids.ts).
const createdAt = () =>
  integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date());
const updatedAt = () =>
  integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdateFn(() => new Date());

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  /** Für Login und @Erwähnungen: eindeutig, klein, `[a-z0-9-]`. */
  handle: text("handle").notNull().unique(),
  name: text("name").notNull(),
  email: text("email").unique(),
  kind: text("kind", { enum: USER_KINDS }).notNull(),
  /** Argon2id im PHC-Format; leer bei Agenten. */
  passwordHash: text("password_hash"),
  isAdmin: integer("is_admin", { mode: "boolean" }).notNull().default(false),
  /** Deaktiviert: keine Anmeldung, keine gültigen Tokens, fehlt in `GET /users` (ADR 0008). */
  disabledAt: integer("disabled_at", { mode: "timestamp_ms" }),
  createdAt: createdAt(),
});

/** Web-Sessions (ADR 0004). Gespeichert wird nur der SHA-256 des Tokens aus dem Cookie. */
export const sessions = sqliteTable(
  "sessions",
  {
    tokenSha256: text("token_sha256").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user").on(t.userId)],
);

/**
 * API-Tokens für Menschen (CLI, MCP) und Agenten (F-73, F-74, ADR 0008). Gespeichert wird nur der SHA-256 des Tokens;
 * `prefix` sind die ersten Zeichen nach `kiste_`, damit man ein Token in Listen wiedererkennt. Leere `project_ids`
 * heißen: alle Projekte.
 */
export const apiTokens = sqliteTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    tokenSha256: text("token_sha256").notNull().unique(),
    prefix: text("prefix").notNull(),
    scopes: text("scopes", { mode: "json" }).$type<TokenScope[]>().notNull(),
    projectIds: text("project_ids", { mode: "json" }).$type<string[]>().notNull(),
    /** Leer: läuft nicht ab. */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    /** Höchstens einmal pro Minute geschrieben (N-2: wenig Schreiblast). */
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
  },
  (t) => [index("api_tokens_user").on(t.userId)],
);

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  /**
   * Farbe des Projekts (ADR 0029): ein Schlüssel aus `PROJECT_COLORS`, geprüft im Code wie `users.kind`. Der Standard
   * dient nur der Migration (SQLite verlangt ihn für `ADD COLUMN … NOT NULL`); `createProject` vergibt immer ausdrücklich.
   */
  color: text("color", { enum: PROJECT_COLORS }).notNull().default("amber"),
  archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
  /** Letzter `kiste sync` (ADR 0023): bis dahin ist „im Spiel“ aktuell; leer, solange nie gemeldet wurde. */
  usageSyncedAt: integer("usage_synced_at", { mode: "timestamp_ms" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Mitgliedschaft eines Menschen in einem Projekt mit seiner Rolle (F-72, ADR 0016). Keine Zeile heißt kein Zugriff. `role`
 * ist aus `PROJECT_ROLES`, geprüft im Code wie `users.kind`; Agenten haben keine Zeilen.
 */
export const projectMembers = sqliteTable(
  "project_members",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role", { enum: PROJECT_ROLES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    // Die Abfrage je Request: die Rollen eines Menschen (`projectRolesOf`).
    index("project_members_user").on(t.userId),
  ],
);

export const assets = sqliteTable(
  "assets",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    type: text("type", { enum: ASSET_TYPES }).notNull(),
    /** true: Typ folgt der Hauptdatei der aktuellen Version; false: vom Nutzer festgelegt. */
    typeAuto: integer("type_auto", { mode: "boolean" }).notNull().default(true),
    /** `candidate_set`: Kandidaten-Set, jede Version ist ein Kandidat (ADR 0006). */
    kind: text("kind", { enum: ASSET_KINDS }).notNull().default("asset"),
    /**
     * Nur bei Kandidaten-Sets: gemeinsame Herkunft aller Kandidaten (z. B. Workflow). Sie geht beim Anlegen in die
     * Herkunft jedes Kandidaten ein; dessen eigene Werte gewinnen.
     */
    sharedProvenance: text("shared_provenance", { mode: "json" }).$type<Record<string, unknown>>(),
    /**
     * Nur bei Kandidaten-Sets: die Entscheidung eines Menschen über das Set (ADR 0020), `picked` (ein Kandidat gilt) oder
     * `none` („Keiner passt“), `NULL` ohne Entscheidung; die übrigen vier gehören dazu und sind dann gesetzt, sonst
     * `NULL`. Der Name stammt vom Ausgang eines Laufs (ADR 0014), dessen `refine` Migration 0028 zu `none` machte.
     */
    setOutcome: text("set_outcome", { enum: SET_DECISIONS }),
    /** Gründe aus `OUTCOME_REASONS`, einmal je Set; leer ist erlaubt (bei `picked` immer). */
    setOutcomeReasons: text("set_outcome_reasons", { mode: "json" }).$type<OutcomeReason[]>(),
    /** Freitext, höchstens `OUTCOME_NOTE_MAX_LENGTH` Zeichen; leer ist erlaubt. */
    setOutcomeNote: text("set_outcome_note"),
    /** Wer entschieden hat; leer, wenn das Admin-Token handelte. */
    setOutcomeBy: text("set_outcome_by").references(() => users.id),
    /** Zeitpunkt der Entscheidung; ein Folge-Set (`provenance.derivedFrom`) muss danach angelegt sein. */
    setOutcomeAt: integer("set_outcome_at", { mode: "timestamp_ms" }),
    /** Nur bei Kandidaten-Sets (ADR 0020): der Favorit des Agenten, ein Kandidat des Sets; leer ohne Favorit. */
    setFavoriteId: text("set_favorite_id").references((): AnySQLiteColumn => versions.id),
    /** Nur bei Kandidaten-Sets: die Wahl, der Kandidat, der gilt (zuerst der Favorit, dann der eines Menschen). */
    setPickId: text("set_pick_id").references((): AnySQLiteColumn => versions.id),
    /** Nur bei Kandidaten-Sets: das Ziel, das normale Asset, in dem die Wahl als Version liegt; danach unveränderlich. */
    setTargetId: text("set_target_id").references((): AnySQLiteColumn => assets.id),
    /**
     * Nur bei Kandidaten-Sets: der zuletzt angelegte Thread „Gewählt: … statt …“, seit ADR 0021 am Kandidaten der Wahl
     * (ältere stehen an der Version der Wahl im Ziel).
     */
    setPickThreadId: text("set_pick_thread_id").references((): AnySQLiteColumn => comments.id),
    /**
     * Nur bei Kandidaten-Sets: Rohmaterial (ADR 0021). Der Agent baut aus einem Kandidaten erst das Asset; Kiste kopiert
     * nie einen Kandidaten ins Ziel, der Agent meldet jede gebaute Version mit `set_built`. Beim Anlegen festgelegt
     * (oder von den Vorgängern geerbt), danach unveränderlich; bei Assets immer false.
     */
    setRaw: integer("set_raw", { mode: "boolean" }).notNull().default(false),
    currentVersionId: text("current_version_id").references((): AnySQLiteColumn => versions.id),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    /**
     * Im Papierkorb seit (ADR 0024); dann ist auch `archived_at` gesetzt. Nach `KISTE_TRASH_DAYS` räumt Kiste es weg.
     */
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    /** Wer es in den Papierkorb legte; leer beim Admin-Token. */
    deletedBy: text("deleted_by").references(() => users.id),
    /** Löschvorschlag (ADR 0024): seit wann, von wem (leer beim Admin-Token) und warum; leer ohne Vorschlag. */
    deletionSuggestedAt: integer("deletion_suggested_at", { mode: "timestamp_ms" }),
    deletionSuggestedBy: text("deletion_suggested_by").references(() => users.id),
    deletionSuggestionReason: text("deletion_suggestion_reason"),
    /** „Gebraucht für“ (ADR 0028): Zweck außerhalb des Spiels, seit wann, von wem (leer beim Admin-Token); leer ohne. */
    neededFor: text("needed_for"),
    neededAt: integer("needed_at", { mode: "timestamp_ms" }),
    neededBy: text("needed_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("assets_project_slug").on(t.projectId, t.slug),
    index("assets_created").on(t.createdAt),
    index("assets_updated").on(t.updatedAt),
    index("assets_type").on(t.type),
    // Der Papierkorb und das Aufräumen nach Frist lesen nur die wenigen gelöschten.
    index("assets_deleted").on(t.deletedAt).where(sql`${t.deletedAt} IS NOT NULL`),
    // Offene Verwerfungen: Ist die verworfene Version noch die aktuelle ihres Assets? (#51)
    index("assets_current_version").on(t.currentVersionId),
    // Entschiedene Sets: Feedback und Eingang finden die wenigen Sets mit Entscheidung, ohne alle Assets zu lesen.
    index("assets_set_outcome").on(t.setOutcomeAt).where(sql`${t.setOutcome} IS NOT NULL`),
    // Überholte Sets (ADR 0020): Der Eingang sucht je wartendem Set ein später angelegtes mit demselben Ziel.
    index("assets_set_target")
      .on(t.setTargetId, t.createdAt)
      .where(sql`${t.setTargetId} IS NOT NULL`),
  ],
);

export const versions = sqliteTable(
  "versions",
  {
    id: text("id").primaryKey(),
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id),
    number: integer("number").notNull(),
    note: text("note").notNull().default(""),
    status: text("status", { enum: VERSION_STATUSES }).notNull().default("draft"),
    metadata: text("metadata", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    provenance: text("provenance", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    /**
     * Prompt für den Volltextindex, abgeleitet aus `metadata.auto.generator.prompt` und `provenance.prompt`
     * (`searchPromptOf`): Der Index liest ihn, statt die Metadaten samt `auto.raw` (bei ComfyUI der ganze Workflow) zu
     * parsen, und ein Set prüft damit billig, ob ein Kandidat einen neuen Prompt bringt.
     */
    searchPrompt: text("search_prompt").notNull().default(""),
    createdBy: text("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("versions_asset_number").on(t.assetId, t.number),
    // Offenes Feedback (#51): eigene Versionen eines Akteurs, mit dem Status gleich die verworfenen.
    index("versions_created_by").on(t.createdBy, t.status),
    // Hat ein anderer Kandidat des Sets denselben Prompt? (`setPromptsChanged`), ohne die Zeilen zu lesen.
    index("versions_asset_prompt").on(t.assetId, t.searchPrompt),
  ],
);

export const blobs = sqliteTable("blobs", {
  sha256: text("sha256").primaryKey(),
  size: integer("size").notNull(),
  mime: text("mime").notNull(),
  createdAt: createdAt(),
});

export const versionFiles = sqliteTable(
  "version_files",
  {
    versionId: text("version_id")
      .notNull()
      .references(() => versions.id),
    path: text("path").notNull(),
    blobSha256: text("blob_sha256")
      .notNull()
      .references(() => blobs.sha256),
    role: text("role", { enum: ["main", "extra"] }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.versionId, t.path] }),
    index("version_files_blob").on(t.blobSha256),
  ],
);

export const renditions = sqliteTable(
  "renditions",
  {
    versionId: text("version_id")
      .notNull()
      .references(() => versions.id),
    kind: text("kind").notNull(),
    blobSha256: text("blob_sha256")
      .notNull()
      .references(() => blobs.sha256),
    source: text("source", { enum: ["generated", "uploaded"] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.versionId, t.kind] }),
    index("renditions_blob").on(t.blobSha256),
  ],
);

export const tags = sqliteTable("tags", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
});

export const assetTags = sqliteTable(
  "asset_tags",
  {
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id),
  },
  (t) => [primaryKey({ columns: [t.assetId, t.tagId] }), index("asset_tags_tag").on(t.tagId)],
);

/** Einzelwerte des Servers, z. B. der Hash des automatisch erzeugten Admin-Tokens. */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

/** Hintergrund-Jobs (F-80), z. B. Thumbnails. `ref` verweist auf das betroffene Objekt, meist eine Version. */
export const jobs = sqliteTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    ref: text("ref"),
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    status: text("status", { enum: ["pending", "running", "done", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    runAfter: integer("run_after", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    lockedUntil: integer("locked_until", { mode: "timestamp_ms" }),
    /** Technische Meldung des letzten Fehlers, für Logs; ältere Zeilen haben nur sie, auf Deutsch. */
    error: text("error"),
    /** Der letzte Fehler als Code mit Parametern (`JOB_ERROR_CODES`, ADR 0011); die Web-UI übersetzt ihn. */
    errorCode: text("error_code"),
    errorParams: text("error_params", { mode: "json" }).$type<Record<string, string | number>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("jobs_due").on(t.status, t.runAfter), index("jobs_ref").on(t.ref, t.type)],
);

/**
 * Kommentare an Versionen (F-50, F-51). Antworten hängen an einem Wurzelkommentar (eine Ebene) und haben
 * keinen eigenen Zustand (`state` leer). Autor und `resolved_by` sind leer, wenn das Admin-Token handelt.
 */
export const comments = sqliteTable(
  "comments",
  {
    id: text("id").primaryKey(),
    /** Denormalisiert aus der Version, damit Listen und Zähler je Asset ohne Join auskommen. */
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id),
    versionId: text("version_id")
      .notNull()
      .references(() => versions.id),
    parentId: text("parent_id").references((): AnySQLiteColumn => comments.id),
    authorId: text("author_id").references(() => users.id),
    /** Markdown, höchstens `COMMENT_MAX_LENGTH` Zeichen. */
    body: text("body").notNull(),
    /**
     * Ort an der Version (F-53, ADR 0013), JSON nach `AnchorSchema`; leer: ohne Ort, so alle älteren Kommentare. Nur
     * Wurzelkommentare tragen einen, und er ändert sich nicht mehr.
     */
    anchor: text("anchor", { mode: "json" }).$type<Anchor>(),
    state: text("state", { enum: COMMENT_STATES }),
    resolvedBy: text("resolved_by").references(() => users.id),
    resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
    /** Version, die den Kommentar behebt; gehört zum selben Asset. */
    resolvedInVersionId: text("resolved_in_version_id").references(() => versions.id),
    /**
     * Letztes Wiederöffnen (nur Wurzelkommentare); zählt im offenen Feedback als Änderung des Threads (#51), außer für
     * den, der wieder geöffnet hat.
     */
    reopenedAt: integer("reopened_at", { mode: "timestamp_ms" }),
    /** Wer zuletzt wieder geöffnet hat; leer beim Admin-Token und bei älteren Zeilen (unbekannt, #185). */
    reopenedBy: text("reopened_by").references(() => users.id),
    createdAt: createdAt(),
    /** Letzte Änderung des Texts; leer, solange er unverändert ist. */
    editedAt: integer("edited_at", { mode: "timestamp_ms" }),
    /** Wer den Text zuletzt geändert hat; leer beim Admin-Token und bei älteren Zeilen (unbekannt, #185). */
    editedBy: text("edited_by").references(() => users.id),
  },
  (t) => [
    index("comments_asset").on(t.assetId, t.createdAt),
    index("comments_open").on(t.state, t.assetId),
    index("comments_parent").on(t.parentId),
  ],
);

/**
 * Verlauf der Statuswechsel einer Version (F-52): jeder Wechsel zu einem anderen Status mit Akteur, Zeitpunkt und
 * optionaler Begründung. Der Akteur ist leer, wenn das Admin-Token handelt. `from`/`to` heißen in SQL
 * `from_status`/`to_status`, weil `from` und `to` Schlüsselwörter sind.
 */
export const statusChanges = sqliteTable(
  "status_changes",
  {
    id: text("id").primaryKey(),
    versionId: text("version_id")
      .notNull()
      .references(() => versions.id),
    /** Denormalisiert aus der Version, damit der Verlauf eines Assets ohne Join auskommt. */
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id),
    from: text("from_status", { enum: VERSION_STATUSES }).notNull(),
    to: text("to_status", { enum: VERSION_STATUSES }).notNull(),
    /** Höchstens `STATUS_REASON_MAX_LENGTH` Zeichen; leer, wenn keine angegeben wurde. */
    reason: text("reason"),
    actorId: text("actor_id").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("status_changes_version").on(t.versionId, t.createdAt),
    index("status_changes_asset").on(t.assetId, t.createdAt),
  ],
);

/**
 * Welche Version der Verbraucher eines Projekts (das Spiel) benutzt (F-15, ADR 0023): je Pfad in `kiste.json` eine
 * Zeile, solange er gemeldet wird. `until` leer heißt „im Spiel“; fällt der Pfad aus der Liste oder zeigt er auf eine
 * andere Version, bekommt die Zeile `until`, und eine neue beginnt. `modified`: Die Datei im Repo weicht von der Version ab.
 */
export const usage = sqliteTable(
  "usage",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    /** Denormalisiert aus der Version: Zustand je Asset ohne Join. */
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id),
    versionId: text("version_id")
      .notNull()
      .references(() => versions.id),
    path: text("path").notNull(),
    /** Der Verbraucher, dessen Liste die Zeile gehört (ADR 0026); Zeilen von vor ADR 0026 heißen `default`. */
    consumer: text("consumer").notNull().default("default"),
    modified: integer("modified", { mode: "boolean" }).notNull().default(false),
    since: integer("since", { mode: "timestamp_ms" }).notNull(),
    until: integer("until", { mode: "timestamp_ms" }),
  },
  (t) => [
    // Ein Pfad zeigt je Verbraucher zur Zeit auf höchstens eine Version.
    uniqueIndex("usage_open_path")
      .on(t.projectId, t.consumer, t.path)
      .where(sql`${t.until} IS NULL`),
    index("usage_asset").on(t.assetId, t.until),
  ],
);

/**
 * Der letzte Durchgang eines Menschen durch ein Projekt (ADR 0025, „Neu heißt: seit deinem letzten Durchgang“): eine Zeile
 * je Mensch und Projekt. Ein Asset, das sich nach `seen_at` geändert hat und nicht beurteilt ist, ist für ihn „neu“; ohne
 * Zeile ist alles nicht Beurteilte neu. `seen_at` geht nie rückwärts (`setProjectSeen`).
 */
export const projectSeen = sqliteTable(
  "project_seen",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    seenAt: integer("seen_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.projectId] })],
);

/**
 * Kandidaten eines Kandidaten-Sets (F-20–F-22, ADR 0006): je Version eines Sets genau eine Zeile, nach dem Behalten mit
 * der daraus entstandenen Version eines eigenen Assets und, seit er Favorit oder Wahl war, mit seiner Version im Ziel des
 * Sets (ADR 0020); in einem Rohmaterial-Set (ADR 0021) erst, seit der Agent sie mit `set_built` meldete.
 */
export const candidates = sqliteTable(
  "candidates",
  {
    versionId: text("version_id")
      .primaryKey()
      .references(() => versions.id),
    /**
     * „Behalten als“ (ADR 0020): die erste Version des eigenen Assets, das beim Behalten (`POST …/promote`, `new-asset`)
     * entstand. Ältere Übernahmen in ein anderes Asset als das Ziel stehen ebenfalls hier.
     */
    promotedVersionId: text("promoted_version_id").references(() => versions.id),
    /** Zeitpunkt des Behaltens, zugleich `created_at` der entstandenen Version. */
    promotedAt: integer("promoted_at", { mode: "timestamp_ms" }),
    /** Wer behalten hat; leer beim Admin-Token und bei älteren Zeilen (unbekannt, #185). */
    promotedBy: text("promoted_by").references(() => users.id),
    /**
     * Die Version des Kandidaten im Ziel seines Sets (ADR 0020): seit er zum ersten Mal Favorit oder Wahl war; wird er es
     * wieder, wird diese Version wieder aktuell, statt dass eine zweite entsteht. In Rohmaterial-Sets (ADR 0021) setzt sie
     * nur der Agent mit `set_built`; meldet er dieselbe Version für einen anderen Kandidaten desselben Sets, wechselt sie
     * dorthin.
     */
    targetVersionId: text("target_version_id").references(() => versions.id),
  },
  (t) => [
    // Eine Version gehört höchstens einem Kandidaten (ADR 0021); `set_built` prüft das vorher (`version_taken`).
    uniqueIndex("candidates_target_version")
      .on(t.targetVersionId)
      .where(sql`${t.targetVersionId} IS NOT NULL`),
  ],
);

/** Aufgelöste @Erwähnungen eines Kommentars; unbekannte Handles bleiben nur Text. */
export const commentMentions = sqliteTable(
  "comment_mentions",
  {
    commentId: text("comment_id")
      .notNull()
      .references(() => comments.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    primaryKey({ columns: [t.commentId, t.userId] }),
    index("comment_mentions_user").on(t.userId),
  ],
);

/**
 * Stabile Ganzzahl je Asset als `rowid` im Volltextindex `asset_fts` (FTS5, siehe Migration 0005).
 * So bleiben Index-Updates auch bei vielen Assets O(log n).
 */
export const searchDocs = sqliteTable("search_docs", {
  id: integer("id").primaryKey(),
  assetId: text("asset_id")
    .notNull()
    .unique()
    .references(() => assets.id),
});

/**
 * Upload-Absichten (F-61, ADR 0009): Was aus der Datei wird, die einmal ohne Anmeldung über eine vorsignierte URL
 * kommt. Sie ist die Hauptdatei einer neuen Version mit `path`, Notiz, Metadaten, Herkunft und mitgelieferten
 * Renditions (schon hochgeladene Blobs). Aussteller sind die Art der Anmeldung (`issuer_kind`), der Benutzer (leer beim
 * Admin-Token) und das Token, mit dem er die Absicht anlegte (leer bei Session und Admin-Token); beim Einlösen zählen
 * ihre Rechte von dann, und passen die drei nicht zusammen, gilt die Absicht nicht. `used_at` setzt das Einlösen, das
 * die Version anlegt, und in derselben Transaktion `version_id`: So erfährt, wer die Antwort auf den Upload verlor, bei
 * einem zweiten `PUT` (`url_used`), welche Version entstand (#56).
 */
export const uploadIntents = sqliteTable("upload_intents", {
  id: text("id").primaryKey(),
  target: text("target", { mode: "json" }).$type<UploadTarget>().notNull(),
  path: text("path").notNull(),
  /** Leer: Content-Type des Uploads, sonst `application/octet-stream`. */
  mime: text("mime"),
  note: text("note").notNull().default(""),
  metadata: text("metadata", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
  provenance: text("provenance", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
  renditions: text("renditions", { mode: "json" })
    .$type<{ kind: string; sha256: string }[]>()
    .notNull(),
  issuerKind: text("issuer_kind", { enum: ISSUER_KINDS }).notNull(),
  issuedBy: text("issued_by").references(() => users.id),
  tokenId: text("token_id").references(() => apiTokens.id),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  usedAt: integer("used_at", { mode: "timestamp_ms" }),
  /** Die angelegte Version bzw. der Kandidat; leer, solange unbenutzt, und bei Absichten, die vor #56 benutzt wurden. */
  versionId: text("version_id").references(() => versions.id),
  createdAt: createdAt(),
});

/**
 * Antworten zu `Idempotency-Key` (ADR 0011): je Akteur, Route und Schlüssel höchstens eine Zeile. Solange die erste
 * Anfrage läuft, fehlt die Antwort (`response_status` leer) und `claim` ist die Kennung dieses Laufs; danach steht hier
 * die Antwort der erfolgreichen Anfrage, 24 Stunden lang. Gescheiterte Anfragen hinterlassen keine Zeile. Die Antwort
 * enthält keine Geheimnisse: Vorsignierte URLs leitet die Route bei einer Wiederholung neu ab.
 */
export const idempotencyKeys = sqliteTable(
  "idempotency_keys",
  {
    /** `admin`, `user:<id>` (Session) oder `token:<Benutzer>:<Token>`. */
    actor: text("actor").notNull(),
    /** Methode und registrierter Pfad der Route, wie in der Scope-Tabelle. */
    route: text("route").notNull(),
    key: text("key").notNull(),
    claim: text("claim").notNull(),
    /** SHA-256 über Methode, Pfad und Body der ersten Anfrage; gesetzt mit der Antwort. */
    fingerprint: text("fingerprint"),
    responseStatus: integer("response_status"),
    responseBody: text("response_body", { mode: "json" }).$type<unknown>(),
    /** Ablauf der Antwort, bei einer laufenden Anfrage ihrer Belegung. */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.actor, t.route, t.key] }),
    index("idempotency_keys_expires").on(t.expiresAt),
  ],
);

/**
 * Audit-Log (F-75, ADR 0018): nur anhängend, eine Zeile je Änderung bzw. je verdichtetem Zugriff. Absichtlich ohne
 * Fremdschlüssel, auch nicht auf `users`: Das Protokoll überlebt das Löschen seiner Ziele (F-94) und hält Handle, Präfix
 * und Referenz so fest, wie sie damals waren. Geschrieben und gelesen wird nur in `db/audit.ts`; keine Fachlogik liest
 * die Tabelle. `created_at` ist der Zeitstempel der ID, Zeitfilter laufen darum über ID-Grenzen (kein Index auf
 * `created_at`).
 */
export const auditEvents = sqliteTable(
  "audit_events",
  {
    id: text("id").primaryKey(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    /** Code aus `AUDIT_ACTIONS`. */
    action: text("action").notNull(),
    auth: text("auth", { enum: AUDIT_AUTH }).notNull(),
    /** Benutzer und Handle zum Zeitpunkt; leer bei `admin` und `system` (das Handle auch, wenn es den Benutzer nicht gab). */
    actorId: text("actor_id"),
    actorHandle: text("actor_handle"),
    /** Bei `auth = token`: das Token und sein Präfix zum Zeitpunkt. */
    tokenId: text("token_id"),
    tokenPrefix: text("token_prefix"),
    via: text("via", { enum: AUDIT_VIA }).notNull().default("direct"),
    /** Denormalisiert; leer bei Ereignissen ohne Projekt (Konten, Tokens, Sperren). */
    projectId: text("project_id"),
    targetType: text("target_type"),
    targetId: text("target_id"),
    targetRef: text("target_ref"),
    details: text("details", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    requestId: text("request_id"),
    /** Verdichtung, nur Zugriffe: Zahl der Zugriffe im Fenster und Zeitpunkt des letzten. */
    count: integer("count").notNull().default(1),
    lastAt: integer("last_at", { mode: "timestamp_ms" }),
    /** Nur Zugriffe: Schlüssel des Fensters (`recordAccess`). */
    dedupeKey: text("dedupe_key"),
    /** Ablauf nach der Aufbewahrung der Klasse; leer heißt unbegrenzt. */
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("audit_project").on(t.projectId, t.id),
    index("audit_actor").on(t.actorId, t.id),
    index("audit_target").on(t.targetType, t.targetId, t.id),
    index("audit_action").on(t.action, t.id),
    uniqueIndex("audit_dedupe").on(t.dedupeKey).where(sql`${t.dedupeKey} IS NOT NULL`),
    index("audit_expires").on(t.expiresAt).where(sql`${t.expiresAt} IS NOT NULL`),
  ],
);

/**
 * Einmalige Links für Konten (F-71, ADR 0017): Einladung (`invite`) und Passwort-Reset (`reset`, nur mit `user_id`).
 * Gespeichert ist nur der SHA-256 des Tokens. Der Status wird nie gespeichert, sondern aus `used_at`, `revoked_at` und
 * `expires_at` abgeleitet. Absichtlich ohne `is_admin` und `handle`: Ein Link trägt weder Admin-Recht noch einen
 * vorab vergebenen Namen.
 */
export const accountLinks = sqliteTable(
  "account_links",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ACCOUNT_LINK_KINDS }).notNull(),
    tokenSha256: text("token_sha256").notNull().unique(),
    /** Nur `reset`: das Konto. */
    userId: text("user_id").references(() => users.id),
    /** Aussteller; leer beim Admin-Token. */
    createdBy: text("created_by").references(() => users.id),
    /** Für die Admin-Liste; der Empfänger sieht sie nie. */
    note: text("note").notNull().default(""),
    /** Nur `invite`: Vorbelegung des Namens. */
    suggestedName: text("suggested_name"),
    /** Nur `invite`: geprüfte Projekt-IDs mit Rolle. */
    memberships: text("memberships", { mode: "json" })
      .$type<{ projectId: string; role: ProjectRole }[]>()
      .notNull()
      .default([]),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    usedAt: integer("used_at", { mode: "timestamp_ms" }),
    /** `invite`: der neue Benutzer; `reset`: dasselbe Konto. */
    usedBy: text("used_by").references(() => users.id),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("account_links_user").on(t.userId),
    index("account_links_expires").on(t.expiresAt),
    check("account_links_kind_user", sql`(kind = 'reset') = (user_id IS NOT NULL)`),
  ],
);

/**
 * Gast-Links (F-76, ADR 0019): eine ablaufende Fähigkeit auf **eine** eingefrorene Version eines Assets, nur Ansicht.
 * Gespeichert ist nur der SHA-256 des Tokens. Ob ein Link gilt, wird bei jedem Abruf neu abgeleitet (`resolveShareLink`):
 * Nur Widerruf und Ablauf stehen in der Zeile; Rolle des Erstellers und Archivstand werden nie gespeichert.
 * `asset_id` und `version_id` sind echte Fremdschlüssel; ein Board als Ziel wäre später eine weitere nullable Spalte.
 */
export const shareLinks = sqliteTable(
  "share_links",
  {
    id: text("id").primaryKey(),
    tokenSha256: text("token_sha256").notNull().unique(),
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id),
    /** Die eingefrorene Version; gehört zu `asset_id` (die Auflösung prüft es erneut). */
    versionId: text("version_id")
      .notNull()
      .references(() => versions.id),
    /** Privater Zettel des Erstellers, höchstens `SHARE_LINK_LABEL_MAX_LENGTH` Zeichen; geht nie an Gäste. */
    label: text("label").notNull().default(""),
    /** Immer ein Mensch mit Session. */
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    /** Leer nur, wenn das Admin-Token ein Konto deaktivierte und dabei dessen Links widerrief. */
    revokedBy: text("revoked_by").references(() => users.id),
    /** Letzter gültiger Abruf eines Gasts, höchstens einmal pro Minute geschrieben (N-2). */
    lastAccessedAt: integer("last_accessed_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
  },
  (t) => [index("share_links_asset").on(t.assetId, t.createdAt)],
);

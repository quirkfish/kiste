// API-Schemas, die mehrere Routen teilen, und die Eingaben, die die MCP-Werkzeuge mit den Routen teilen (#56).
import { z } from "@hono/zod-openapi";
import {
  ASSET_KINDS,
  ASSET_TYPES,
  type AssetKind as AssetKindValue,
  CAST_MAX_PAGE_SIZE,
  CAST_PAGE_SIZE,
  CAST_STATES,
  COMMENT_MAX_LENGTH,
  COMMENT_STATES,
  FEEDBACK_MAX_PAGE_SIZE,
  FEEDBACK_PAGE_SIZE,
  FEEDBACK_REASONS,
  INBOX_MAX_PAGE_SIZE,
  INBOX_PAGE_SIZE,
  INBOX_REASONS,
  INBOX_SIDES,
  NEEDED_PURPOSE_MAX_LENGTH,
  OUTCOME_NOTE_MAX_LENGTH,
  OUTCOME_REASONS,
  PREVIEW_GLB_KIND,
  PROJECT_COLORS,
  PROJECT_ROLES,
  SEARCH_KINDS,
  SEARCH_MATCHES,
  SEARCH_SORTS,
  SET_DECISIONS,
  SET_PREVIEW_SIZE,
  STATUS_REASON_MAX_LENGTH,
  TOKEN_NAME_MAX_LENGTH,
  TOKEN_SCOPES,
  USAGE_STATES,
  USER_KINDS,
  VERSION_STATUSES,
} from "@kiste/core";
import { AnchorSchema as AnchorShape } from "@kiste/core/anchors";
import type {
  ApiToken,
  Asset,
  AssetRun,
  Candidate,
  CandidateSet,
  Cast,
  CastCount,
  CastEntry,
  Comment,
  FeedbackGroup,
  Inbox,
  InboxEntry,
  ListedUser,
  OpenFeedback,
  SetBuiltResult,
  SetDecision,
  SetDecisionPick,
  StatusChange,
  Version,
} from "@kiste/core/db";
import { ModelOrientationSchema as ModelOrientationShape } from "@kiste/core/model-orientation-schema";
import { SpriteSheetSchema as SpriteSheetShape } from "@kiste/core/spritesheet-schema";
import { AssetArchive, Description, Name, Slug } from "./openapi.ts";

export const AssetType = z.enum(ASSET_TYPES).openapi("AssetType");
export const AssetKind = z.enum(ASSET_KINDS).openapi("AssetKind", {
  description:
    "`asset`: normales Asset; `candidate_set`: Kandidaten-Set, dessen Versionen die Kandidaten sind",
});
export const VersionStatus = z.enum(VERSION_STATUSES).openapi("VersionStatus");
export const CommentState = z.enum(COMMENT_STATES).openapi("CommentState");
export const SetDecisionKind = z.enum(SET_DECISIONS).openapi("SetDecisionKind", {
  description:
    "Entscheidung eines Menschen über ein Set (ADR 0020): `picked` („Passt“ oder „Nehmen“: ein Kandidat gilt) oder `none` („Keiner passt“)",
});
export const OutcomeReason = z.enum(OUTCOME_REASONS).openapi("OutcomeReason", {
  description:
    "Grund einer Entscheidung „Keiner passt“, eine feste Liste: `proportions` (Proportionen), `style` (Stil), `detail` (Detailgrad), `prompt` (Prompt missverstanden), `technical` (Technik)",
});

/**
 * Benanntes Schema oder `null`. `.nullable()` an einem benannten Schema machte die Komponente selbst nullable
 * (zod-to-openapi übernimmt den Namen in die Hülle), daher als Union mit `null`.
 */
export const orNull = <T extends z.ZodType>(schema: T, description: string) =>
  z.union([schema, z.null()]).openapi({ description });

/** Kurzform eines Benutzers: Ersteller einer Version, Autor eines Kommentars, @-Vervollständigung. */
export const UserRef = z
  .object({
    id: z.string(),
    handle: z.string().openapi({ example: "rainer" }),
    name: z.string(),
    kind: z.enum(USER_KINDS).openapi({ description: "Mensch oder Agent" }),
  })
  .openapi("UserRef");

/** Ein Benutzer in `GET /users`: bei Agenten mit ihrer letzten Aktivität. */
export const UserListItem = UserRef.extend({
  lastActiveAt: z.string().nullable().optional().openapi({
    description:
      "Nur bei Agenten und nur für globale Admins (Admin-Session, Admin-Token): jüngste Nutzung eines ihrer Tokens (F-73), `null` ohne Nutzung; sonst fehlt das Feld (es ist nicht `null`)",
  }),
}).openapi("UserListItem");

export const toUserListItemDto = ({
  lastActiveAt,
  ...user
}: ListedUser): z.infer<typeof UserListItem> =>
  lastActiveAt === undefined
    ? user
    : { ...user, lastActiveAt: lastActiveAt?.toISOString() ?? null };

/** Absolute Adresse in der Web-UI; `publicUrl` ist `KISTE_PUBLIC_URL`. */
export const webUrl = (publicUrl: string, path: string) =>
  `${publicUrl.replace(/\/+$/, "")}${path}`;
const assetPath = (projectSlug: string, slug: string) =>
  `/p/${encodeURIComponent(projectSlug)}/a/${encodeURIComponent(slug)}`;
const setPath = (projectSlug: string, slug: string) =>
  `/p/${encodeURIComponent(projectSlug)}/sets/${encodeURIComponent(slug)}`;

/**
 * Asset bzw. Kandidaten-Set in der Web-UI, mit `version` die Version (`?v=`) bzw. den Kandidaten im Kontaktabzug
 * (`?c=`); absolut über `publicUrl` (`KISTE_PUBLIC_URL`).
 */
export function assetWebUrl(
  publicUrl: string,
  asset: { kind: AssetKindValue; projectSlug: string; slug: string },
  version?: number,
) {
  const isSet = asset.kind === "candidate_set";
  const page = isSet
    ? setPath(asset.projectSlug, asset.slug)
    : assetPath(asset.projectSlug, asset.slug);
  return webUrl(
    publicUrl,
    version === undefined ? page : `${page}?${isSet ? "c" : "v"}=${version}`,
  );
}

export const AssetSchema = z
  .object({
    id: z.string(),
    ref: z
      .string()
      .openapi({ description: "Stabile Referenz `projekt/asset`", example: "space-boys/anker" }),
    projectId: z.string(),
    projectSlug: Slug,
    slug: Slug,
    name: z.string(),
    description: z.string(),
    kind: AssetKind,
    type: AssetType,
    typeAuto: z
      .boolean()
      .openapi({ description: "Typ folgt der Hauptdatei der aktuellen Version" }),
    tags: z.array(z.string()).openapi({ example: ["stil/lowpoly", "schiff"] }),
    status: VersionStatus.nullable().openapi({ description: "Status der aktuellen Version" }),
    currentVersion: z.number().int().nullable(),
    openComments: z
      .number()
      .int()
      .openapi({ description: "Anzahl offener Wurzelkommentare über alle Versionen" }),
    usage: z
      .object({
        state: z.enum(USAGE_STATES),
        versions: z.array(z.number().int()),
        modified: z.boolean(),
      })
      .openapi("AssetUsage", {
        description:
          "„Im Spiel“ (ADR 0023): `in_game` mit den Versionen im Spiel, `left_game` (war es, ist es nicht mehr) oder `never`; `modified`: eine Datei im Spiel weicht von ihrer Version ab. Stand des letzten `kiste sync`.",
      }),
    archivedAt: z.string().nullable(),
    deletedAt: z
      .string()
      .nullable()
      .openapi({ description: "Im Papierkorb seit (ADR 0024); `null`: nicht im Papierkorb" }),
    deletionSuggestion: z
      .object({
        at: z.string(),
        by: orNull(UserRef, "`null` beim Admin-Token"),
        reason: z.string(),
      })
      .nullable()
      .openapi({ description: "Löschvorschlag (ADR 0024); `by` `null` beim Admin-Token" }),
    needed: z
      .object({
        purpose: z.string(),
        at: z.string(),
        by: orNull(UserRef, "`null` beim Admin-Token"),
      })
      .nullable()
      .openapi({
        description:
          "„Gebraucht für“ (ADR 0028): ein Zweck außerhalb des Spiels (z. B. `itch`, `website`); schützt vor dem Papierkorb",
      }),
    createdAt: z.string(),
    updatedAt: z.string(),
    url: z.string().openapi({
      description:
        "Asset bzw. Kontaktabzug des Kandidaten-Sets in der Web-UI (über `KISTE_PUBLIC_URL`)",
      example: "https://kiste.example.org/p/space-boys/a/anker",
    }),
  })
  .openapi("Asset");

/**
 * Tags eines Assets: höchstens 100 zu je 100 Zeichen, bei `PUT /assets/{id}/tags` und beim Anlegen gleich. Normalisiert
 * und geprüft wird im Kern (`normalizeTag`); ein ungültiger Tag ergibt 422 `invalid`.
 */
export const TagNames = z.array(z.string().max(100)).max(100);

export const AssetCreate = z
  .object({
    project: z.string().openapi({ description: "ID oder Slug des Projekts" }),
    name: Name,
    slug: Slug.optional(),
    description: Description.optional(),
    type: AssetType.optional().openapi({ description: "Ohne Angabe folgt der Typ der Hauptdatei" }),
    tags: TagNames.optional().openapi({
      description:
        "Tags, hierarchisch per `/` und kleingeschrieben wie bei `PUT /assets/{id}/tags`; sie entstehen mit dem Asset, ein ungültiger Tag (422 `invalid`) lässt das Anlegen scheitern",
      example: ["stil/rost", "schiff"],
    }),
  })
  .strict()
  .openapi("AssetCreate");

export const toAssetDto = (a: Asset, publicUrl: string): z.infer<typeof AssetSchema> => ({
  id: a.id,
  ref: `${a.projectSlug}/${a.slug}`,
  projectId: a.projectId,
  projectSlug: a.projectSlug,
  slug: a.slug,
  name: a.name,
  description: a.description,
  kind: a.kind,
  type: a.type,
  typeAuto: a.typeAuto,
  tags: a.tags,
  status: a.status,
  currentVersion: a.currentVersion,
  openComments: a.openComments,
  usage: a.usage,
  archivedAt: a.archivedAt?.toISOString() ?? null,
  deletedAt: a.deletedAt?.toISOString() ?? null,
  deletionSuggestion: a.deletionSuggestion && {
    ...a.deletionSuggestion,
    at: a.deletionSuggestion.at.toISOString(),
  },
  needed: a.needed && { ...a.needed, at: a.needed.at.toISOString() },
  createdAt: a.createdAt.toISOString(),
  updatedAt: a.updatedAt.toISOString(),
  url: assetWebUrl(publicUrl, a),
});

export const Json = z.record(z.string(), z.unknown());

/**
 * Hinweis oder Fehler als Code mit Parametern (ADR 0011), etwa in `metadata.auto.warnings` und `RenditionList.error`;
 * die Web-UI übersetzt ihn. Codes: `METADATA_WARNING_CODES` und `JOB_ERROR_CODES` in `@kiste/core`.
 */
export const NoticeSchema = z
  .object({
    code: z.string().openapi({ example: "job_timeout" }),
    params: z
      .record(z.string(), z.union([z.string(), z.number()]))
      .optional()
      .openapi({ example: { seconds: 120 } }),
  })
  .openapi("Notice");

export const VersionFileInput = z
  .object({
    path: z.string().min(1).max(1024).openapi({ example: "rumpf.glb" }),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    role: z.enum(["main", "extra"]),
  })
  .openapi("VersionFileInput");

export const RenditionInput = z
  .object({
    kind: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      .openapi({
        example: "thumb-256",
        description: `Art der Rendition, frei wählbar. Feste Bedeutung haben \`thumb-256\` und \`thumb-1024\` (Thumbnails; fehlen sie, erzeugt der Server sie aus Bildern) sowie \`${PREVIEW_GLB_KIND}\`: die 3D-Vorschau der Version als \`.glb\`, z. B. zu einer \`.blend\`-Hauptdatei. Der 3D-Viewer zeigt sie, wenn die Hauptdatei selbst kein glTF ist, und der Metadaten-Job liest dann Dreiecke und Bounding Box aus ihr (\`metadata.auto.model.source\` ist \`${PREVIEW_GLB_KIND}\`).`,
      }),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .openapi("RenditionInput");

export const RenditionSchema = RenditionInput.extend({
  source: z.enum(["generated", "uploaded"]),
  size: z.number().int(),
  mime: z.string(),
}).openapi("Rendition");

/**
 * Raster eines Sprite-Sheets (`metadata.spritesheet`); die Form bestimmt `@kiste/core/spritesheet-schema`. Lazy wie `AnchorSchema`:
 * Das Schema des Kerns entsteht, bevor `@hono/zod-openapi` Zod um `.openapi` erweitert.
 */
export const SpriteSheetSchema = z
  .lazy(() => SpriteSheetShape)
  .openapi("SpriteSheet", {
    description:
      "Raster eines Sprite-Sheets (eine Animation als Raster in einem Bild), Konvention für `metadata.spritesheet` von Bild-Versionen und -Kandidaten: `columns` und `rows` je 1–64, `frames` 1 bis `columns`·`rows` (ohne Angabe `columns`·`rows`), `fps` 1–120 (ohne Angabe 24). Die Frames laufen zeilenweise von links oben. Andere Felder sind nicht erlaubt; ein ungültiges Raster ist beim Speichern 422 `invalid`.",
    example: { columns: 8, rows: 8, frames: 60, fps: 24 },
  });

/**
 * Ausrichtung und Einheit eines OBJ/STL (`metadata.model`, #286); die Form bestimmt `@kiste/core/model-orientation-schema`.
 * Lazy wie `SpriteSheetSchema`.
 */
export const ModelOrientationSchema = z
  .lazy(() => ModelOrientationShape)
  .openapi("ModelOrientation", {
    description:
      'Ausrichtung und Einheit eines OBJ- oder STL-Modells, Konvention für `metadata.model`: `up` ist die Achse, die in der Datei nach oben zeigt (`"y"` oder `"z"`, ohne Angabe `"y"`), `unit` die Einheit der Koordinaten (`"mm"`, `"cm"`, `"m"` oder `"in"`, ohne Angabe `"m"`). Der 3D-Viewer dreht und skaliert das Modell danach; glTF hat beides festgelegt (Meter, Y oben), dort gilt es nicht. Andere Felder sind nicht erlaubt; eine ungültige Angabe ist beim Speichern 422 `invalid`.',
    example: { up: "z", unit: "mm" },
  });

export const VersionCreate = z
  .object({
    files: z.array(VersionFileInput).min(1).max(1000),
    renditions: z.array(RenditionInput).max(50).optional().openapi({
      description:
        "Mitgelieferte Renditions (z. B. `thumb-256`, `thumb-1024`, `preview-glb`); diese Arten werden nicht erzeugt",
    }),
    note: Description.optional(),
    metadata: Json.optional(),
    provenance: Json.optional().openapi({ description: "Werkzeug, Prompt, Seed, Quell-Assets, …" }),
  })
  .strict()
  .openapi("VersionCreate");

export const VersionSchema = z
  .object({
    id: z.string(),
    assetId: z.string(),
    number: z.number().int(),
    note: z.string(),
    status: z.enum(VERSION_STATUSES),
    metadata: Json.openapi({
      description:
        "Freie Metadaten und `auto` (automatisch ausgelesen: Bildgröße, KI-Herkunft, Kennzahlen eines 3D-Modells). Ist die Hauptdatei kein glTF (z. B. `.blend`), die Version hat aber die Rendition `preview-glb`, stammen die Kennzahlen (`auto.model`: Dreiecke, Bounding Box in Metern) aus ihr, und `auto.model.source` ist `preview-glb`. `auto.raw`, die unveränderten PNG-Textchunks (bei ComfyUI der ganze Workflow), liefert nur der Abruf einer einzelnen Version (`GET /assets/{id}/versions/{n}`); in Listen (Versionen, Kandidaten) fehlt es, damit sie klein bleiben.",
    }),
    provenance: Json,
    createdBy: z.string().nullable(),
    creator: orNull(
      UserRef,
      "Wer die Version angelegt hat, Mensch oder Agent; `null`, wenn sie ohne Benutzer entstand (Admin-Token)",
    ),
    createdAt: z.string(),
    files: z.array(
      VersionFileInput.extend({ size: z.number().int(), mime: z.string() }).openapi("VersionFile"),
    ),
  })
  .openapi("Version");

export const toVersionDto = (v: Version): z.infer<typeof VersionSchema> => ({
  id: v.id,
  assetId: v.assetId,
  number: v.number,
  note: v.note,
  status: v.status,
  metadata: v.metadata,
  provenance: v.provenance,
  createdBy: v.createdBy,
  creator: v.creator,
  createdAt: v.createdAt.toISOString(),
  files: v.files,
});

// Nicht das benannte `VersionStatus`: Dessen Komponente ist wegen `Asset.status` nullable, ein Status hier nie.
const Status = z.enum(VERSION_STATUSES);

export const StatusUpdate = z
  .object({
    status: Status,
    reason: z
      .string()
      .max(STATUS_REASON_MAX_LENGTH)
      .optional()
      .openapi({
        description: `Begründung, höchstens ${STATUS_REASON_MAX_LENGTH} Zeichen; leer oder nur Leerzeichen gilt als keine`,
      }),
  })
  .strict()
  .openapi("StatusUpdate");

export const StatusChangeSchema = z
  .object({
    id: z.string(),
    assetId: z.string(),
    versionId: z.string(),
    version: z
      .number()
      .int()
      .openapi({ description: "Nummer der Version, deren Status sich änderte" }),
    from: Status,
    to: Status,
    reason: z.string().nullable().openapi({ description: "`null`, wenn keine angegeben wurde" }),
    actor: orNull(UserRef, "Wer den Status gesetzt hat; `null` beim Admin-Token"),
    createdAt: z.string(),
  })
  .openapi("StatusChange");

export const toStatusChangeDto = (c: StatusChange): z.infer<typeof StatusChangeSchema> => ({
  id: c.id,
  assetId: c.assetId,
  versionId: c.versionId,
  version: c.version,
  from: c.from,
  to: c.to,
  reason: c.reason,
  actor: c.actor,
  createdAt: c.createdAt.toISOString(),
});

/**
 * Ort eines Kommentars an der Version (F-53, ADR 0013); die Form bestimmt `@kiste/core/anchors`. Lazy aus zwei Gründen:
 * `Comment` und `FeedbackThread` verweisen so per `$ref` auf die Komponente (zod-to-openapi löste eine benannte Union
 * in der Union mit `null` auf und schriebe sie dreimal aus), und das Schema des Kerns entsteht, bevor `@hono/zod-openapi`
 * Zod um `.openapi` erweitert (Importreihenfolge); erst ein neues Schema hat die Methode.
 */
export const AnchorSchema = z
  .lazy(() => AnchorShape)
  .openapi("Anchor", {
    description:
      "Ort eines Kommentars an seiner Version, nach `kind`: `point` (Bild, Video), `rect` (Bild), `time` (Audio, Video), `lines` (Text, Markdown, JSON), `surface` (3D: `.glb`/`.gltf` oder die Rendition `preview-glb`). Bildwerte sind normiert (0–1, Ursprung links oben), Zeiten Sekunden, Zeilen 1-basiert, Maße Meter. Höchstens 2 KiB als JSON.",
  });

/** Der Ort eines Bildankers in Pixeln (`anchorPixels`). */
export const AnchorPxSchema = z
  .object({
    x: z.number().int().openapi({ description: "Von links" }),
    y: z.number().int().openapi({ description: "Von oben" }),
    w: z.number().int().optional().openapi({ description: "Breite; nur bei `rect`" }),
    h: z.number().int().optional().openapi({ description: "Höhe; nur bei `rect`" }),
  })
  .openapi("AnchorPx", {
    description:
      "Der Ort in Pixeln der Hauptdatei (normierter Wert mal Bildgröße, gerundet): für Agenten, die ins Bild schauen. Ein Punkt am Rand liegt auf dem letzten Pixel.",
  });

export const CommentSchema = z
  .object({
    id: z.string(),
    assetId: z.string(),
    versionId: z.string(),
    version: z.number().int().openapi({ description: "Nummer der kommentierten Version" }),
    parentId: z.string().nullable().openapi({
      description:
        "Wurzelkommentar, auf den dieser antwortet (eine Ebene); `null` bei Wurzelkommentaren",
    }),
    author: orNull(UserRef, "`null`, wenn der Kommentar ohne Benutzer entstand (Admin-Token)"),
    body: z.string().openapi({ description: "Markdown" }),
    anchor: orNull(
      AnchorSchema,
      "Ort an der Version; `null` ohne Ort (Kommentare ohne Anker, Antworten). Ändert sich nicht",
    ),
    anchorPx: orNull(
      AnchorPxSchema,
      "Der Ort in Pixeln; `null`, wenn die Bildgröße der Version nicht bekannt ist oder der Anker kein Bildpunkt oder -rechteck auf der Hauptdatei ist",
    ),
    state: orNull(
      CommentState,
      "Nur Wurzelkommentare sind offen oder erledigt; Antworten haben `null`",
    ),
    mentions: z
      .array(z.string())
      .openapi({ description: "Handles der @erwähnten Benutzer", example: ["rainer"] }),
    resolvedBy: orNull(
      UserRef,
      "Wer erledigt hat; `null` bei offenen Kommentaren und beim Admin-Token",
    ),
    resolvedAt: z.string().nullable(),
    resolvedInVersion: z
      .number()
      .int()
      .nullable()
      .openapi({ description: "Nummer der Version, die den Kommentar behebt" }),
    createdAt: z.string(),
    editedAt: z
      .string()
      .nullable()
      .openapi({ description: "Letzte Änderung des Texts; `null`, solange unverändert" }),
    editedBy: orNull(
      UserRef,
      "Wer den Text zuletzt geändert hat (auch ein Admin bei einem fremden Kommentar); `null`, solange unverändert, beim Admin-Token und bei älteren Bearbeitungen ohne Urheber (`editedAt` unterscheidet)",
    ),
  })
  .openapi("Comment");

export const toCommentDto = (c: Comment): z.infer<typeof CommentSchema> => ({
  id: c.id,
  assetId: c.assetId,
  versionId: c.versionId,
  version: c.version,
  parentId: c.parentId,
  author: c.author,
  body: c.body,
  anchor: c.anchor,
  anchorPx: c.anchorPx,
  state: c.state,
  mentions: c.mentions,
  resolvedBy: c.resolvedBy,
  resolvedAt: c.resolvedAt?.toISOString() ?? null,
  resolvedInVersion: c.resolvedInVersion,
  createdAt: c.createdAt.toISOString(),
  editedAt: c.editedAt?.toISOString() ?? null,
  editedBy: c.editedBy,
});

export const CandidateCountsSchema = z.object({
  total: z.number().int().openapi({ description: "Anzahl der Kandidaten" }),
  kept: z.number().int().openapi({
    description:
      "Davon als eigenes Asset behalten (`POST /candidate-sets/{id}/promote`, `Candidate.promoted`). Die Wahl liegt im Ziel und lässt sich nicht behalten; sie zählt nur mit, wenn sie schon vorher behalten war",
  }),
});

/** Absoluter Link auf die Version `version` eines Assets in der Web-UI. */
const versionWebUrl = (
  publicUrl: string,
  asset: { projectSlug: string; slug: string },
  version: number,
) => assetWebUrl(publicUrl, { kind: "asset", ...asset }, version);

const SetPickSchema = z
  .object({
    number: z
      .number()
      .int()
      .openapi({ description: "Nummer des Kandidaten im Set; immer gesetzt" }),
    ref: z.string().nullable().openapi({
      description:
        "Das Ziel als `projekt/asset`; `null`: Das Set hat noch kein Ziel (eine nicht gebaute Wahl in einem Rohmaterial-Set, ADR 0021)",
      example: "space-boys/anker",
    }),
    version: z.number().int().nullable().openapi({
      description:
        "Nummer der Version der Wahl im Ziel; `null`: noch nicht gebaut (Rohmaterial-Set, ADR 0021). Der Agent baut sie und meldet sie mit `PUT /candidate-sets/{id}/built`",
    }),
    url: z.string().nullable().openapi({
      description: "Diese Version in der Web-UI; `null` wie `version`",
    }),
  })
  .openapi("SetPick");

/** Link auf die Version der Wahl im Ziel; `null`, solange sie nicht gebaut ist oder das Set kein Ziel hat. */
const pickUrl = (publicUrl: string, pick: SetDecisionPick) =>
  pick.version === null || pick.projectSlug === null || pick.slug === null
    ? null
    : versionWebUrl(publicUrl, { projectSlug: pick.projectSlug, slug: pick.slug }, pick.version);

/** Die Entscheidung eines Menschen (ADR 0020), wie Set und Feedback sie tragen. */
export const SetDecisionSchema = z
  .object({
    kind: SetDecisionKind,
    pick: orNull(
      SetPickSchema,
      "Die Wahl mit ihrer Version im Ziel, bei `none` die verworfene; in einem Rohmaterial-Set auch ohne Version (`version: null`, noch nicht gebaut) oder ohne Ziel (`ref: null`). `null` ohne Wahl (oder wenn das Ziel heute in einem anderen Projekt liegt)",
    ),
    favorite: z.number().int().nullable().openapi({
      description: "Nummer des Favoriten des Agenten; `null` ohne Favorit",
    }),
    reasons: z.array(OutcomeReason).openapi({
      description:
        "Nur bei `none`: in der Reihenfolge der Liste, jeder Grund einmal; leer ist möglich",
    }),
    note: z.string().openapi({
      description: `Nur bei \`none\`: Freitext, höchstens ${OUTCOME_NOTE_MAX_LENGTH} Zeichen; leer ist möglich`,
    }),
    by: orNull(UserRef, "Wer entschieden hat; `null` beim Admin-Token"),
    at: z.string().openapi({
      description:
        "Zeitpunkt der Entscheidung; bei `none` muss ein Folge-Set (`provenance.derivedFrom`) danach angelegt sein, um sie zu beenden",
    }),
  })
  .openapi("SetDecision");

export const toSetDecisionDto = (
  d: SetDecision,
  publicUrl: string,
): z.infer<typeof SetDecisionSchema> => ({
  kind: d.kind,
  pick: d.pick && {
    number: d.pick.number,
    ref: d.pick.ref,
    version: d.pick.version,
    url: pickUrl(publicUrl, d.pick),
  },
  favorite: d.favorite,
  reasons: d.reasons,
  note: d.note,
  by: d.by,
  at: d.at.toISOString(),
});

const SetTargetSchema = z
  .object({
    id: z.string().openapi({ description: "ID des Ziel-Assets" }),
    ref: z.string().openapi({ description: "`projekt/asset`", example: "space-boys/anker" }),
    name: z.string(),
    version: z.number().int().nullable().openapi({
      description:
        "Nummer der Version der Wahl im Ziel (nach `PUT …/favorite` die neue aktuelle); `null` ohne Wahl oder solange die Wahl eines Rohmaterial-Sets nicht gebaut ist (ADR 0021)",
    }),
    currentVersion: z.number().int().nullable().openapi({
      description:
        "Nummer der aktuellen Version des Ziels; `null`, wenn es keine Version hat. Weicht sie von `version` ab, hat eine neuere Version die Wahl verdrängt (ein späterer Upload oder ein anderer Lauf); „Nehmen“ (`PUT …/decision` mit `makeCurrent: true`) macht die Wahl wieder aktuell",
    }),
    url: z.string().openapi({
      description: "Das Ziel in der Web-UI, mit `version` diese Version (`?v=`)",
    }),
  })
  .openapi("SetTarget");

const DerivedFromSchema = z
  .object({
    assetId: z.string().openapi({ description: "ID des Sets, aus dem dieses hervorging" }),
    ref: z.string().openapi({
      description: "Heutige Referenz `projekt/set` jenes Sets",
      example: "space-boys/anker-lauf",
    }),
    number: z.number().int().openapi({ description: "Nummer des Kandidaten in jenem Set" }),
    name: z.string().openapi({ description: "Heutiger Name jenes Sets" }),
    url: z.string().openapi({ description: "Der Kandidat im Kontaktabzug der Web-UI (`?c=`)" }),
  })
  .openapi("DerivedFrom");

export const CandidateSetSchema = AssetSchema.extend({
  provenance: Json.openapi({
    description:
      "Gemeinsame Herkunft aller Kandidaten (z. B. Werkzeug, Workflow); geht beim Anlegen in jeden Kandidaten ein. `provenance.derivedFrom` enthält nur die Verweise, deren Set in `derivedFrom` steht (ein Vorgänger in einem anderen Projekt fehlt auch hier); alle anderen Schlüssel kommen unverändert",
  }),
  counts: CandidateCountsSchema.openapi({
    description: "Anzahl der Kandidaten und der behaltenen; die Wahl steht in `pick`",
  }),
  creator: orNull(
    UserRef,
    "Wer das Set angelegt hat. Ein Set hat keinen eigenen Ersteller, es ist der des ersten Kandidaten (danach filtert auch `creator` der Suche); `null` ohne Kandidaten oder wenn dieser ohne Benutzer entstand (Admin-Token)",
  ),
  previewSha256s: z
    .array(z.string())
    .max(SET_PREVIEW_SIZE)
    .openapi({
      description: `SHA-256 der Rendition \`thumb-256\` (Download über /blobs/{sha256}) der ersten Kandidaten, die eins haben, höchstens ${SET_PREVIEW_SIZE}, nach Nummer: die Vorschau einer Karte in der Liste, ohne dass sie die Kandidaten laden muss`,
    }),
  previewPending: z.boolean().openapi({
    description:
      "Die Vorschau kann sich noch ändern: Ein Thumbnail-Job eines Kandidaten wartet oder läuft, der in sie gehört (vor ihrem letzten Bild oder, solange sie nicht voll ist, irgendeiner). Kandidaten ohne Thumbnail (3D-Modelle, Audio) halten sie nicht offen; wer die Liste nachlädt, bis die Vorschau fertig ist, fragt solange nach.",
  }),
  derivedFrom: z.array(DerivedFromSchema).openapi({
    description:
      "Die Kandidaten, aus denen dieses Set hervorging (`provenance.derivedFrom` beim Anlegen), in der angegebenen Reihenfolge, mit heutigem Namen und Link ihres Sets; leer ohne Vorgänger. Ein Vorgänger in einem anderen Projekt (eines der beiden Sets wurde verschoben) fehlt: Das Projekt ist die Grenze der Rechte; wer beide verschiebt, behält die Kette. Die Kette weiter zurück folgt, wer dasselbe für jenes Set liest",
  }),
  favorite: z.number().int().nullable().openapi({
    description:
      "Nummer des Favoriten des Agenten (ADR 0020, `PUT /candidate-sets/{id}/favorite`); `null` ohne",
  }),
  pick: z.number().int().nullable().openapi({
    description:
      "Nummer der Wahl, des Kandidaten, der gilt: zuerst der Favorit, dann der, den ein Mensch nimmt; `null` ohne. Ihre Version im Ziel nennt `target.version`",
  }),
  target: orNull(
    SetTargetSchema,
    "Das Ziel: das Asset, in dem die Wahl als Version liegt, angegeben beim Anlegen, geerbt von den Vorgängern, mit dem ersten Favoriten entstanden oder in einem Rohmaterial-Set mit der ersten gebauten Version gemeldet (`PUT …/built`); `null` ohne (oder wenn es heute in einem anderen Projekt liegt)",
  ),
  decision: orNull(
    SetDecisionSchema,
    "Die Entscheidung eines Menschen (`PUT /candidate-sets/{id}/decision`); `null` ohne. Ein entschiedenes Set nimmt weder Favorit noch Kandidaten an (409 `set_decided`)",
  ),
  raw: z.boolean().openapi({
    description:
      "Rohmaterial-Set (ADR 0021): Die Kandidaten sind Rohmaterial, aus dem der Agent das Asset erst baut; Kiste kopiert nie einen Kandidaten ins Ziel. Der Agent meldet jede gebaute Version mit `PUT /candidate-sets/{id}/built`. Festgelegt beim Anlegen, danach unveränderlich",
  }),
}).openapi("CandidateSet");

/**
 * Die gespeicherte Herkunft eines Sets ohne die Verweise in `derivedFrom`, deren Set nicht in der sichtbaren Kette steht
 * (ADR 0016): Ein verschobenes Set oder ein verschobener Vorgänger verriete sonst Projekt- und Set-Slug von damals. Alle
 * anderen Schlüssel und die übrigen Einträge bleiben, wie sie sind.
 */
function visibleProvenance(s: CandidateSet): Record<string, unknown> {
  const provenance = s.sharedProvenance ?? {};
  if (!Array.isArray(provenance.derivedFrom)) return provenance;
  const chain = new Set(s.derivedFrom.map((d) => d.assetId));
  return {
    ...provenance,
    derivedFrom: provenance.derivedFrom.filter((entry: unknown) => {
      const set =
        typeof entry === "object" && entry !== null ? (entry as { set?: unknown }).set : undefined;
      return typeof set === "string" && chain.has(set);
    }),
  };
}

export const toCandidateSetDto = (
  s: CandidateSet,
  publicUrl: string,
): z.infer<typeof CandidateSetSchema> => ({
  ...toAssetDto(s, publicUrl),
  provenance: visibleProvenance(s),
  counts: s.counts,
  creator: s.creator,
  previewSha256s: s.previewSha256s,
  previewPending: s.previewPending,
  derivedFrom: s.derivedFrom.map((d) => ({
    assetId: d.assetId,
    ref: d.ref,
    number: d.number,
    name: d.name,
    url: assetWebUrl(
      publicUrl,
      { kind: "candidate_set", projectSlug: d.projectSlug, slug: d.slug },
      d.number,
    ),
  })),
  favorite: s.favorite,
  pick: s.pick,
  target: s.target && {
    id: s.target.assetId,
    ref: s.target.ref,
    name: s.target.name,
    version: s.target.version,
    currentVersion: s.target.currentVersion,
    url:
      s.target.version === null
        ? assetWebUrl(publicUrl, { kind: "asset", ...s.target })
        : versionWebUrl(publicUrl, s.target, s.target.version),
  },
  decision: s.decision && toSetDecisionDto(s.decision, publicUrl),
  raw: s.raw,
});

/** Ein Lauf eines Assets (ADR 0021): ein Set, dessen Ziel es ist, für die Seite des Assets. */
export const AssetRunSchema = z
  .object({
    id: z.string().openapi({ description: "ID des Sets" }),
    ref: z
      .string()
      .openapi({ description: "Referenz `projekt/set`", example: "space-boys/anker-lauf-2" }),
    projectSlug: Slug,
    slug: Slug.openapi({ description: "Slug des Sets", example: "anker-lauf-2" }),
    name: z.string().openapi({ description: "Name des Sets" }),
    createdAt: z.string(),
    candidates: z.number().int().openapi({ description: "Anzahl der Kandidaten, mindestens 1" }),
    favorite: z.number().int().nullable().openapi({
      description: "Nummer des Favoriten des Agenten; `null` ohne",
    }),
    pick: z.number().int().nullable().openapi({
      description:
        "Nummer der Wahl, des Kandidaten, der gilt: zuerst der Favorit, dann der, den ein Mensch nimmt; `null` ohne. Ob ein Mensch entschieden hat, sagt `decision`",
    }),
    decision: orNull(
      SetDecisionKind,
      "Art der Entscheidung eines Menschen; `null` ohne (dann ist die Wahl der Favorit)",
    ),
    raw: z.boolean().openapi({ description: "Rohmaterial-Set (ADR 0021)" }),
    current: z.boolean().openapi({
      description:
        "Die Version der Wahl im Asset ist seine aktuelle Version. Das gilt für höchstens einen Lauf, und der steht in der Liste zuerst",
    }),
    url: z.string().openapi({
      description: "Das Set in der Web-UI",
      example: "https://kiste.example.org/p/space-boys/sets/anker-lauf-2",
    }),
  })
  .openapi("AssetRun");

export const toAssetRunDto = (r: AssetRun, publicUrl: string): z.infer<typeof AssetRunSchema> => ({
  id: r.id,
  ref: r.ref,
  projectSlug: r.projectSlug,
  slug: r.slug,
  name: r.name,
  createdAt: r.createdAt.toISOString(),
  candidates: r.candidates,
  favorite: r.favorite,
  pick: r.pick,
  decision: r.decision,
  raw: r.raw,
  current: r.current,
  url: assetWebUrl(publicUrl, { kind: "candidate_set", projectSlug: r.projectSlug, slug: r.slug }),
});

export const CandidateSchema = VersionSchema.extend({
  promoted: z
    .object({
      versionId: z.string(),
      assetId: z.string(),
      ref: z.string().openapi({ description: "`projekt/asset`", example: "space-boys/anker" }),
      version: z.number().int().openapi({ description: "Nummer der entstandenen Version" }),
      by: orNull(
        UserRef,
        "Wer behalten hat; `null` beim Admin-Token und bei älteren Übernahmen ohne Urheber",
      ),
      at: z.string().openapi({ description: "Zeitpunkt des Behaltens" }),
    })
    .nullable()
    .openapi({
      description:
        "„Behalten als“ (ADR 0020): die erste Version des eigenen Assets, das beim Behalten entstand (`POST /candidate-sets/{id}/promote`); `null`, solange nicht behalten oder wenn das Asset heute in einem Projekt liegt, das der Akteur nicht sehen darf (es wurde verschoben). Ein erneutes Behalten scheitert dann trotzdem mit 409 `conflict`, und `counts.kept` des Sets zählt den Kandidaten mit",
    }),
  targetVersion: z
    .object({
      version: z.number().int().openapi({ description: "Nummer der Version im Ziel des Sets" }),
      url: z.string().openapi({ description: "Diese Version in der Web-UI" }),
    })
    .nullable()
    .openapi({
      description:
        "Die Version des Kandidaten im Ziel des Sets (ADR 0020), seit er Favorit oder Wahl war; in einem Rohmaterial-Set (ADR 0021) erst, seit der Agent sie mit `PUT /candidate-sets/{id}/built` meldete, und eine solche Meldung für einen anderen Kandidaten desselben Sets kann sie ihm wieder nehmen (eine nicht gebaute Wahl hat keine). `null`, solange nicht, oder wenn das Ziel heute in einem Projekt liegt, das der Akteur nicht sehen darf",
    }),
  thumbnailSha256: z.string().nullable().openapi({
    description:
      "SHA-256 der Rendition `thumb-256` (Download über /blobs/{sha256}); `null`, solange es keine gibt",
  }),
}).openapi("Candidate", {
  description:
    "Ein Kandidat ist eine Version des Sets (`assetId` ist die Set-ID, `id` die Kandidaten-ID); Dateien, Renditions und Kommentare laufen über die Versions-Routen des Sets. Seine `metadata` hat kein `auto.raw`; die vollständigen Metadaten liefert `GET /assets/{id}/versions/{n}` mit der Kandidaten-Nummer.",
});

/** Ob ein Projekt in den erlaubten Projekten des Akteurs liegt (`allowedProjects`; `undefined`: alle). */
const visibleIn = (allowed: readonly string[] | undefined, projectId: string) =>
  allowed === undefined || allowed.includes(projectId);

/**
 * `allowed` sind die erlaubten Projekte des Akteurs (`allowedProjects`): `promoted` und `targetVersion` erscheinen nur,
 * wenn er das heutige Projekt des Ziels sehen darf (ADR 0016); sonst `null`, ohne Ref, ID oder Nummer. `publicUrl` für den
 * Link von `targetVersion`.
 */
export const toCandidateDto = (
  c: Candidate,
  allowed: readonly string[] | undefined,
  publicUrl: string,
): z.infer<typeof CandidateSchema> => ({
  ...toVersionDto(c),
  promoted:
    c.promoted && visibleIn(allowed, c.promoted.projectId)
      ? {
          versionId: c.promoted.versionId,
          assetId: c.promoted.assetId,
          ref: c.promoted.ref,
          version: c.promoted.version,
          by: c.promoted.by,
          at: c.promoted.at.toISOString(),
        }
      : null,
  targetVersion: targetVersionDto(c.targetVersion, allowed, publicUrl),
  thumbnailSha256: c.thumbnailSha256,
});

function targetVersionDto(
  target: Candidate["targetVersion"],
  allowed: readonly string[] | undefined,
  publicUrl: string,
) {
  if (!target || !visibleIn(allowed, target.projectId)) return null;
  const [projectSlug = "", slug = ""] = target.ref.split("/");
  return {
    version: target.version,
    url: versionWebUrl(publicUrl, { projectSlug, slug }, target.version),
  };
}

export const ProjectColor = z.enum(PROJECT_COLORS).openapi("ProjectColor", {
  description: `Farbe eines Projekts (ADR 0029): ein Schlüssel der festen Palette \`${PROJECT_COLORS.join("`, `")}\`, in dieser Reihenfolge vergeben. Die Hex-Werte gehören der Oberfläche. Ohne Angabe beim Anlegen bekommt ein Projekt die erste Farbe, die kein Projekt trägt (auch kein archiviertes); sind alle vergeben, die am seltensten benutzte.`,
});

export const ProjectRole = z.enum(PROJECT_ROLES).openapi("ProjectRole", {
  description:
    "Rolle in einem Projekt (ADR 0016), aufsteigend: `viewer` liest, `commenter` kommentiert dazu, `editor` schreibt dazu, `project_admin` verwaltet das Projekt. Ein API-Token wirkt höchstens als `editor`",
});

export const TokenScope = z.enum(TOKEN_SCOPES).openapi("TokenScope", {
  description:
    "`read`: lesen; `write`: anlegen, hochladen, ändern, Status setzen, Favorit setzen, entscheiden, behalten; `comment`: kommentieren",
});

export const ApiTokenSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    prefix: z.string().openapi({
      description: "Die ersten acht Zeichen nach `kiste_`, um ein Token wiederzuerkennen",
      example: "Xk3v9QaB",
    }),
    scopes: z.array(TokenScope),
    projectIds: z.array(z.string()).openapi({ description: "Erlaubte Projekte; leer: alle" }),
    expiresAt: z.string().nullable().openapi({ description: "`null`: läuft nicht ab" }),
    revokedAt: z.string().nullable(),
    lastUsedAt: z
      .string()
      .nullable()
      .openapi({ description: "Letzte Nutzung, auf eine Minute genau; `null`: nie benutzt" }),
    createdAt: z.string(),
  })
  .openapi("ApiToken");

export const toApiTokenDto = (t: ApiToken): z.infer<typeof ApiTokenSchema> => ({
  id: t.id,
  name: t.name,
  prefix: t.prefix,
  scopes: t.scopes,
  projectIds: t.projectIds,
  expiresAt: t.expiresAt?.toISOString() ?? null,
  revokedAt: t.revokedAt?.toISOString() ?? null,
  lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
  createdAt: t.createdAt.toISOString(),
});

export const ApiTokenCreate = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(TOKEN_NAME_MAX_LENGTH)
      .openapi({ example: "Laptop", description: "Wofür das Token ist" }),
    scopes: z.array(TokenScope).min(1).max(TOKEN_SCOPES.length),
    projects: z.array(z.string().max(200)).max(100).optional().openapi({
      description: "IDs oder Slugs der erlaubten Projekte; leer oder ohne Angabe: alle Projekte",
    }),
    expiresAt: z.iso.datetime({ offset: true }).nullable().optional().openapi({
      description: "Ablauf, muss in der Zukunft liegen; ohne Angabe oder `null`: läuft nicht ab",
    }),
  })
  .strict()
  .openapi("ApiTokenCreate");

export const ApiTokenCreated = ApiTokenSchema.extend({
  token: z.string().openapi({
    description: "Das Token, `kiste_…`; nur in dieser Antwort, danach ist es nicht mehr abrufbar",
  }),
}).openapi("ApiTokenCreated");

// ---------------------------------------------------------------- Offenes Feedback (#51)

export const FeedbackReason = z.enum(FEEDBACK_REASONS).openapi("FeedbackReason", {
  description:
    "`own_version`: an einer Version oder einem Kandidaten des Akteurs; `mentioned`: jemand anderes erwähnt den Akteur",
});

const FeedbackComment = z
  .object({
    id: z.string(),
    author: orNull(UserRef, "`null`, wenn der Kommentar ohne Benutzer entstand (Admin-Token)"),
    body: z.string().openapi({ description: "Markdown, wie gespeichert" }),
    createdAt: z.string(),
    editedAt: z.string().nullable(),
  })
  .openapi("FeedbackComment");

const FeedbackThread = z
  .object({
    id: z.string().openapi({
      description:
        "ID des Wurzelkommentars: antworten mit `POST /assets/{id}/comments` und `parentId`, erledigen mit `POST /comments/{id}/resolve`",
    }),
    version: z
      .number()
      .int()
      .openapi({ description: "Nummer der kommentierten Version bzw. des Kandidaten" }),
    versionId: z.string(),
    anchor: orNull(
      AnchorSchema,
      "Ort des Wurzelkommentars an der Version (Pixel, Zeiten, Zeilen, Knotennamen); `null` ohne Ort",
    ),
    anchorPx: orNull(
      AnchorPxSchema,
      "Der Ort in Pixeln der Hauptdatei; `null`, wenn die Bildgröße nicht bekannt ist oder der Anker kein Bildpunkt oder -rechteck ist",
    ),
    reasons: z.array(FeedbackReason).openapi({ description: "Warum der Thread dabei ist" }),
    createdAt: z.string().openapi({ description: "Seit wann der Thread offen ist" }),
    changedAt: z.string().openapi({
      description:
        "Letzte Änderung durch andere (Kommentar, Antwort, Bearbeitung) oder letztes Wiederöffnen, durch wen auch immer; damit vergleicht `since`",
    }),
    url: z.string().openapi({
      description:
        "Der Thread in der Web-UI: an einem Asset die kommentierte Version mit dem Thread (`?v=<n>&thread=<id>`, öffnet die Kommentare), an einem Set der Kandidat (`?c=<n>`)",
    }),
    comments: z.array(FeedbackComment).openapi({
      description: "Wurzelkommentar zuerst, dann die Antworten, älteste zuerst",
    }),
  })
  .openapi("FeedbackThread");

const FeedbackRejection = z
  .object({
    version: z.number().int().openapi({ description: "Die verworfene, zugleich aktuelle Version" }),
    versionId: z.string(),
    reason: z
      .string()
      .nullable()
      .openapi({ description: "Begründung; `null`, wenn keine angegeben wurde" }),
    rejectedBy: orNull(UserRef, "Wer verworfen hat; `null` beim Admin-Token"),
    rejectedAt: z.string().nullable(),
    url: z.string().openapi({ description: "Die verworfene Version in der Web-UI" }),
  })
  .openapi("FeedbackRejection", {
    description:
      "Offen, solange die verworfene Version die aktuelle ist; erledigt durch eine neue Version (oder eine andere als aktuell)",
  });

export const FeedbackGroupSchema = z
  .object({
    kind: AssetKind,
    assetId: z.string(),
    ref: z
      .string()
      .openapi({ description: "`projekt/asset` bzw. `projekt/set`", example: "space-boys/anker" }),
    name: z.string(),
    raw: z.boolean().openapi({
      description:
        "Nur bei Kandidaten-Sets: ein Rohmaterial-Set (ADR 0021), in dem der Agent die Versionen des Ziels selbst baut und mit `PUT …/built` meldet; bei Assets `false`",
    }),
    currentVersion: z
      .number()
      .int()
      .nullable()
      .openapi({ description: "Bei Kandidaten-Sets `null`" }),
    status: VersionStatus.nullable().openapi({
      description: "Status der aktuellen Version; bei Kandidaten-Sets `null`",
    }),
    url: z.string().openapi({ description: "Asset bzw. Kontaktabzug in der Web-UI" }),
    oldestAt: z.string().openapi({ description: "Ältester Punkt der Gruppe; danach sortiert" }),
    threads: z.array(FeedbackThread).openapi({ description: "Offene Threads, älteste zuerst" }),
    rejection: orNull(FeedbackRejection, "Offene Verwerfung; nur bei Assets"),
    decision: orNull(
      SetDecisionSchema,
      "Nur bei Kandidaten-Sets: die Entscheidung eines anderen über das Set (ADR 0020). `none` („Keiner passt“) bleibt offen, bis ein Folge-Set mit `provenance.derivedFrom` auf dieses Set angelegt wird (nach `decision.at`); `picked` ist Information und erscheint nur im Fenster des Abrufs (ab `since`, ohne `since` die letzten 7 Tage). Hat der Mensch einen anderen Kandidaten als den Favoriten gewählt, steht dazu ein offener Thread „Gewählt: #n statt deines Favoriten #m.“ an diesem Kandidaten (in `threads` dieser Gruppe, `version` = Nummer des Kandidaten); eine neue Wahl oder `none` erledigt ihn. Ob die Wahl die aktuelle Version des Ziels ist, sagt `CandidateSet.target`: „Passt“ ändert sie nicht, „Nehmen“ macht die Wahl dazu. Eine bei `none` verworfene Wahl ist die offene Verwerfung des Ziels. Die eigene Entscheidung erscheint nicht; `null`: keine",
    ),
  })
  .openapi("FeedbackGroup");

export const OpenFeedbackSchema = z
  .object({
    items: z.array(FeedbackGroupSchema),
    nextCursor: z
      .string()
      .optional()
      .openapi({ description: "Nächste Seite (als `cursor`); fehlt auf der letzten" }),
    nextSince: z.string().openapi({
      description:
        "Serverzeit zu Beginn des Abrufs, auf allen Seiten derselbe Wert: nach der letzten Seite als `since` für den nächsten Abruf",
    }),
  })
  .openapi("OpenFeedback");

const toFeedbackGroupDto = (
  g: FeedbackGroup,
  publicUrl: string,
): z.infer<typeof FeedbackGroupSchema> => {
  // Ein Kandidat öffnet sich im Kontaktabzug mit `?c=`, eine Version auf der Asset-Seite mit `?v=`.
  const versionUrl = (n: number) => assetWebUrl(publicUrl, g, n);
  // Ein Thread an einem Asset springt dort in den Reiter „Kommentare“ zu sich (`&thread=`, ADR 0029); am Set gibt es das
  // nicht, dort bleibt es beim Kandidaten.
  const threadUrl = (id: string, n: number) =>
    g.kind === "candidate_set"
      ? versionUrl(n)
      : `${versionUrl(n)}&thread=${encodeURIComponent(id)}`;
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  return {
    kind: g.kind,
    assetId: g.assetId,
    ref: g.ref,
    name: g.name,
    raw: g.raw,
    currentVersion: g.currentVersion,
    status: g.status,
    url: assetWebUrl(publicUrl, g),
    oldestAt: g.oldestAt.toISOString(),
    threads: g.threads.map((t) => ({
      id: t.id,
      version: t.version,
      versionId: t.versionId,
      anchor: t.anchor,
      anchorPx: t.anchorPx,
      reasons: t.reasons,
      createdAt: t.createdAt.toISOString(),
      changedAt: t.changedAt.toISOString(),
      url: threadUrl(t.id, t.version),
      comments: t.comments.map((c) => ({
        id: c.id,
        author: c.author,
        body: c.body,
        createdAt: c.createdAt.toISOString(),
        editedAt: iso(c.editedAt),
      })),
    })),
    rejection: g.rejection && {
      version: g.rejection.version,
      versionId: g.rejection.versionId,
      reason: g.rejection.reason,
      rejectedBy: g.rejection.rejectedBy,
      rejectedAt: iso(g.rejection.rejectedAt),
      url: versionUrl(g.rejection.version),
    },
    decision: g.decision && toSetDecisionDto(g.decision, publicUrl),
  };
};

/** Offenes Feedback mit absoluten Links in die Web-UI (`publicUrl` = `KISTE_PUBLIC_URL`). */
export const toOpenFeedbackDto = (
  f: OpenFeedback,
  publicUrl: string,
): z.infer<typeof OpenFeedbackSchema> => ({
  items: f.items.map((g) => toFeedbackGroupDto(g, publicUrl)),
  nextCursor: f.nextCursor,
  nextSince: f.nextSince.toISOString(),
});

// ---------------------------------------------------------------- Eingaben, die Routen und MCP-Werkzeuge teilen (#56)

/** Ein MIME-Typ, wie ihn ein Uploader angeben darf (`type/subtype`, optional mit Parametern); gespeichert wird `normalizeMime`. */
export const MIME = /^[\w.+-]+\/[\w.+-]+(\s*;.*)?$/;

export const UploadTarget = z
  .discriminatedUnion("kind", [
    z
      .object({ kind: z.literal("version"), assetId: z.string() })
      .strict()
      .openapi("UploadToNewVersion", {
        description:
          "Neue Version eines Assets, wird zur aktuellen; bei einem Kandidaten-Set ein neuer Kandidat",
      }),
    // Tags gibt es nur beim Anlegen per `POST /assets` (CLI, MCP); eine Absicht legt erst beim Hochladen an.
    AssetCreate.omit({ tags: true })
      .extend({ kind: z.literal("asset") })
      .strict()
      .openapi("UploadToNewAsset", {
        description: "Neues Asset im Projekt, die Datei ist seine erste Version",
      }),
    z
      .object({ kind: z.literal("candidate"), setId: z.string() })
      .strict()
      .openapi("UploadToCandidateSet", { description: "Neuer Kandidat eines Kandidaten-Sets" }),
    z
      .object({ kind: z.literal("blob") })
      .strict()
      .openapi("UploadToBlob", {
        description:
          "Nur ein Blob ohne Version und ohne Projekt, z. B. eine Rendition: Die Antwort des Uploads nennt seinen SHA-256, der dann in `renditions` einer Version oder eines Kandidaten steht. `path` nennt nur die Datei; `note`, `metadata`, `provenance` und `renditions` sind hier 422 `invalid`",
      }),
  ])
  .openapi("UploadTarget");

export const UploadIntentCreate = VersionCreate.omit({ files: true })
  .extend({
    target: UploadTarget,
    path: VersionFileInput.shape.path.openapi({
      description: "Pfad der hochgeladenen Datei in der Version (Hauptdatei)",
      example: "bild.png",
    }),
    mime: z.string().max(255).regex(MIME).optional().openapi({
      description:
        "MIME-Typ der Datei; ohne Angabe der `Content-Type` des Uploads, sonst `application/octet-stream` (`curl -T` schickt keinen). Gespeichert wird er normalisiert: ohne Parameter, klein geschrieben (`Image/PNG; charset=binary` → `image/png`)",
      example: "image/png",
    }),
  })
  .openapi("UploadIntentCreate");

export const PresignedUrl = z.object({
  url: z.string().openapi({
    description:
      "Absolute URL samt Signatur (`?sig=…`), ohne Anmeldung nutzbar; wie ein Token geheim halten",
  }),
  expiresAt: z.string().openapi({ description: "Bis dahin gilt die URL" }),
});

export const UploadIntentSchema = PresignedUrl.extend({
  id: z.string(),
  method: z.literal("PUT"),
}).openapi("UploadIntent");

export const DownloadUrlCreate = z
  .object({
    assetId: z.string().openapi({ description: "ID des Assets bzw. Kandidaten-Sets" }),
    version: z
      .number()
      .int()
      .min(1)
      .openapi({ description: "Nummer der Version bzw. des Kandidaten" }),
    path: VersionFileInput.shape.path.optional().openapi({
      description: "Datei der Version; oder `rendition`",
      example: "textures/hull.png",
    }),
    rendition: RenditionInput.shape.kind.optional().openapi({
      description: "Art einer Rendition der Version; oder `path`",
      example: "thumb-1024",
    }),
  })
  .strict()
  .refine((body) => (body.path === undefined) !== (body.rendition === undefined), {
    message: "Genau eins von `path` und `rendition`",
  })
  .openapi("DownloadUrlCreate");

export const DownloadUrlSchema = PresignedUrl.extend({ method: z.literal("GET") }).openapi(
  "DownloadUrl",
);

export const CandidateSetCreate = z
  .object({
    name: Name,
    slug: Slug.optional(),
    description: Description.optional(),
    tags: TagNames.optional().openapi({
      description:
        "Tags des Sets, hierarchisch per `/` und kleingeschrieben wie bei `PUT /assets/{id}/tags` (dort auch später zu ändern); sie entstehen mit dem Set, ein ungültiger Tag (422 `invalid`) lässt das Anlegen scheitern",
      example: ["sound", "ui"],
    }),
    provenance: Json.optional().openapi({
      description:
        'Gemeinsame Herkunft aller Kandidaten, z. B. Werkzeug und Workflow; jeder Kandidat übernimmt sie, seine eigenen Werte gewinnen. `derivedFrom` (`[{ "ref": "projekt/set", "number": 17 }]`, höchstens 100) nennt die Kandidaten, aus denen dieser Lauf hervorgeht (ADR 0014): ein Set desselben Projekts und ein Kandidat, den es gibt, sonst 422 mit den gültigen Nummern. Der Server legt zu jedem Verweis die ID des Sets als `set` ab; die Antwort liefert die Kette als `derivedFrom`',
    }),
    target: z.string().min(1).max(300).optional().openapi({
      description:
        "Ziel des Sets (ADR 0020): ID oder `projekt/asset` eines Assets der Art `asset` im selben Projekt, nicht archiviert (sonst 422 `invalid`; eines, das der Akteur nicht sehen darf, gilt als unbekannt). Der Favorit des Agenten und die Wahl eines Menschen werden Versionen dieses Assets. In einem Rohmaterial-Set (`raw`, ADR 0021) kopiert Kiste keinen Kandidaten hinein: Versionen sind dort nur, was der Agent baut und mit `PUT /candidate-sets/{id}/built` meldet, eine nicht gebaute Wahl bekommt keine. Ohne `target` erbt ein Set mit `provenance.derivedFrom` das Ziel seiner Vorgänger, wenn sie genau eines haben (verschiedene: 422, dann `target` angeben); sonst entsteht das Ziel mit dem ersten Favoriten, in einem Rohmaterial-Set dagegen wird es das Asset, das der Agent mit der ersten gebauten Version meldet (`asset` von `PUT …/built`). Danach ändert es sich nicht mehr",
      example: "space-boys/anker",
    }),
    raw: z.boolean().optional().openapi({
      description:
        'Rohmaterial-Set (ADR 0021): Die Kandidaten sind Rohmaterial, aus dem der Agent das Asset erst baut (Schneiden, Kacheln, Konvertieren). Kiste kopiert dann nie einen Kandidaten ins Ziel: Der Agent lädt die gebaute Version ins Ziel hoch, meldet sie mit `PUT /candidate-sets/{id}/built` und setzt erst dann den Favoriten. Ohne Angabe erbt ein Set mit `provenance.derivedFrom` das Kennzeichen seiner Vorgänger, wenn sie übereinstimmen (sonst 422 `invalid` mit `details: { "field": "raw" }`, dann `raw` angeben); sonst `false`. Danach ändert es sich nicht mehr',
    }),
  })
  .strict()
  .openapi("CandidateSetCreate");

export const VersionNumber = z.number().int().min(1);

/** Body von `PUT /candidate-sets/{id}/built` (ADR 0021), auch Eingabe von `set_built` (MCP). */
export const SetBuiltInput = z
  .object({
    number: VersionNumber.openapi({
      description: "Nummer des Kandidaten im Set, aus dem die Version gebaut ist",
    }),
    asset: z.string().min(1).max(300).optional().openapi({
      description:
        "Das Ziel als ID oder `projekt/asset`. Hat das Set ein Ziel, fehlt es oder nennt dieses (sonst 422 `target_mismatch`). Hat das Set keins, ist es nötig (sonst 422 `invalid`): ein Asset der Art `asset` im Projekt des Sets, nicht archiviert (sonst 422 `invalid`; eines, das der Akteur nicht sehen darf, gilt als unbekannt); es wird das Ziel des Sets",
      example: "space-boys/anker",
    }),
    version: VersionNumber.optional().openapi({
      description:
        "Nummer der gebauten Version im Ziel; ohne Angabe die aktuelle (der Upload hat sie schon aktuell gemacht). Eine unbekannte Nummer ergibt 422 `invalid`",
    }),
  })
  .strict()
  .openapi("SetBuiltInput");

export const SetBuiltSchema = z
  .object({
    set: CandidateSetSchema,
    number: z.number().int().openapi({ description: "Nummer des Kandidaten" }),
    version: z.number().int().openapi({
      description: "Nummer seiner Version im Ziel (`set.target`)",
    }),
    isPick: z.boolean().openapi({
      description:
        "Ob der Kandidat die Wahl des Sets ist (`set.pick`). `false` mit einer Wahl heißt: Ein Mensch hat inzwischen einen anderen Kandidaten genommen. Ohne Wahl (`set.pick` ist `null`) setzt der Agent als Nächstes den Favoriten",
    }),
  })
  .openapi("SetBuilt", {
    description:
      "Das Set danach (`set.target` nennt das Ziel), der Kandidat und seine Version im Ziel",
  });

export const toSetBuiltDto = (
  r: SetBuiltResult,
  publicUrl: string,
): z.infer<typeof SetBuiltSchema> => ({
  set: toCandidateSetDto(r.set, publicUrl),
  number: r.number,
  version: r.version,
  isPick: r.isPick,
});

export const CommentBody = z
  .string()
  .min(1)
  .max(COMMENT_MAX_LENGTH)
  .openapi({ description: "Markdown; `@handle` erwähnt einen Benutzer" });

export const CommentCreate = z
  .object({
    body: CommentBody,
    version: VersionNumber.optional().openapi({
      description:
        "Nummer der kommentierten Version; Standard: die aktuelle. Antworten gehören zur Version ihres Kommentars",
    }),
    parentId: z
      .string()
      .optional()
      .openapi({ description: "Antwort auf diesen Wurzelkommentar (eine Ebene)" }),
    anchor: AnchorSchema.optional().openapi({
      description:
        "Ort an der Version (F-53): ein Punkt im Bild, Zeilen im Text, eine Zeit, eine Stelle am 3D-Modell. Die Art muss zum Dateityp der Version passen, Antworten tragen keinen. Fehler im Anker ergeben 422 `anchor_invalid`; ein Anker lässt sich nicht nachträglich ändern",
    }),
  })
  .strict()
  .openapi("CommentCreate");

export const CommentResolve = z
  .object({
    version: VersionNumber.optional().openapi({
      description:
        "Nummer der Version desselben Assets, die den Kommentar behebt; mindestens die kommentierte (sonst 422 `fixed_in_before_comment`)",
    }),
  })
  .openapi("CommentResolve");

const DateParam = z.iso.datetime({ offset: true }).or(z.iso.date());

/** Query von `GET /search`, auch Eingabe von `search_assets` (MCP). */
export const SearchQuery = z.object({
  q: z.string().max(500).optional().openapi({
    description:
      "Suchwörter, jedes auch als Wortanfang; `match` bestimmt, ob alle oder eines vorkommen muss",
  }),
  match: z.enum(SEARCH_MATCHES).default("all").openapi({
    description:
      "`all` (Standard): Alle Wörter müssen vorkommen. `any`: Es genügt eines (Suche nach Bedarf); bei `sort=relevance` und `sort=approved` stehen Treffer mit mehr getroffenen Wörtern vorn, bei gleicher Zahl entscheidet die Relevanz. Wirkt nur mit `q`",
  }),
  kind: z.enum(SEARCH_KINDS).default("asset").openapi({
    description:
      "Standard `asset`; `candidate_set` sucht nur Kandidaten-Sets, `any` Assets und Sets in einer Liste. Status betrifft nur Assets: `status` schließt Sets bei `any` aus, und beim Rang von `sort=approved` zählt ein Set wie ein Entwurf",
  }),
  project: z.string().optional().openapi({ description: "ID oder Slug" }),
  type: AssetType.optional(),
  status: VersionStatus.optional().openapi({
    description:
      "Status der aktuellen Version; bei `kind=candidate_set` ohne Wirkung (Status hat für Sets keine Bedeutung), bei `kind=any` trifft er nur Assets",
  }),
  tag: z.string().optional().openapi({ description: "`stil` trifft auch `stil/lowpoly`" }),
  creator: z.string().optional().openapi({
    description:
      "Ersteller der aktuellen Version: Benutzer-ID oder Handle; bei `kind=candidate_set` der Ersteller des Sets (der des ersten Kandidaten, wie `CandidateSet.creator`)",
  }),
  openComments: z.enum(["true", "false"]).optional().openapi({
    description: "`true`: nur Assets mit offenen Kommentaren, `false`: nur ohne",
  }),
  inGame: z.enum(USAGE_STATES).optional().openapi({
    description:
      "„Im Spiel“ (ADR 0023): `in_game` (eine Version ist laut letztem `kiste sync` im Spiel), `left_game` (war es, ist es nicht mehr) oder `never`; trifft nur Assets, keine Kandidaten-Sets",
  }),
  deletionSuggested: z.enum(["true"]).optional().openapi({
    description: "`true`: nur Assets mit Löschvorschlag (ADR 0024)",
  }),
  from: DateParam.optional().openapi({
    description: "Angelegt ab (ISO-Datum oder -Zeitpunkt)",
  }),
  to: DateParam.optional().openapi({ description: "Angelegt bis einschließlich" }),
  sort: z.enum(SEARCH_SORTS).optional().openapi({
    description:
      "Standard: `relevance` mit `q`, sonst `created` (neueste zuerst). `approved` („Freigegebene zuerst“): freigegeben, in Prüfung, Entwurf, verworfen (Verworfene stehen zuletzt, bleiben aber in der Liste), innerhalb der Gruppen nach Relevanz, ohne `q` neueste zuerst; Blättern per `cursor` wirkt wie bei den anderen Sortierungen",
  }),
  archive: AssetArchive,
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Query von `GET /feedback/open`, auch Eingabe von `list_open_feedback` (MCP). */
export const FeedbackQuery = z.object({
  project: z.string().optional().openapi({
    description: "Nur dieses Projekt: ID oder Slug; mit `cursor` ohne Wirkung",
  }),
  since: z.iso.datetime({ offset: true }).optional().openapi({
    description:
      "ISO-Zeitpunkt, meist `nextSince` des vorigen Abrufs: nur, was sich seitdem geändert hat (einschließlich); mit `cursor` ohne Wirkung",
    example: "2026-10-19T08:00:00.000Z",
  }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(FEEDBACK_MAX_PAGE_SIZE)
    .default(FEEDBACK_PAGE_SIZE)
    .openapi({ description: "Gruppen (Assets bzw. Sets) je Seite" }),
  cursor: z.string().max(500).optional().openapi({
    description:
      "`nextCursor` der vorigen Seite; trägt Abrufzeit, `since` und `project` der ersten Seite",
  }),
});

// ---------------------------------------------------------------- Eingang (F-115)

export const InboxSide = z.enum(INBOX_SIDES).openapi("InboxSide", {
  description:
    "`me`: „Wartet auf dich“, was auf den Benutzer wartet; `agents`: „Wartet auf Agenten“, was von seinen Punkten bei Agenten liegt",
});

export const InboxReason = z.enum(INBOX_REASONS).openapi("InboxReason", {
  description: `Warum ein Eintrag dabei ist. Sicht \`me\`, nur was ohne einen Menschen nicht weitergeht (ADR 0021):
- \`candidates\`: das Set hat noch keine Entscheidung (ADR 0020), mindestens einen Kandidaten, keinen Favoriten (der Agent überlässt die Wahl dem Menschen) und ist nicht überholt (kein später angelegtes Set desselben Projekts mit demselben Ziel, das entschieden ist oder aktiv mit Kandidaten, mit oder ohne Favorit),
- \`fix_reported\`: ein Agent hat einen Thread des Benutzers in der aktuellen Version erledigt, sie ist noch Entwurf oder in Prüfung, und der Benutzer hat an ihr keinen offenen Wurzelthread (sonst liegt der Ball beim Agenten: \`open_thread\`),
- \`mentioned\`: ein anderer erwähnt den Benutzer in einem offenen Thread.

Der Status „In Prüfung“ allein bringt nichts in den Eingang; solche Versionen findet man im Projekt mit dem Filter „Status: In Prüfung“ (\`GET /search\` mit \`status=review\`).

Sicht \`agents\`:
- \`open_thread\`: offener Thread des Benutzers an einer Version oder einem Kandidaten, den ein Agent angelegt hat,
- \`rejected\`: der Benutzer hat die aktuelle Version eines Agenten verworfen,
- \`outcome\`: der Benutzer hat über ein Set „Keiner passt“ entschieden (\`PUT /candidate-sets/{id}/decision\` mit \`none\`), und es folgte noch kein Folge-Set.`,
});

export const InboxEntrySchema = z
  .object({
    kind: AssetKind,
    assetId: z.string(),
    ref: z
      .string()
      .openapi({ description: "`projekt/asset` bzw. `projekt/set`", example: "space-boys/anker" }),
    projectId: z.string(),
    projectSlug: Slug,
    slug: Slug,
    name: z.string(),
    type: AssetType,
    currentVersion: z
      .number()
      .int()
      .nullable()
      .openapi({ description: "Bei Kandidaten-Sets `null`" }),
    status: VersionStatus.nullable().openapi({
      description: "Status der aktuellen Version; bei Kandidaten-Sets `null`",
    }),
    thumbnailSha256: z.string().nullable().openapi({
      description:
        "SHA-256 der Rendition `thumb-256` (Download über /blobs/{sha256}) der aktuellen Version, bei Sets des ersten Kandidaten, der eins hat; `null`, solange keins vorliegt",
    }),
    reasons: z.array(InboxReason).openapi({ description: "Warum der Eintrag dabei ist" }),
    since: z.string().openapi({ description: "Seit wann der älteste Grund gilt" }),
    changedAt: z.string().openapi({
      description:
        "Jüngste Änderung durch andere, nach der die Liste sortiert ist (neueste zuerst); Handlungen des Benutzers selbst, etwa eine eigene Antwort, verschieben sie nicht",
    }),
    creator: orNull(
      UserRef,
      "Wer die aktuelle Version angelegt hat, bei Sets der Ersteller des ersten Kandidaten; `null`, wenn sie ohne Benutzer entstand (Admin-Token)",
    ),
    counts: orNull(
      CandidateCountsSchema,
      "Nur bei Kandidaten-Sets: Anzahl der Kandidaten und der behaltenen, dieselben Zähler wie `GET /candidate-sets/{id}`",
    ),
  })
  .openapi("InboxEntry");

export const InboxSchema = z
  .object({
    items: z.array(InboxEntrySchema),
    nextCursor: z
      .string()
      .optional()
      .openapi({ description: "Nächste Seite (als `cursor`); fehlt auf der letzten" }),
  })
  .openapi("Inbox");

export const InboxCountsSchema = z
  .object({
    me: z.number().int().openapi({ description: "Einträge in „Wartet auf dich“" }),
    agents: z.number().int().openapi({ description: "Einträge in „Wartet auf Agenten“" }),
  })
  .openapi("InboxCounts", {
    description: "So viele Einträge haben die beiden Listen von `GET /inbox`",
  });

export const toInboxDto = (inbox: Inbox): z.infer<typeof InboxSchema> => ({
  items: inbox.items.map(
    (e: InboxEntry): z.infer<typeof InboxEntrySchema> => ({
      kind: e.kind,
      assetId: e.assetId,
      ref: e.ref,
      projectId: e.projectId,
      projectSlug: e.projectSlug,
      slug: e.slug,
      name: e.name,
      type: e.type,
      currentVersion: e.currentVersion,
      status: e.status,
      thumbnailSha256: e.thumbnailSha256,
      reasons: e.reasons,
      since: e.since.toISOString(),
      changedAt: e.changedAt.toISOString(),
      creator: e.creator,
      counts: e.counts,
    }),
  ),
  nextCursor: inbox.nextCursor,
});

/** Query von `GET /inbox`. */
export const InboxQuery = z.object({
  side: InboxSide.default("me").openapi({ description: "Standard `me`" }),
  project: z.string().optional().openapi({
    description:
      "Nur dieses Projekt: ID oder Slug; mit `cursor` wie bei der ersten Seite wiederholen",
  }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(INBOX_MAX_PAGE_SIZE)
    .default(INBOX_PAGE_SIZE)
    .openapi({ description: "Einträge (Assets bzw. Sets) je Seite" }),
  cursor: z.string().max(500).optional().openapi({
    description:
      "`nextCursor` der vorigen Seite; `side` und `project` bleiben wie bei der ersten Seite",
  }),
});

// ---------------------------------------------------------------- Besetzung (ADR 0025)

export const CastState = z.enum(CAST_STATES).openapi("CastState", {
  description: `Der Zustand eines Assets für den Betrachter, in dieser Rangfolge (ADR 0025):
- \`waiting\`: „Wartet auf dich“, das Asset oder ein Set mit diesem Ziel hat einen Grund der Sicht \`me\` des Eingangs,
- \`new\`: nicht beurteilt und seit dem letzten Durchgang geändert,
- \`in_game\`, \`left_game\`, \`never\`: sonst der Zustand „im Spiel“ (ADR 0023).`,
});

const CastUsageSchema = z
  .object({
    state: z.enum(USAGE_STATES),
    version: z.number().int().nullable().openapi({
      description: "Die Version der gezeigten Zeile (siehe `consumer`), sonst `null`",
    }),
    path: z.string().nullable().openapi({ description: "Der Pfad zu `version`, sonst `null`" }),
    morePaths: z.number().int().openapi({
      description: "Die übrigen offenen Zeilen aller Verbraucher (bei `in_game`), sonst 0",
    }),
    until: z.string().nullable().openapi({
      description: "Nur bei `left_game`: wann das Asset zuletzt aus dem Spiel fiel, sonst `null`",
    }),
    consumer: z.string().nullable().openapi({
      description:
        "Der Verbraucher der gezeigten Zeile (ADR 0026), sonst `null`. Gezeigt wird bei `in_game` die erste offene Zeile, deren Version nicht die aktuelle ist, dann nach Verbraucher und Pfad (so zeigt die Zeile, dass irgendein Verbraucher zurückliegt), bei `left_game` die zuletzt geschlossene",
    }),
    consumers: z.number().int().openapi({
      description:
        "Zahl der Verbraucher mit offener Zeile (ADR 0026); bei `left_game` und `never` 0. Ab 2 steht der Verbraucher vor dem Pfad, auch wenn er `default` heißt",
    }),
  })
  .openapi("CastUsage");

const CastRunSchema = z
  .object({
    id: z.string(),
    ref: z.string().openapi({ description: "`projekt/set`", example: "space-boys/anker-lauf-2" }),
    name: z.string(),
    candidates: z.number().int(),
    favorite: z.number().int().nullable().openapi({ description: "Nummer des Favoriten" }),
    pick: z.number().int().nullable().openapi({ description: "Nummer des gewählten Kandidaten" }),
    decision: orNull(
      SetDecisionKind,
      "Die Entscheidung eines Menschen über das Set; `null`: keine",
    ),
    raw: z.boolean().openapi({ description: "Das Set ist ein Rohmaterial-Set" }),
    note: z.string().openapi({ description: "Beschreibung des Sets" }),
  })
  .openapi("CastRun", {
    description:
      "Der Lauf der aktuellen Version (`AssetRun.current`, ADR 0021): das Set, aus dessen Wahl sie stammt",
  });

export const CastEntrySchema = z
  .object({
    kind: AssetKind,
    assetId: z.string(),
    ref: z
      .string()
      .openapi({ description: "`projekt/asset` bzw. `projekt/set`", example: "space-boys/anker" }),
    slug: Slug,
    name: z.string(),
    type: AssetType,
    currentVersion: z
      .number()
      .int()
      .nullable()
      .openapi({ description: "Bei Kandidaten-Sets `null`" }),
    status: VersionStatus.nullable().openapi({
      description: "Status der aktuellen Version; bei Kandidaten-Sets `null`",
    }),
    thumbnailSha256: z.string().nullable().openapi({
      description:
        "SHA-256 der Rendition `thumb-256` der aktuellen Version, bei Sets des ersten Kandidaten, der eins hat; `null`, solange keins vorliegt",
    }),
    creator: orNull(
      UserRef,
      "Wer die aktuelle Version angelegt hat, bei Sets der Ersteller des ersten Kandidaten; `null`, wenn sie ohne Benutzer entstand",
    ),
    state: CastState,
    reasons: z.array(InboxReason).openapi({
      description: "Nur bei `waiting`: warum das Asset wartet (wie `GET /inbox`); sonst leer",
    }),
    waitingRef: z.string().nullable().openapi({
      description:
        "Nur bei `waiting`: `projekt/slug` des Eintrags der Sicht `me` von `GET /inbox`, der den Zustand verursacht (das Asset selbst oder ein Set mit diesem Ziel; bei mehreren der mit der jüngsten Änderung); sonst `null`",
      example: "space-boys/anker-lauf-2",
    }),
    changedAt: z.string().openapi({
      description:
        "Wann sich das Asset zuletzt geändert hat: das spätere von Anlegen der aktuellen Version und erstem Einsatz im Spiel; danach ordnet die Liste und damit vergleicht der Durchgang",
    }),
    usage: CastUsageSchema,
    compareVersion: z.number().int().nullable().openapi({
      description:
        "„Bisher“: die Version im Spiel, wenn sie nicht die aktuelle ist, sonst die zuletzt aus dem Spiel gefallene andere, sonst die größte frühere Nummer; `null` ohne",
    }),
    runs: z.number().int().openapi({ description: "Läufe wie `GET /assets/{id}/runs`" }),
    currentRun: orNull(CastRunSchema, "Der Lauf der aktuellen Version; `null`: es gibt ihn nicht"),
    note: z.string().openapi({
      description:
        "Beschreibung von `currentRun`, sonst die Notiz der aktuellen Version (bei Sets die Beschreibung des Sets)",
    }),
    deletionSuggested: z.boolean().openapi({ description: "Ein Löschvorschlag liegt vor" }),
    neededFor: z.string().nullable().openapi({
      description:
        "„Gebraucht für“ (ADR 0028): der Zweck, sonst `null`; auch außerhalb des Zustands `needed` gesetzt",
    }),
    url: z.string().openapi({ description: "Asset bzw. Kontaktabzug in der Web-UI" }),
  })
  .openapi("CastEntry");

/** Die Einträge je Zustand, alle sechs (`CAST_STATES`); `Cast.counts` und `CastCount.counts` in core. */
const castStateCounts = z.object({
  waiting: z.number().int(),
  new: z.number().int(),
  in_game: z.number().int(),
  needed: z.number().int(),
  left_game: z.number().int(),
  never: z.number().int(),
});

export const CastSchema = z
  .object({
    items: z.array(CastEntrySchema),
    nextCursor: z
      .string()
      .nullable()
      .openapi({ description: "Nächste Seite (als `cursor`); `null` auf der letzten" }),
    counts: castStateCounts.openapi({
      description: "Einträge je Zustand; folgen `type`, aber nicht `state`",
    }),
    asOf: z.string().openapi({
      description:
        "1 ms vor dem Beginn der Abfrage: der Wert, den „Alles gesehen“ als `until` an `PUT /projects/{project}/seen` gibt",
    }),
    seenAt: z
      .string()
      .nullable()
      .openapi({ description: "Letzter Durchgang des Benutzers in diesem Projekt; `null` ohne" }),
    syncedAt: z
      .string()
      .nullable()
      .openapi({ description: "Letzter `kiste sync` des Projekts; `null`: nie" }),
  })
  .openapi("Cast");

export const toCastDto = (
  cast: Cast,
  projectSlug: string,
  publicUrl: string,
): z.infer<typeof CastSchema> => ({
  items: cast.items.map(
    (e: CastEntry): z.infer<typeof CastEntrySchema> => ({
      kind: e.kind,
      assetId: e.assetId,
      ref: e.ref,
      slug: e.slug,
      name: e.name,
      type: e.type,
      currentVersion: e.currentVersion,
      status: e.status,
      thumbnailSha256: e.thumbnailSha256,
      creator: e.creator,
      state: e.state,
      reasons: e.reasons,
      waitingRef: e.waitingRef,
      changedAt: e.changedAt.toISOString(),
      usage: { ...e.usage, until: e.usage.until?.toISOString() ?? null },
      compareVersion: e.compareVersion,
      runs: e.runs,
      currentRun: e.currentRun,
      note: e.note,
      deletionSuggested: e.deletionSuggested,
      neededFor: e.neededFor,
      url: assetWebUrl(publicUrl, { kind: e.kind, projectSlug, slug: e.slug }),
    }),
  ),
  nextCursor: cast.nextCursor,
  counts: cast.counts,
  asOf: cast.asOf.toISOString(),
  seenAt: cast.seenAt?.toISOString() ?? null,
  syncedAt: cast.syncedAt?.toISOString() ?? null,
});

/** Query von `GET /projects/{project}/cast`. */
export const CastQuery = z.object({
  state: CastState.optional().openapi({
    description: "Nur dieser Zustand; `counts` bleiben die aller Zustände",
  }),
  type: AssetType.optional().openapi({ description: "Nur dieser Typ; gilt auch für `counts`" }),
  cursor: z.string().max(500).optional().openapi({
    description: "`nextCursor` der vorigen Seite; `state` und `type` wie bei der ersten Seite",
  }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(CAST_MAX_PAGE_SIZE)
    .default(CAST_PAGE_SIZE)
    .openapi({ description: "Einträge je Seite" }),
});

export const CastSeenBody = z
  .object({
    until: z.iso.datetime({ offset: true }).openapi({
      description:
        "ISO-Zeitpunkt, meist `asOf` der Liste: was sich danach änderte, bleibt neu. Ein späterer als jetzt zählt als jetzt, ein früherer als der bisherige ändert nichts",
      example: "2026-11-28T09:00:00.000Z",
    }),
  })
  .strict()
  .openapi("CastSeenBody");

export const CastSeenSchema = z
  .object({
    seenAt: z.string().openapi({ description: "Der gespeicherte letzte Durchgang" }),
  })
  .openapi("CastSeen");

export const NeededInput = z
  .object({
    purpose: z.string().trim().min(1).max(NEEDED_PURPOSE_MAX_LENGTH).openapi({
      description:
        "Wofür das Asset außerhalb des Spiels gebraucht wird, kurz und frei (z. B. `itch`, `website`, `social`)",
      example: "itch",
    }),
  })
  .strict()
  .openapi("NeededInput");

export const CastTrashBody = z
  .object({
    state: z
      .enum(["left_game", "never"])
      .openapi({ description: "Welcher Zustand der Besetzung aufgeräumt wird" }),
    type: AssetType.optional().openapi({ description: "Nur dieser Typ, wie `type` der Besetzung" }),
  })
  .strict()
  .openapi("CastTrashBody");

export const CastTrashSchema = z
  .object({
    trashed: z
      .number()
      .int()
      .openapi({ description: "So viele Assets liegen jetzt im Papierkorb (ohne ihre Läufe)" }),
  })
  .openapi("CastTrash");

export const CastCountsSchema = z
  .object({
    items: z.array(
      z.object({
        projectId: z.string(),
        projectSlug: Slug,
        counts: castStateCounts.openapi({
          description:
            "Einträge je Zustand für den Benutzer, alle sechs, ohne `type`: dieselben wie `counts` von `GET /projects/{project}/cast` ohne `type` und `state`",
        }),
        syncedAt: z.string().nullable().openapi({
          description:
            "Letzter `kiste sync` des Projekts; `null`: nie abgeglichen (dann sagen `in_game`, `left_game` und `never` nichts über das Spiel)",
        }),
      }),
    ),
  })
  .openapi("CastCounts");

export const toCastCountsDto = (counts: CastCount[]): z.infer<typeof CastCountsSchema> => ({
  items: counts.map((c) => ({
    projectId: c.projectId,
    projectSlug: c.projectSlug,
    counts: c.counts,
    syncedAt: c.syncedAt?.toISOString() ?? null,
  })),
});

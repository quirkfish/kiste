// API-Schemas, die mehrere Routen teilen.
import { z } from "@hono/zod-openapi";
import {
  ASSET_KINDS,
  ASSET_TYPES,
  CANDIDATE_MARKS,
  COMMENT_STATES,
  PREVIEW_GLB_KIND,
  SET_PREVIEW_SIZE,
  STATUS_REASON_MAX_LENGTH,
  TOKEN_NAME_MAX_LENGTH,
  TOKEN_SCOPES,
  USER_KINDS,
  VERSION_STATUSES,
} from "@kiste/core";
import type {
  ApiToken,
  Asset,
  Candidate,
  CandidateSet,
  Comment,
  StatusChange,
  Version,
} from "@kiste/core/db";
import { Description, Slug } from "./openapi.ts";

export const AssetType = z.enum(ASSET_TYPES).openapi("AssetType");
export const AssetKind = z.enum(ASSET_KINDS).openapi("AssetKind", {
  description:
    "`asset`: normales Asset; `candidate_set`: Kandidaten-Set, dessen Versionen die Kandidaten sind",
});
export const CandidateMark = z.enum(CANDIDATE_MARKS).openapi("CandidateMark");
export const VersionStatus = z.enum(VERSION_STATUSES).openapi("VersionStatus");
export const CommentState = z.enum(COMMENT_STATES).openapi("CommentState");

/**
 * Benanntes Schema oder `null`. `.nullable()` an einem benannten Schema machte die Komponente selbst nullable
 * (zod-to-openapi übernimmt den Namen in die Hülle), daher als Union mit `null`.
 */
const orNull = <T extends z.ZodType>(schema: T, description: string) =>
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
    archivedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Asset");

export const toAssetDto = (a: Asset): z.infer<typeof AssetSchema> => ({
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
  archivedAt: a.archivedAt?.toISOString() ?? null,
  createdAt: a.createdAt.toISOString(),
  updatedAt: a.updatedAt.toISOString(),
});

export const Json = z.record(z.string(), z.unknown());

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
        description: `Art der Rendition, frei wählbar. Feste Bedeutung haben \`thumb-256\` und \`thumb-1024\` (Thumbnails; fehlen sie, erzeugt der Server sie aus Bildern) sowie \`${PREVIEW_GLB_KIND}\`: die 3D-Vorschau der Version als \`.glb\`, z. B. zu einer \`.blend\`-Hauptdatei. Der 3D-Viewer zeigt sie, wenn die Hauptdatei selbst kein glTF ist.`,
      }),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .openapi("RenditionInput");

export const RenditionSchema = RenditionInput.extend({
  source: z.enum(["generated", "uploaded"]),
  size: z.number().int(),
  mime: z.string(),
}).openapi("Rendition");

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
        "Freie Metadaten und `auto` (automatisch ausgelesen: Bildgröße, KI-Herkunft, Kennzahlen eines 3D-Modells). `auto.raw`, die unveränderten PNG-Textchunks (bei ComfyUI der ganze Workflow), liefert nur der Abruf einer einzelnen Version (`GET /assets/{id}/versions/{n}`); in Listen (Versionen, Kandidaten) fehlt es, damit sie klein bleiben.",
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
  state: c.state,
  mentions: c.mentions,
  resolvedBy: c.resolvedBy,
  resolvedAt: c.resolvedAt?.toISOString() ?? null,
  resolvedInVersion: c.resolvedInVersion,
  createdAt: c.createdAt.toISOString(),
  editedAt: c.editedAt?.toISOString() ?? null,
});

export const CandidateSetSchema = AssetSchema.extend({
  provenance: Json.openapi({
    description:
      "Gemeinsame Herkunft aller Kandidaten (z. B. Werkzeug, Workflow); geht beim Anlegen in jeden Kandidaten ein",
  }),
  counts: z
    .object({
      none: z.number().int(),
      favorite: z.number().int(),
      rejected: z.number().int(),
      total: z.number().int(),
      promoted: z.number().int().openapi({ description: "Davon übernommen" }),
    })
    .openapi({ description: "Anzahl der Kandidaten je Markierung" }),
  creator: orNull(
    UserRef,
    "Wer das Set angelegt hat. Ein Set hat keinen eigenen Ersteller, es ist der des ersten Kandidaten; `null` ohne Kandidaten oder wenn dieser ohne Benutzer entstand (Admin-Token)",
  ),
  previewSha256s: z
    .array(z.string())
    .max(SET_PREVIEW_SIZE)
    .openapi({
      description: `SHA-256 der Rendition \`thumb-256\` (Download über /blobs/{sha256}) der ersten Kandidaten, die eins haben, höchstens ${SET_PREVIEW_SIZE}, nach Nummer: die Vorschau einer Karte in der Liste, ohne dass sie die Kandidaten laden muss`,
    }),
}).openapi("CandidateSet");

export const toCandidateSetDto = (s: CandidateSet): z.infer<typeof CandidateSetSchema> => ({
  ...toAssetDto(s),
  provenance: s.sharedProvenance ?? {},
  counts: s.counts,
  creator: s.creator,
  previewSha256s: s.previewSha256s,
});

export const CandidateSchema = VersionSchema.extend({
  mark: CandidateMark,
  markedBy: orNull(
    UserRef,
    "Wer zuletzt markiert hat; `null` ohne Markierung oder beim Admin-Token",
  ),
  markedAt: z.string().nullable(),
  promoted: z
    .object({
      versionId: z.string(),
      assetId: z.string(),
      ref: z.string().openapi({ description: "`projekt/asset`", example: "space-boys/anker" }),
      version: z.number().int().openapi({ description: "Nummer der entstandenen Version" }),
    })
    .nullable()
    .openapi({
      description: "Die Version, die beim Übernehmen entstand; `null`, solange nicht übernommen",
    }),
  thumbnailSha256: z.string().nullable().openapi({
    description:
      "SHA-256 der Rendition `thumb-256` (Download über /blobs/{sha256}); `null`, solange es keine gibt",
  }),
}).openapi("Candidate", {
  description:
    "Ein Kandidat ist eine Version des Sets (`assetId` ist die Set-ID, `id` die Kandidaten-ID); Dateien, Renditions und Kommentare laufen über die Versions-Routen des Sets. Seine `metadata` hat kein `auto.raw`; die vollständigen Metadaten liefert `GET /assets/{id}/versions/{n}` mit der Kandidaten-Nummer.",
});

export const toCandidateDto = (c: Candidate): z.infer<typeof CandidateSchema> => ({
  ...toVersionDto(c),
  mark: c.mark,
  markedBy: c.markedBy,
  markedAt: c.markedAt?.toISOString() ?? null,
  promoted: c.promoted,
  thumbnailSha256: c.thumbnailSha256,
});

export const TokenScope = z.enum(TOKEN_SCOPES).openapi("TokenScope", {
  description:
    "`read`: lesen; `write`: anlegen, hochladen, ändern, Status setzen, markieren, übernehmen; `comment`: kommentieren",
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

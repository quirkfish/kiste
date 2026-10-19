// API-Schemas, die mehrere Routen teilen.
import { z } from "@hono/zod-openapi";
import { ASSET_TYPES, PREVIEW_GLB_KIND, VERSION_STATUSES } from "@kiste/core";
import type { Asset, Version } from "@kiste/core/db";
import { Description, Slug } from "./openapi.ts";

export const AssetType = z.enum(ASSET_TYPES).openapi("AssetType");
export const VersionStatus = z.enum(VERSION_STATUSES).openapi("VersionStatus");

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
    type: AssetType,
    typeAuto: z
      .boolean()
      .openapi({ description: "Typ folgt der Hauptdatei der aktuellen Version" }),
    tags: z.array(z.string()).openapi({ example: ["stil/lowpoly", "schiff"] }),
    status: VersionStatus.nullable().openapi({ description: "Status der aktuellen Version" }),
    currentVersion: z.number().int().nullable(),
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
  type: a.type,
  typeAuto: a.typeAuto,
  tags: a.tags,
  status: a.status,
  currentVersion: a.currentVersion,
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
    metadata: Json,
    provenance: Json,
    createdBy: z.string().nullable(),
    creator: z
      .object({
        id: z.string(),
        handle: z.string(),
        name: z.string(),
        kind: z.enum(["human", "agent"]),
      })
      .nullable()
      .openapi({
        description:
          "Wer die Version angelegt hat, Mensch oder Agent; `null`, wenn sie ohne Benutzer entstand (Admin-Token)",
      }),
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

// Upload intents (F-61, ADR 0009): what becomes of a file that arrives later without authentication via a presigned
// URL. Signing and the HTTP side live in the server, redeeming including creating the version in `versions.ts`.
import { and, eq, isNull } from "drizzle-orm";
import { DomainError, type IssuerKind, newId } from "../index.ts";
import {
  type AssetInput,
  type BlobReach,
  checkVersionInput,
  getProject,
  missingBlobs,
  owningProjectId,
  type RenditionInput,
} from "./catalog.ts";
import type { Conn } from "./index.ts";
import { assets, projects, uploadIntents, versions } from "./schema.ts";

/** How long an upload URL is valid from the creation of the intent. */
export const UPLOAD_INTENT_TTL_MS = 60 * 60 * 1000;

/**
 * Target on creation: a new version of an asset (for a candidate set a candidate, as with `POST /assets/{id}/versions`),
 * a new asset in a project (ID or slug), a candidate of a set or a bare blob without a project, say a rendition whose
 * SHA-256 is then in the `renditions` of another intent.
 */
export type UploadTargetInput =
  | { kind: "version"; assetId: string }
  | ({ kind: "asset" } & AssetInput)
  | { kind: "candidate"; setId: string }
  | { kind: "blob" };

/** Stored target: the project of a new asset as an ID, so a later new slug changes nothing. */
export type UploadTarget =
  | { kind: "version"; assetId: string }
  | ({ kind: "asset"; projectId: string } & Omit<AssetInput, "project">)
  | { kind: "candidate"; setId: string }
  | { kind: "blob" };

/** Targets that lie in a project; only they have a 404 and a role check in the project. */
export type ProjectUploadTarget = Exclude<UploadTarget, { kind: "blob" }>;

export type UploadIntent = typeof uploadIntents.$inferSelect;

export type UploadIntentInput = {
  target: UploadTargetInput;
  /** Path of the uploaded file in the version, e.g. `image.png`. */
  path: string;
  mime?: string;
  note?: string;
  metadata?: Record<string, unknown>;
  provenance?: Record<string, unknown>;
  /** Supplied renditions as already uploaded blobs. */
  renditions?: RenditionInput[];
  /** What the intent is created with; `issuedBy` and `tokenId` must match it. */
  issuerKind: IssuerKind;
  /** User who creates the intent; `null` for the admin token. */
  issuedBy: string | null;
  /** Token they create it with; `null` for session and admin token. */
  tokenId: string | null;
  /** Session they create it with (`getSession(…).ref`); missing or `null` for token and admin token. */
  sessionRef?: string | null;
  /** The issuer's reach for `renditions` (#34): only blobs they may read; without it any known blob. Not stored. */
  blobReach?: BlobReach;
};

/**
 * Whether user, token and session match the kind of issuer (see `ISSUER_KINDS`). A session issuer needs its session
 * (ADR 0009: signing out ends the URL); a missing `sessionRef` counts as `null`.
 */
export function issuerConsistent(issuer: {
  kind: string;
  userId: string | null;
  tokenId: string | null;
  sessionRef?: string | null;
}): boolean {
  const session = issuer.sessionRef ?? null;
  switch (issuer.kind) {
    case "admin":
      return issuer.userId === null && issuer.tokenId === null && session === null;
    case "session":
      return issuer.userId !== null && issuer.tokenId === null && session !== null;
    case "token":
      return issuer.userId !== null && issuer.tokenId !== null && session === null;
    default:
      return false;
  }
}

/** The messages of the REST routes for an unknown target. */
const NOT_FOUND = {
  version: "Asset not found",
  asset: "Project not found",
  candidate: "Candidate set not found",
} as const;

/** The REST route's message for an unknown target of this kind. */
export const uploadTargetNotFound = (kind: ProjectUploadTarget["kind"]) => NOT_FOUND[kind];

/**
 * Project of a request's target before the intent exists (for the role check, ADR 0016): `asset` the project in the
 * target, `version` that of the asset, `candidate` that of the set; `undefined` if the target does not exist. A blob has
 * no project, so `undefined` here too (fail closed): only the floor rule applies to it, which the caller checks itself.
 */
export function uploadInputProject(db: Conn, input: UploadTargetInput): string | undefined {
  switch (input.kind) {
    case "asset":
      return owningProjectId(db, "project", input.project);
    case "version":
      return owningProjectId(db, "asset", input.assetId);
    case "candidate":
      return owningProjectId(db, "candidate_set", input.setId);
    case "blob":
      return undefined;
  }
}

/**
 * Project of the target as it is now (an asset may have moved); `undefined` if the target does not exist, and for a blob
 * (no project; whoever redeems it checks the floor rule, see `uploadInputProject`).
 */
export function uploadTargetProject(db: Conn, target: UploadTarget): string | undefined {
  switch (target.kind) {
    case "version":
      return owningProjectId(db, "asset", target.assetId);
    case "asset":
      return owningProjectId(db, "project", target.projectId);
    case "candidate":
      return owningProjectId(db, "candidate_set", target.setId);
    case "blob":
      return undefined;
  }
}

function resolveTarget(
  db: Conn,
  input: UploadTargetInput,
  allowed?: readonly string[],
): UploadTarget {
  if (input.kind === "blob") return { kind: "blob" };
  if (input.kind === "asset") {
    const { kind, project, ...asset } = input;
    return { kind, projectId: getProject(db, project, allowed).id, ...asset };
  }
  const target: ProjectUploadTarget =
    input.kind === "version"
      ? { kind: "version", assetId: input.assetId }
      : { kind: "candidate", setId: input.setId };
  const projectId = uploadTargetProject(db, target);
  if (projectId === undefined || (allowed && !allowed.includes(projectId))) {
    throw new DomainError("not_found", NOT_FOUND[target.kind]);
  }
  return target;
}

/** What only a version carries; together with the target `blob` an error instead of silently dropped. */
const VERSION_ONLY = ["note", "metadata", "provenance", "renditions"] as const;

/**
 * Creates an upload intent, valid for `UPLOAD_INTENT_TTL_MS`. The target must exist; with `allowed` (allowed projects of
 * a token, ADR 0008) one from another project counts as not found, with the REST route's message. Path, renditions and
 * the checked metadata (`spritesheet`, `checks`, `model`) are checked here already, so an error does not show up only
 * after the upload. For target `blob` there is no project (the caller checks the role with the floor rule); `path` then
 * only names the file, and note, metadata, provenance or renditions are `invalid`.
 */
export function createUploadIntent(
  db: Conn,
  input: UploadIntentInput,
  allowed?: readonly string[],
  now = new Date(),
): UploadIntent {
  const issuer = {
    kind: input.issuerKind,
    userId: input.issuedBy,
    tokenId: input.tokenId,
    sessionRef: input.sessionRef ?? null,
  };
  if (!issuerConsistent(issuer))
    throw new Error(`Issuer does not fit together: ${JSON.stringify(issuer)}`);
  if (input.target.kind === "blob") {
    const given = VERSION_ONLY.filter((field) => input[field] !== undefined);
    if (given.length > 0) {
      throw new DomainError(
        "invalid",
        `Target blob has no version; not allowed: ${given.join(", ")}`,
      );
    }
  }
  const target = resolveTarget(db, input.target, allowed);
  const renditions = input.renditions ?? [];
  // The main file's blob comes only with the upload; it does not count for checking path and renditions.
  checkVersionInput({
    files: [{ path: input.path, sha256: "", role: "main" }],
    renditions,
    metadata: input.metadata,
    provenance: input.provenance,
  });
  const missing = missingBlobs(db, [{ files: [], renditions, blobReach: input.blobReach }]);
  if (missing.length > 0) {
    throw new DomainError("invalid", `Unknown blobs: ${missing.join(", ")}`);
  }
  return db
    .insert(uploadIntents)
    .values({
      id: newId(),
      target,
      path: input.path,
      mime: input.mime ?? null,
      note: input.note ?? "",
      metadata: input.metadata ?? {},
      provenance: input.provenance ?? {},
      renditions,
      issuerKind: input.issuerKind,
      issuedBy: input.issuedBy,
      tokenId: input.tokenId,
      sessionRef: input.sessionRef ?? null,
      expiresAt: new Date(now.getTime() + UPLOAD_INTENT_TTL_MS),
      createdAt: now,
    })
    .returning()
    .get();
}

export function getUploadIntent(db: Conn, id: string): UploadIntent | undefined {
  return db.select().from(uploadIntents).where(eq(uploadIntents.id, id)).get();
}

/**
 * Marks the intent as used if it is not yet, in one statement: of two simultaneous calls exactly one gets the intent,
 * the other `undefined`. The caller checks the expiry at the start of the upload.
 */
export function claimUploadIntent(
  db: Conn,
  id: string,
  now = new Date(),
): UploadIntent | undefined {
  return db
    .update(uploadIntents)
    .set({ usedAt: now })
    .where(and(eq(uploadIntents.id, id), isNull(uploadIntents.usedAt)))
    .returning()
    .get();
}

/** Records which version (or which candidate) redeeming the intent created; in its transaction. */
export function setUploadIntentVersion(db: Conn, id: string, versionId: string): void {
  db.update(uploadIntents).set({ versionId }).where(eq(uploadIntents.id, id)).run();
}

/**
 * What redeeming an intent created, as it is now: a version or, in a candidate set, a candidate (`assetId` is then the
 * set ID), with the reference `project/asset` and the project for the rights check. `undefined` while the intent is
 * unused, and for intents used before results were recorded.
 */
export function uploadIntentResult(
  db: Conn,
  intent: UploadIntent,
):
  | {
      kind: "version" | "candidate";
      versionId: string;
      assetId: string;
      ref: string;
      number: number;
      projectId: string;
    }
  | undefined {
  if (!intent.versionId) return undefined;
  const row = db
    .select({
      versionId: versions.id,
      assetId: versions.assetId,
      number: versions.number,
      kind: assets.kind,
      slug: assets.slug,
      projectId: assets.projectId,
      projectSlug: projects.slug,
    })
    .from(versions)
    .innerJoin(assets, eq(assets.id, versions.assetId))
    .innerJoin(projects, eq(projects.id, assets.projectId))
    .where(eq(versions.id, intent.versionId))
    .get();
  if (!row) return undefined;
  return {
    kind: row.kind === "candidate_set" ? "candidate" : "version",
    versionId: row.versionId,
    assetId: row.assetId,
    ref: `${row.projectSlug}/${row.slug}`,
    number: row.number,
    projectId: row.projectId,
  };
}

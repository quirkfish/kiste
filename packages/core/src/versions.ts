// Creating versions and queueing their jobs: one path for the REST routes, upload intents (ADR 0009) and MCP.
import { eq } from "drizzle-orm";
import {
  type Asset,
  type AssetInput,
  addCandidates,
  assetCreatedEvent,
  assetTarget,
  type BlobReach,
  type Candidate,
  type CandidateActor,
  type Conn,
  claimUploadIntent,
  createAssetWithVersion,
  createVersion,
  type DecisionInput,
  decideSet,
  type PickResult,
  type PromoteTarget,
  promoteCandidates,
  readableBlobs,
  recordAudit,
  registerBlob,
  schema,
  setFavorite,
  setUploadIntentVersion,
  type UploadIntent,
  uploadedBlobView,
  type Version,
  type VersionInput,
  versionTarget,
} from "./db/index.ts";
import { type AuditContext, DomainError } from "./index.ts";
import { enqueueVersionJobs } from "./jobs.ts";

const { assets } = schema;

/** What is created: a new version of an asset, a new asset with its first version, or candidates of a set. */
export type VersionTarget =
  | { kind: "version"; assetId: string; version: VersionInput }
  | { kind: "asset"; asset: AssetInput; version: VersionInput }
  | { kind: "candidates"; setId: string; candidates: VersionInput[] };

export type CreatedVersions =
  | { kind: "version"; version: Version }
  | { kind: "asset"; asset: Asset; version: Version }
  | { kind: "candidates"; candidates: Candidate[] };

/** The result for target `T`; for a target of unknown kind the whole union. */
export type Created<T extends VersionTarget> = Extract<CreatedVersions, { kind: T["kind"] }>;

function insert(db: Conn, target: VersionTarget, createdBy?: string): CreatedVersions {
  switch (target.kind) {
    case "version":
      return {
        kind: "version",
        version: createVersion(db, { ...target.version, assetId: target.assetId, createdBy }),
      };
    case "asset": {
      const { asset, version } = createAssetWithVersion(db, target.asset, {
        ...target.version,
        createdBy,
      });
      return { kind: "asset", asset, version };
    }
    case "candidates":
      return {
        kind: "candidates",
        candidates: addCandidates(db, target.setId, target.candidates, createdBy),
      };
  }
}

/** `candidates.added` for new candidates of a set: one row per call, however many. */
function candidatesAdded(db: Conn, setId: string, numbers: number[]) {
  return {
    action: "candidates.added" as const,
    ...assetTarget(db, setId),
    details: {
      count: numbers.length,
      firstNumber: Math.min(...numbers),
      lastNumber: Math.max(...numbers),
    },
  };
}

/** `version.created` for a new version of an asset; `intentId` when an upload URL is redeemed. */
function versionCreated(db: Conn, version: Version, intentId?: string) {
  const main = version.files.find((f) => f.role === "main");
  if (!main) throw new Error(`Version ${version.id} without a main file`);
  return {
    action: "version.created" as const,
    ...versionTarget(db, version.assetId, version.number),
    details: {
      number: version.number,
      mainPath: main.path,
      sha256: main.sha256,
      size: main.size,
      ...(intentId ? { intentId } : {}),
    },
  };
}

/**
 * The audit log rows for what `insert` created: target `version` on an asset `version.created`, on a candidate set
 * `candidates.added`; target `asset` `asset.created` and `version.created`; target `candidates` one row
 * `candidates.added`. The nested functions get no context: one operation, one row per action.
 */
function recordCreated(
  db: Conn,
  created: CreatedVersions,
  audit: AuditContext | undefined,
  intentId?: string,
) {
  if (!audit) return;
  switch (created.kind) {
    case "candidates": {
      const [first] = created.candidates;
      if (!first) return;
      const numbers = created.candidates.map((c) => c.number);
      recordAudit(db, audit, () => candidatesAdded(db, first.assetId, numbers));
      return;
    }
    case "asset":
      recordAudit(db, audit, () => assetCreatedEvent(db, created.asset));
      recordAudit(db, audit, () => versionCreated(db, created.version, intentId));
      return;
    case "version": {
      const { version } = created;
      const kind = db
        .select({ kind: assets.kind })
        .from(assets)
        .where(eq(assets.id, version.assetId))
        .get()?.kind;
      recordAudit(db, audit, () =>
        kind === "candidate_set"
          ? candidatesAdded(db, version.assetId, [version.number])
          : versionCreated(db, version, intentId),
      );
      return;
    }
  }
}

/** `createVersions` with the ID of the redeemed upload intent for `version.created`. */
function createVersionsIn<T extends VersionTarget>(
  db: Conn,
  target: T,
  createdBy: string | undefined,
  audit: AuditContext | undefined,
  intentId?: string,
): Created<T> {
  return db.transaction((tx) => {
    const created = insert(tx, target, createdBy);
    const versions = created.kind === "candidates" ? created.candidates : [created.version];
    for (const version of versions) enqueueVersionJobs(tx, version.id);
    recordCreated(tx, created, audit, intentId);
    // `insert` returns the target's kind; TypeScript does not connect `T["kind"]` and the result on its own.
    return created as Created<T>;
  });
}

/**
 * Creates what `target` describes and queues the jobs for every new version (metadata, missing thumbnails), all in one
 * transaction: if something fails, there is neither a version nor a job. With a candidate set as `version` target a
 * candidate is created (see `insertVersion`). `createdBy` is the acting user, empty for the admin token. `audit`: the
 * audit log rows in the same transaction (see `recordCreated`).
 */
export function createVersions<T extends VersionTarget>(
  db: Conn,
  target: T,
  createdBy?: string,
  audit?: AuditContext,
): Created<T> {
  return createVersionsIn(db, target, createdBy, audit);
}

/**
 * Promotes candidates (`promoteCandidates`) and queues the jobs for every new version, in one transaction like
 * `createVersions`. The thumbnails are mostly there already (copied); if they are missing because the candidate's job
 * had not finished, the job catches up for the new version.
 */
export function promote(
  db: Conn,
  actor: CandidateActor,
  setId: string,
  input: { ids: string[]; target: PromoteTarget },
): { asset: Asset; versions: Version[] } {
  return db.transaction((tx) => {
    const result = promoteCandidates(tx, actor, setId, input);
    for (const version of result.versions) enqueueVersionJobs(tx, version.id);
    return result;
  });
}

/**
 * The agent sets its favorite (`setFavorite`, ADR 0020) and, if the candidate becomes a new version of the target,
 * queues its jobs, in one transaction like `promote`.
 */
export function favorite(
  db: Conn,
  actor: CandidateActor,
  setId: string,
  number: number,
): PickResult {
  return db.transaction((tx) => {
    const result = setFavorite(tx, actor, setId, number);
    for (const id of result.createdVersionIds) enqueueVersionJobs(tx, id);
    return result;
  });
}

/** A human decides on the set (`decideSet`, ADR 0020); jobs as with `favorite`. */
export function decide(
  db: Conn,
  actor: CandidateActor,
  setId: string,
  input: DecisionInput,
): PickResult {
  return db.transaction((tx) => {
    const result = decideSet(tx, actor, setId, input);
    for (const id of result.createdVersionIds) enqueueVersionJobs(tx, id);
    return result;
  });
}

/** What redeeming an upload intent produced: what `createVersions` created or, for target `blob`, only the blob. */
export type FulfilledUpload =
  CreatedVersions | { kind: "blob"; blob: { sha256: string; size: number; mime: string } };

/** The target of an upload intent (except `blob`) with the uploaded file as main file. */
function uploadTarget(
  intent: UploadIntent,
  target: Exclude<UploadIntent["target"], { kind: "blob" }>,
  blob: { sha256: string; mime: string | null | undefined },
  blobReach: BlobReach | undefined,
): VersionTarget {
  const version: VersionInput = {
    blobReach,
    // The type this upload declared, not that of an earlier upload of the same bytes (#31).
    files: [{ path: intent.path, sha256: blob.sha256, role: "main", mime: blob.mime }],
    renditions: intent.renditions,
    note: intent.note,
    metadata: intent.metadata,
    provenance: intent.provenance,
  };
  switch (target.kind) {
    case "version":
      return { kind: "version", assetId: target.assetId, version };
    case "asset": {
      const { kind: _, projectId, ...asset } = target;
      return { kind: "asset", asset: { ...asset, project: projectId }, version };
    }
    case "candidate":
      return { kind: "candidates", setId: target.setId, candidates: [version] };
  }
}

/**
 * Redeems an upload intent (ADR 0009), all in one transaction: atomically mark the intent as used, check that it was
 * still valid at `startedAt` (start of the upload), let `authorize` check the issuer's rights (throws if they are no
 * longer allowed), register the blob, create what the intent describes, with jobs, and finally let `upload.commit` put
 * the file into storage (`StagedBlob`). `authorize` returns the issuer's `BlobReach` as of now: the intent's renditions
 * must still be blobs the issuer may read (#34). If something fails before that, the intent stays unused and the file never
 * reaches storage; if `commit` fails, there is no version. Of two redemptions exactly one wins; the other and every
 * later one gives `forbidden` (`url_used`), an expired one `url_expired`. The intent remembers the created version
 * (`uploadIntentResult`) so a later `url_used` can name it. `audit`: context of the issuer (`via = presigned`); the
 * rows are in the audit log with `intentId` before `commit`.
 *
 * For target `blob` only the blob is created: no version, no jobs, no `setUploadIntentVersion` (so no `details` for
 * `url_used`) and no audit log row, as with `PUT /blobs` (ADR 0018).
 */
export function fulfilUploadIntent(
  db: Conn,
  id: string,
  upload: { sha256: string; size: number; mime: string | null | undefined; commit: () => void },
  authorize: (intent: UploadIntent) => BlobReach | undefined,
  startedAt: Date,
  now = new Date(),
  audit?: AuditContext,
): FulfilledUpload {
  const { commit, ...blob } = upload;
  return db.transaction((tx) => {
    const intent = claimUploadIntent(tx, id, now);
    if (!intent) throw new DomainError("forbidden", "The URL has already been used", "url_used");
    // An upload that began before the expiry may finish afterwards.
    if (intent.expiresAt <= startedAt) {
      throw new DomainError("forbidden", "The URL has expired", "url_expired");
    }
    const blobReach = authorize(intent);
    // Whether the issuer could read the blob before this upload: only then does the answer carry its stored type.
    const readableBefore =
      intent.target.kind === "blob" &&
      blobReach !== undefined &&
      readableBlobs(tx, [blob.sha256], blobReach).has(blob.sha256);
    // The issuer uploaded the file (#34): they may attach and read it by its SHA-256, also with target `blob`.
    const registered = registerBlob(tx, blob, {
      userId: intent.issuedBy,
      tokenId: intent.tokenId,
    });
    if (!registered) throw new Error(`Blob ${blob.sha256} not found after registering`);
    const { target } = intent;
    if (target.kind === "blob") {
      commit();
      return { kind: "blob", blob: uploadedBlobView(registered, blob.mime, readableBefore) };
    }
    const created = createVersionsIn(
      tx,
      uploadTarget(intent, target, blob, blobReach),
      intent.issuedBy ?? undefined,
      audit,
      id,
    );
    const [version] = created.kind === "candidates" ? created.candidates : [created.version];
    if (!version) throw new Error("Upload intent redeemed without a created version");
    setUploadIntentVersion(tx, id, version.id);
    commit();
    return created;
  });
}

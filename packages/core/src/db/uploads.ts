// Upload-Absichten (F-61, ADR 0009): Was aus einer Datei wird, die später ohne Anmeldung über eine vorsignierte URL
// kommt. Signieren und die HTTP-Seite liegen im Server, das Einlösen samt Anlegen der Version in `versions.ts`.
import { and, eq, isNull } from "drizzle-orm";
import { DomainError, type IssuerKind, newId } from "../index.ts";
import {
  type AssetInput,
  checkVersionInput,
  getProject,
  missingBlobs,
  owningProjectId,
  type RenditionInput,
} from "./catalog.ts";
import type { Conn } from "./index.ts";
import { assets, projects, uploadIntents, versions } from "./schema.ts";

/** So lange gilt eine Upload-URL ab dem Anlegen der Absicht. */
export const UPLOAD_INTENT_TTL_MS = 60 * 60 * 1000;

/**
 * Ziel beim Anlegen: neue Version eines Assets (bei einem Kandidaten-Set ein Kandidat, wie bei
 * `POST /assets/{id}/versions`), neues Asset in einem Projekt (ID oder Slug), Kandidat eines Sets oder ein reiner Blob
 * ohne Projekt (#182), etwa eine Rendition, deren SHA-256 danach in `renditions` einer anderen Absicht steht.
 */
export type UploadTargetInput =
  | { kind: "version"; assetId: string }
  | ({ kind: "asset" } & AssetInput)
  | { kind: "candidate"; setId: string }
  | { kind: "blob" };

/** Gespeichertes Ziel: das Projekt eines neuen Assets als ID, damit ein späterer neuer Slug nichts ändert. */
export type UploadTarget =
  | { kind: "version"; assetId: string }
  | ({ kind: "asset"; projectId: string } & Omit<AssetInput, "project">)
  | { kind: "candidate"; setId: string }
  | { kind: "blob" };

/** Ziele, die in einem Projekt liegen; nur für sie gibt es ein 404 und eine Rollenprüfung im Projekt. */
export type ProjectUploadTarget = Exclude<UploadTarget, { kind: "blob" }>;

export type UploadIntent = typeof uploadIntents.$inferSelect;

export type UploadIntentInput = {
  target: UploadTargetInput;
  /** Pfad der hochgeladenen Datei in der Version, z. B. `bild.png`. */
  path: string;
  mime?: string;
  note?: string;
  metadata?: Record<string, unknown>;
  provenance?: Record<string, unknown>;
  /** Mitgelieferte Renditions als schon hochgeladene Blobs. */
  renditions?: RenditionInput[];
  /** Womit die Absicht angelegt wird; `issuedBy` und `tokenId` müssen dazu passen. */
  issuerKind: IssuerKind;
  /** Benutzer, der die Absicht anlegt; `null` beim Admin-Token. */
  issuedBy: string | null;
  /** Token, mit dem er sie anlegt; `null` bei Session und Admin-Token. */
  tokenId: string | null;
};

/** Ob Benutzer und Token zur Art des Ausstellers passen (siehe `ISSUER_KINDS`). */
export function issuerConsistent(issuer: {
  kind: string;
  userId: string | null;
  tokenId: string | null;
}): boolean {
  switch (issuer.kind) {
    case "admin":
      return issuer.userId === null && issuer.tokenId === null;
    case "session":
      return issuer.userId !== null && issuer.tokenId === null;
    case "token":
      return issuer.userId !== null && issuer.tokenId !== null;
    default:
      return false;
  }
}

/** Die Meldungen der REST-Routen für ein unbekanntes Ziel. */
const NOT_FOUND = {
  version: "Asset nicht gefunden",
  asset: "Projekt nicht gefunden",
  candidate: "Kandidaten-Set nicht gefunden",
} as const;

/** Die Meldung der REST-Route für ein unbekanntes Ziel dieser Art. */
export const uploadTargetNotFound = (kind: ProjectUploadTarget["kind"]) => NOT_FOUND[kind];

/**
 * Projekt des Ziels einer Anfrage, bevor die Absicht entsteht (für die Rollenprüfung, ADR 0016): `asset` das Projekt im
 * Ziel, `version` das des Assets, `candidate` das des Sets; `undefined`, wenn es das Ziel nicht gibt. Ein Blob hat kein
 * Projekt, auch hier `undefined` (fail closed): Für ihn gilt allein die Boden-Regel, die der Aufrufer selbst prüft.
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
 * Projekt des Ziels, wie es jetzt ist (ein Asset kann umgezogen sein); `undefined`, wenn es das Ziel nicht gibt, und
 * für einen Blob (kein Projekt; wer ihn einlöst, prüft die Boden-Regel, siehe `uploadInputProject`).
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

/** Was nur eine Version trägt; zusammen mit dem Ziel `blob` ein Fehler statt still verworfen. */
const VERSION_ONLY = ["note", "metadata", "provenance", "renditions"] as const;

/**
 * Legt eine Upload-Absicht an, gültig `UPLOAD_INTENT_TTL_MS`. Das Ziel muss existieren; mit `allowed` (erlaubte
 * Projekte eines Tokens, ADR 0008) gilt eines aus einem anderen Projekt als nicht gefunden, mit der Meldung der
 * REST-Route. Pfad, Renditions und die geprüften Metadaten (`spritesheet`, `checks`, `model`) werden schon hier geprüft, damit ein Fehler nicht erst nach dem Upload auffällt.
 * Beim Ziel `blob` gibt es kein Projekt (die Rolle prüft der Aufrufer mit der Boden-Regel); `path` nennt dann nur die
 * Datei, und Notiz, Metadaten, Herkunft oder Renditions sind `invalid`.
 */
export function createUploadIntent(
  db: Conn,
  input: UploadIntentInput,
  allowed?: readonly string[],
  now = new Date(),
): UploadIntent {
  const issuer = { kind: input.issuerKind, userId: input.issuedBy, tokenId: input.tokenId };
  if (!issuerConsistent(issuer))
    throw new Error(`Aussteller passt nicht zusammen: ${JSON.stringify(issuer)}`);
  if (input.target.kind === "blob") {
    const given = VERSION_ONLY.filter((field) => input[field] !== undefined);
    if (given.length > 0) {
      throw new DomainError(
        "invalid",
        `Beim Ziel blob gibt es keine Version; nicht erlaubt: ${given.join(", ")}`,
      );
    }
  }
  const target = resolveTarget(db, input.target, allowed);
  const renditions = input.renditions ?? [];
  // Der Blob der Hauptdatei kommt erst mit dem Upload; für die Prüfung von Pfad und Renditions zählt er nicht.
  checkVersionInput({
    files: [{ path: input.path, sha256: "", role: "main" }],
    renditions,
    metadata: input.metadata,
  });
  const missing = missingBlobs(db, [{ files: [], renditions }]);
  if (missing.length > 0) {
    throw new DomainError("invalid", `Unbekannte Blobs: ${missing.join(", ")}`);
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
 * Markiert die Absicht als benutzt, wenn sie es noch nicht ist, in einer Anweisung: Von zwei gleichzeitigen Aufrufen
 * bekommt genau einer die Absicht, der andere `undefined`. Den Ablauf prüft der Aufrufer beim Beginn des Uploads.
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

/** Hält fest, welche Version (bzw. welchen Kandidaten) das Einlösen der Absicht angelegt hat; in dessen Transaktion. */
export function setUploadIntentVersion(db: Conn, id: string, versionId: string): void {
  db.update(uploadIntents).set({ versionId }).where(eq(uploadIntents.id, id)).run();
}

/**
 * Was das Einlösen einer Absicht angelegt hat, wie es jetzt ist: eine Version oder, in einem Kandidaten-Set, ein
 * Kandidat (`assetId` ist dann die Set-ID), mit der Referenz `projekt/asset` und dem Projekt für die Rechteprüfung.
 * `undefined`, solange die Absicht unbenutzt ist, und bei Absichten, die vor #56 benutzt wurden.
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

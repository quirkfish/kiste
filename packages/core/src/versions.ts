// Versionen anlegen und ihre Jobs einreihen: ein Weg für die REST-Routen, Upload-Absichten (ADR 0009) und MCP.
import { eq } from "drizzle-orm";
import {
  type Asset,
  type AssetInput,
  addCandidates,
  assetCreatedEvent,
  assetTarget,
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
  recordAudit,
  registerBlob,
  schema,
  setFavorite,
  setUploadIntentVersion,
  type UploadIntent,
  type Version,
  type VersionInput,
  versionTarget,
} from "./db/index.ts";
import { type AuditContext, DomainError } from "./index.ts";
import { enqueueVersionJobs } from "./jobs.ts";

const { assets } = schema;

/** Was entsteht: eine neue Version eines Assets, ein neues Asset mit erster Version oder Kandidaten eines Sets. */
export type VersionTarget =
  | { kind: "version"; assetId: string; version: VersionInput }
  | { kind: "asset"; asset: AssetInput; version: VersionInput }
  | { kind: "candidates"; setId: string; candidates: VersionInput[] };

export type CreatedVersions =
  | { kind: "version"; version: Version }
  | { kind: "asset"; asset: Asset; version: Version }
  | { kind: "candidates"; candidates: Candidate[] };

/** Das Ergebnis zum Ziel `T`; mit einem Ziel unbekannter Art die ganze Union. */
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

/** `candidates.added` für neue Kandidaten eines Sets: eine Zeile je Aufruf, gleich wie viele. */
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

/** `version.created` für eine neue Version eines Assets; `intentId` beim Einlösen einer Upload-URL. */
function versionCreated(db: Conn, version: Version, intentId?: string) {
  const main = version.files.find((f) => f.role === "main");
  if (!main) throw new Error(`Version ${version.id} ohne Hauptdatei`);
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
 * Die Zeilen im Audit-Log zu dem, was `insert` anlegte: Ziel `version` auf ein Asset `version.created`, auf ein
 * Kandidaten-Set `candidates.added`; Ziel `asset` `asset.created` und `version.created`; Ziel `candidates` eine Zeile
 * `candidates.added`. Die verschachtelten Funktionen bekommen keinen Kontext: ein Vorgang, eine Zeile je Aktion.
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

/** `createVersions` mit der ID der eingelösten Upload-Absicht für `version.created`. */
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
    // `insert` liefert die Art des Ziels; TypeScript verbindet `T["kind"]` und das Ergebnis nicht von selbst.
    return created as Created<T>;
  });
}

/**
 * Legt an, was `target` beschreibt, und reiht für jede neue Version die Jobs ein (Metadaten, fehlende Thumbnails), alles
 * in einer Transaktion: Scheitert etwas, gibt es weder Version noch Job. Bei einem Kandidaten-Set als `version`-Ziel
 * entsteht ein Kandidat (siehe `insertVersion`). `createdBy` ist der handelnde Benutzer, leer beim Admin-Token. `audit`:
 * die Zeilen im Audit-Log in derselben Transaktion (siehe `recordCreated`).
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
 * Übernimmt Kandidaten (`promoteCandidates`) und reiht für jede neue Version die Jobs ein, in einer Transaktion wie
 * `createVersions`. Die Thumbnails sind meist schon da (kopiert); fehlen sie, weil der Job des Kandidaten noch nicht
 * fertig war, holt der Job sie für die neue Version nach.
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
 * Der Agent setzt seinen Favoriten (`setFavorite`, ADR 0020) und, wenn der Kandidat dabei eine neue Version des Ziels
 * wird, reiht ihre Jobs ein, in einer Transaktion wie `promote`.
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

/** Ein Mensch entscheidet über das Set (`decideSet`, ADR 0020); Jobs wie bei `favorite`. */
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

/** Was das Einlösen einer Upload-Absicht ergab: was `createVersions` anlegte oder, beim Ziel `blob`, nur der Blob. */
export type FulfilledUpload =
  | CreatedVersions
  | { kind: "blob"; blob: { sha256: string; size: number; mime: string } };

/** Das Ziel einer Upload-Absicht (außer `blob`) mit der hochgeladenen Datei als Hauptdatei. */
function uploadTarget(
  intent: UploadIntent,
  target: Exclude<UploadIntent["target"], { kind: "blob" }>,
  sha256: string,
): VersionTarget {
  const version: VersionInput = {
    files: [{ path: intent.path, sha256, role: "main" }],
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
 * Löst eine Upload-Absicht ein (ADR 0009), alles in einer Transaktion: Absicht atomar als benutzt markieren, prüfen, dass
 * sie bei `startedAt` (Beginn des Uploads) noch galt, `authorize` die Rechte des Ausstellers prüfen lassen (wirft, wenn
 * er es nicht mehr darf), den Blob registrieren, anlegen, was die Absicht beschreibt, mit Jobs, und zuletzt
 * `upload.commit` die Datei in den Speicher legen lassen (`StagedBlob`). Scheitert etwas davor, bleibt die Absicht
 * unbenutzt und die Datei kommt nie in den Speicher; scheitert `commit`, gibt es keine Version. Von zwei Einlösungen
 * gewinnt genau eine; die andere und jede spätere ergibt `forbidden` (`url_used`), eine abgelaufene `url_expired`. Die
 * Absicht merkt sich die angelegte Version (`uploadIntentResult`), damit ein späteres `url_used` sie nennen kann.
 * `audit`: Kontext des Ausstellers (`via = presigned`); die Zeilen stehen mit `intentId` vor `commit` im Audit-Log.
 *
 * Beim Ziel `blob` (#182) entsteht nur der Blob: keine Version, keine Jobs, kein `setUploadIntentVersion` (also kein
 * `details` bei `url_used`) und keine Zeile im Audit-Log, wie bei `PUT /blobs` (ADR 0018).
 */
export function fulfilUploadIntent(
  db: Conn,
  id: string,
  upload: { sha256: string; size: number; mime: string | null | undefined; commit: () => void },
  authorize: (intent: UploadIntent) => void,
  startedAt: Date,
  now = new Date(),
  audit?: AuditContext,
): FulfilledUpload {
  const { commit, ...blob } = upload;
  return db.transaction((tx) => {
    const intent = claimUploadIntent(tx, id, now);
    if (!intent) throw new DomainError("forbidden", "Die URL wurde schon benutzt", "url_used");
    // Ein Upload, der vor dem Ablauf begann, darf danach fertig werden.
    if (intent.expiresAt <= startedAt) {
      throw new DomainError("forbidden", "Die URL ist abgelaufen", "url_expired");
    }
    authorize(intent);
    const registered = registerBlob(tx, blob);
    if (!registered) throw new Error(`Blob ${blob.sha256} nach dem Registrieren nicht gefunden`);
    const { target } = intent;
    if (target.kind === "blob") {
      commit();
      const { sha256, size, mime } = registered;
      return { kind: "blob", blob: { sha256, size, mime } };
    }
    const created = createVersionsIn(
      tx,
      uploadTarget(intent, target, blob.sha256),
      intent.issuedBy ?? undefined,
      audit,
      id,
    );
    const [version] = created.kind === "candidates" ? created.candidates : [created.version];
    if (!version) throw new Error("Upload-Absicht ohne angelegte Version eingelöst");
    setUploadIntentVersion(tx, id, version.id);
    commit();
    return created;
  });
}

// Versionen anlegen und ihre Jobs einreihen: ein Weg für die REST-Routen, Upload-Absichten (ADR 0009) und MCP.
import {
  type Asset,
  type AssetInput,
  addCandidates,
  type Candidate,
  type Conn,
  claimUploadIntent,
  createAssetWithVersion,
  createVersion,
  type PromoteTarget,
  promoteCandidates,
  registerBlob,
  setUploadIntentVersion,
  type UploadIntent,
  type Version,
  type VersionInput,
} from "./db/index.ts";
import { DomainError } from "./index.ts";
import { enqueueVersionJobs } from "./jobs.ts";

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

/**
 * Legt an, was `target` beschreibt, und reiht für jede neue Version die Jobs ein (Metadaten, fehlende Thumbnails), alles
 * in einer Transaktion: Scheitert etwas, gibt es weder Version noch Job. Bei einem Kandidaten-Set als `version`-Ziel
 * entsteht ein Kandidat (siehe `insertVersion`). `createdBy` ist der handelnde Benutzer, leer beim Admin-Token.
 */
export function createVersions<T extends VersionTarget>(
  db: Conn,
  target: T,
  createdBy?: string,
): Created<T> {
  return db.transaction((tx) => {
    const created = insert(tx, target, createdBy);
    const versions = created.kind === "candidates" ? created.candidates : [created.version];
    for (const version of versions) enqueueVersionJobs(tx, version.id);
    // `insert` liefert die Art des Ziels; TypeScript verbindet `T["kind"]` und das Ergebnis nicht von selbst.
    return created as Created<T>;
  });
}

/**
 * Übernimmt Kandidaten (`promoteCandidates`) und reiht für jede neue Version die Jobs ein, in einer Transaktion wie
 * `createVersions`. Die Thumbnails sind meist schon da (kopiert); fehlen sie, weil der Job des Kandidaten noch nicht
 * fertig war, holt der Job sie für die neue Version nach.
 */
export function promote(
  db: Conn,
  setId: string,
  input: { ids: string[]; target: PromoteTarget },
): { asset: Asset; versions: Version[] } {
  return db.transaction((tx) => {
    const result = promoteCandidates(tx, setId, input);
    for (const version of result.versions) enqueueVersionJobs(tx, version.id);
    return result;
  });
}

/** Das Ziel einer Upload-Absicht mit der hochgeladenen Datei als Hauptdatei. */
function uploadTarget(intent: UploadIntent, sha256: string): VersionTarget {
  const version: VersionInput = {
    files: [{ path: intent.path, sha256, role: "main" }],
    renditions: intent.renditions,
    note: intent.note,
    metadata: intent.metadata,
    provenance: intent.provenance,
  };
  const { target } = intent;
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
 */
export function fulfilUploadIntent(
  db: Conn,
  id: string,
  upload: { sha256: string; size: number; mime: string | null | undefined; commit: () => void },
  authorize: (intent: UploadIntent) => void,
  startedAt: Date,
  now = new Date(),
): CreatedVersions {
  const { commit, ...blob } = upload;
  return db.transaction((tx) => {
    const intent = claimUploadIntent(tx, id, now);
    if (!intent) throw new DomainError("forbidden", "Die URL wurde schon benutzt", "url_used");
    // Ein Upload, der vor dem Ablauf begann, darf danach fertig werden.
    if (intent.expiresAt <= startedAt) {
      throw new DomainError("forbidden", "Die URL ist abgelaufen", "url_expired");
    }
    authorize(intent);
    registerBlob(tx, blob);
    const created = createVersions(
      tx,
      uploadTarget(intent, blob.sha256),
      intent.issuedBy ?? undefined,
    );
    const [version] = created.kind === "candidates" ? created.candidates : [created.version];
    if (!version) throw new Error("Upload-Absicht ohne angelegte Version eingelöst");
    setUploadIntentVersion(tx, id, version.id);
    commit();
    return created;
  });
}

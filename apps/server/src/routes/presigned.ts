// Vorsignierte URLs (F-61, ADR 0009): Agenten übertragen Dateien per `curl`, ohne Token im Request und ohne JSON oder
// Base64. Ausstellen geht mit Anmeldung; Einlösen ohne, dafür mit Signatur, Ablauf und den Rechten des Ausstellers.
import { createRoute, z } from "@hono/zod-openapi";
import { DomainError, type TokenScope } from "@kiste/core";
import {
  createUploadIntent,
  type Db,
  getUploadIntent,
  getVersion,
  getVersionById,
  listRenditions,
  owningProjectId,
  type UploadIntent,
  uploadInputProject,
  uploadIntentResult,
  uploadTargetNotFound,
  uploadTargetProject,
  versionTarget,
} from "@kiste/core/db";
import type { BlobStore, StagedBlob } from "@kiste/core/storage";
import { type FulfilledUpload, fulfilUploadIntent } from "@kiste/core/versions";
import { allowedProjects, assertProjectRole, can, canAnywhere } from "../access.ts";
import { type AccessRecorder, auditContext, issuerContext } from "../audit.ts";
import { type Issuer, issuerActor, issuerOf } from "../auth.ts";
import { deliversContent, serveBlob } from "../download.ts";
import { ApiError } from "../errors.ts";
import { IdempotencyHeaders, idempotencyErrors, idempotent, replayable } from "../idempotency.ts";
import { createRouter, errorResponse, errorResponses, json, jsonBody } from "../openapi.ts";
import type { Presigner } from "../presign.ts";
import {
  CandidateSchema,
  DownloadUrlCreate,
  DownloadUrlSchema,
  toCandidateDto,
  toVersionDto,
  UploadIntentCreate,
  UploadIntentSchema,
  VersionSchema,
} from "../schemas.ts";
import { BlobSchema } from "./blobs.ts";

/** So lange gilt eine Download-URL. */
export const DOWNLOAD_URL_TTL_MS = 15 * 60 * 1000;

const tags = ["Dateien"];

// ---------------------------------------------------------------- Schemas

/** Die Signatur aus der URL; nie selbst bilden. Fehler nennen sie nie, das Request-Log schreibt keine Query. */
const Signature = z
  .string()
  .max(100)
  .openapi({ description: "Signatur aus der ausgestellten URL; unverändert übernehmen" });

const Binary = {
  "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) },
};

const UPLOAD_INTENT_DESCRIPTION = `Für Agenten und Skripte, die eine Datei ohne Token im Request, ohne tus und ohne JSON übertragen (F-61). Die Antwort enthält eine URL, an die genau eine Datei per \`PUT\` geht, ohne Anmeldung:

\`\`\`sh
URL=$(curl -fsS -H "Authorization: Bearer $KISTE_TOKEN" -H "Content-Type: application/json" \\
  -d '{"target":{"kind":"version","assetId":"…"},"path":"bild.png","mime":"image/png"}' \\
  "$KISTE_URL/api/v1/upload-intents" | jq -r .url)
curl -sS --fail-with-body -T bild.png "$URL"
\`\`\`

Beim Hochladen \`--fail-with-body\` (curl ab 7.76) statt \`-f\`: \`-f\` verwirft den Body einer Fehlerantwort, also Code und \`details\` (etwa \`url_used\`, \`sha256_mismatch\`, \`too_large\`, \`issuer_not_authorized\`).

Die URL gilt eine Stunde und lässt sich einmal einlösen. Das Einlösen legt an, was \`target\` beschreibt (neue Version, neues Asset mit erster Version oder Kandidat eines Sets), mit Notiz, Metadaten, Herkunft und mitgelieferten Renditions (schon hochgeladene Blobs) dieser Absicht; die Datei ist die Hauptdatei unter \`path\`. Dabei zählen die Rechte des Ausstellers von dann: Token nicht widerrufen oder abgelaufen, Benutzer aktiv, Scope \`write\` und mindestens die Rolle Bearbeiter im Projekt, in dem das Ziel dann liegt. Ein unbekanntes oder fremdes Ziel ergibt hier 404 wie bei den REST-Routen.

Ein fester \`slug\` beim Ziel \`asset\`, den bis zum Einlösen ein anderes Asset bekommen hat, ergibt bei jedem Einlösen 409 \`conflict\`; die URL verfällt dadurch nicht, führt aber nie zum Erfolg. Dann eine neue Absicht mit anderem \`slug\` (oder ohne) ausstellen.

Ausstellen braucht die Rolle Bearbeiter im Projekt des Ziels (sonst 403 \`insufficient_role\`, ohne dass eine Absicht entsteht); wer nirgends Bearbeiter ist, bekommt das 403 vor allem anderen. Eine Wiederholung mit \`Idempotency-Key\` prüft die Rolle im Projekt, in dem das Ziel jetzt liegt, erneut.

Ziel \`blob\` (\`{ "kind": "blob" }\`): Die Datei wird nur ein Blob, ohne Version und ohne Projekt, etwa eine Rendition wie \`preview-glb\` zu einer \`.blend\`. Die Antwort des Uploads nennt ihren SHA-256; der steht dann in \`renditions\` einer weiteren Absicht oder von \`POST /assets/{id}/versions\` (hash-first). \`path\` nennt nur die Datei; \`note\`, \`metadata\`, \`provenance\` und \`renditions\` ergeben 422 \`invalid\`. Ein 404 gibt es hier nicht: Ausstellen und Einlösen brauchen statt einer Rolle im Projekt die Rolle Bearbeiter in irgendeinem erreichbaren Projekt (Boden-Regel wie bei \`PUT /blobs\`; sonst beim Ausstellen 403 \`insufficient_role\`, beim Einlösen 403 \`issuer_not_authorized\`). Ein Blob ohne Version kommt nicht ins Audit-Log.`;

const UPLOAD_DESCRIPTION = `Ohne Anmeldung, die Signatur in der URL genügt (z. B. \`curl -sS --fail-with-body -T bild.png "$URL"\`, nicht \`-f\`: Es verwirft den Body einer Fehlerantwort). Der Body ist die Datei, roh und gestreamt, höchstens \`KISTE_MAX_UPLOAD_BYTES\` (Standard 4 GiB), sonst 413. Mit \`X-Content-SHA256\` prüft der Server den Inhalt, bei Abweichung 422 \`sha256_mismatch\`.

Antwort wie bei den REST-Routen: die neue Version, bei Ziel \`candidate\` der Kandidat; Metadaten und Thumbnails folgen per Job. 403 bei falscher Signatur (\`invalid_signature\`), abgelaufener (\`url_expired\`) oder schon benutzter URL (\`url_used\`) und wenn der Aussteller es nicht mehr darf oder es das Ziel nicht mehr gibt (\`issuer_not_authorized\`). Bei \`url_used\` nennt \`error.details\`, was der erste Upload anlegte: \`{ kind: "version" | "candidate", versionId, assetId, ref, number }\` (bei einem Kandidaten ist \`versionId\` die Kandidaten-ID, \`assetId\` die Set-ID). Wer die Antwort auf seinen Upload verlor, erfährt so mit einem zweiten \`PUT\`, dass die Datei ankam; \`details\` fehlt, wenn der Aussteller das Projekt nicht mehr beschreiben darf.

Bei Ziel \`blob\` ist die Antwort der Blob, \`{ sha256, size, mime }\`; diesen SHA-256 in \`renditions\` angeben (\`[{ kind, sha256 }]\`). Es entsteht weder Version noch Job. \`url_used\` hat hier nie \`details\` (es gibt kein angelegtes Objekt): Wer die Antwort verlor, kennt den SHA-256 seiner Datei, und \`GET /blobs/{sha256}\` zeigt, ob sie ankam. Ein zweiter Upload an dieselbe URL, solange einer läuft, ergibt 409 \`upload_in_progress\`, ohne dass der Server etwas liest. Ein gescheiterter Versuch (409, 413, 422, Abbruch) verbraucht die URL nicht und hinterlässt keine Datei.`;

const DOWNLOAD_URL_DESCRIPTION = `Eine URL, die die Datei ohne Anmeldung ausliefert, 15 Minuten lang und beliebig oft (auch mit \`Range\`), z. B. \`curl -fsS -o bild.png "$URL"\`. Beim Abruf zählen die Rechte des Ausstellers von dann (Token, Benutzer, Scope \`read\`, mindestens Betrachter im Projekt).`;

const DOWNLOAD_DESCRIPTION = `Ohne Anmeldung, die Signatur in der URL genügt. Wie \`GET /assets/{id}/versions/{n}/files/{path}\` bzw. \`GET /blobs/{sha256}\`: \`Range\`, \`ETag\`, sichere Header. 403 bei falscher Signatur (\`invalid_signature\`), abgelaufener URL (\`url_expired\`) und wenn der Aussteller es nicht mehr darf (\`issuer_not_authorized\`).`;

// ---------------------------------------------------------------- Download-URLs

/**
 * Was eine Download-URL ausliefert, wer sie ausstellte und bis wann sie gilt. Es steckt als ID in der URL selbst
 * (base64url-JSON, signiert), damit Download-URLs keine Zeilen in der Datenbank brauchen.
 */
const DownloadGrant = z
  .object({
    v: z.string(),
    p: z.string().optional(),
    r: z.string().optional(),
    // Art des Ausstellers (`ISSUER_KINDS`); `issuerActor` prüft sie gegen `u` und `t`.
    k: z.string(),
    u: z.string().nullable(),
    t: z.string().nullable(),
    e: z.number().int(),
  })
  .strict();
type DownloadGrant = z.infer<typeof DownloadGrant>;

const encodeGrant = (grant: DownloadGrant) =>
  Buffer.from(JSON.stringify(grant)).toString("base64url");

function decodeGrant(id: string): DownloadGrant | undefined {
  try {
    return DownloadGrant.parse(JSON.parse(Buffer.from(id, "base64url").toString()));
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- Fehler beim Einlösen

/** Statt eines Projekts: Für ein Ziel ohne Projekt (`blob`) gilt die Boden-Regel (ADR 0016, #182). */
const ANYWHERE = Symbol("anywhere");
/** Wo der Aussteller dürfen muss: im Projekt (`undefined`: nicht zu ermitteln, fail closed) oder `ANYWHERE`. */
type Where = string | undefined | typeof ANYWHERE;

const invalidSignature = () =>
  new ApiError(403, "invalid_signature", "Ungültige oder veränderte URL");
const expired = () => new ApiError(403, "url_expired", "Die URL ist abgelaufen");
const intentExpired = () =>
  new ApiError(
    410,
    "intent_expired",
    "Die Upload-Absicht zu diesem Idempotency-Key ist abgelaufen; mit neuem Schlüssel eine neue anlegen",
  );

/** Upload über dem Limit: abbrechen, bevor weiter gelesen wird; die Teildatei entfernt `BlobStore.stage`. */
class TooLarge extends Error {}

/** Reicht den Body durch und bricht ab, sobald er `max` Bytes überschreitet. */
async function* limited(body: ReadableStream<Uint8Array>, max: number) {
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > max) throw new TooLarge();
    yield chunk;
  }
}

export function presignedRoutes({
  db,
  blobs,
  publicUrl,
  presigner,
  maxUploadBytes,
  access,
}: {
  db: Db;
  blobs: BlobStore;
  /** KISTE_PUBLIC_URL: die URLs sind absolut. */
  publicUrl: string;
  presigner: Presigner;
  maxUploadBytes: number;
  /** Schreibt Ausstellen und Einlösen von Download-URLs ins Audit-Log (fail-open). */
  access: AccessRecorder;
}) {
  const router = createRouter();
  const base = `${publicUrl.replace(/\/+$/, "")}/api/v1`;
  /** Absichten, über die gerade ein Upload läuft. */
  const uploading = new Set<string>();

  /**
   * Ob der Aussteller es so, wie er jetzt dasteht, noch darf (ADR 0008, ADR 0016): Token und Benutzer gelten noch, und
   * er darf `scope` im Projekt des Ziels ausüben (`can`: Scope, Sichtbarkeit und Rolle; Hochladen braucht Bearbeiter,
   * Herunterladen Betrachter). Fail closed: Lässt sich das Projekt nicht ermitteln (`undefined`), gilt das wie ein nicht
   * erlaubtes. `ANYWHERE` (Ziel `blob`, ohne Projekt): die Boden-Regel, `scope` in irgendeinem erreichbaren Projekt.
   */
  function issuerMay(issuer: Issuer, scope: TokenScope, where: Where) {
    const actor = issuerActor(db, issuer);
    if (!actor) return false;
    if (where === ANYWHERE) return canAnywhere(actor, scope);
    return where !== undefined && can(actor, scope, where);
  }

  /**
   * Wie `issuerMay`, wirft aber 403 `issuer_not_authorized`. Die Meldung trennt nur, ob der Aussteller selbst nicht mehr
   * gilt oder das Ziel: Ein Ziel, das es nicht mehr gibt, und eines in einem Projekt, das der Aussteller nicht mehr
   * sehen darf, sehen gleich aus (ADR 0008: Fremdes wie Unbekanntes).
   */
  function authorizeIssuer(issuer: Issuer, scope: TokenScope, where: Where) {
    if (issuerMay(issuer, scope, where)) return;
    const issuerValid = !!issuerActor(db, issuer)?.scopes.includes(scope);
    throw new ApiError(
      403,
      "issuer_not_authorized",
      !issuerValid
        ? "Wer die URL ausgestellt hat, darf das nicht mehr (Token widerrufen oder abgelaufen, Benutzer deaktiviert)"
        : where === ANYWHERE
          ? "Wer die URL ausgestellt hat, hat in keinem erreichbaren Projekt mehr die nötige Rolle"
          : "Das Ziel der URL gibt es nicht mehr, oder wer sie ausgestellt hat, hat keinen Zugriff mehr auf sein Projekt",
    );
  }

  /** Antwort auf das Anlegen einer Absicht, mit der signierten URL. */
  const intentResponse = (intent: UploadIntent) => ({
    id: intent.id,
    url: `${base}/upload-intents/${intent.id}?sig=${presigner.sign("upload", intent.id)}`,
    method: "PUT" as const,
    expiresAt: intent.expiresAt.toISOString(),
  });

  const intentIssuer = (intent: UploadIntent): Issuer => ({
    kind: intent.issuerKind,
    userId: intent.issuedBy,
    tokenId: intent.tokenId,
  });

  // Wie die Route `POST /upload-intents` (Scope-Tabelle): Hochladen ist Schreiben. Ein Blob hat kein Projekt, für ihn
  // gilt die Boden-Regel; jedes andere Ziel, dessen Projekt sich nicht ermitteln lässt, bleibt fail closed.
  const authorizeUpload = (intent: UploadIntent) =>
    authorizeIssuer(
      intentIssuer(intent),
      "write",
      intent.target.kind === "blob" ? ANYWHERE : uploadTargetProject(db, intent.target),
    );

  /**
   * 403 `url_used` für eine schon eingelöste Absicht. `details` nennt, was das Einlösen anlegte (#56): So erfährt ein
   * Agent, dessen Antwort auf den Upload verloren ging, dass die Datei ankam und welche Version entstand. Nur, solange
   * der Aussteller das Projekt, in dem sie jetzt liegt, noch beschreiben darf; sonst verrät die URL nichts mehr, wie bei
   * `issuer_not_authorized`.
   */
  function urlUsed(id: string) {
    const intent = getUploadIntent(db, id);
    const result = intent && uploadIntentResult(db, intent);
    const visible = intent && result && issuerMay(intentIssuer(intent), "write", result.projectId);
    return new ApiError(
      403,
      "url_used",
      "Die URL wurde schon benutzt",
      visible
        ? {
            kind: result.kind,
            versionId: result.versionId,
            assetId: result.assetId,
            ref: result.ref,
            number: result.number,
          }
        : undefined,
    );
  }

  router.openapi(
    createRoute({
      method: "post",
      path: "/upload-intents",
      tags,
      summary: "Vorsignierte Upload-URL für eine Datei (1 Stunde gültig, einmal nutzbar)",
      description: UPLOAD_INTENT_DESCRIPTION,
      // Gespeichert wird nur die ID, nie die URL mit Signatur; eine Wiederholung leitet sie aus der Absicht neu ab.
      middleware: [
        idempotent(db, {
          stored: (body) => ({ id: (body as { id: string }).id }),
          replayed: (stored, actor) => {
            const intent = getUploadIntent(db, (stored as { id: string }).id);
            // Benutzt: dieselbe URL, ihr PUT meldet `url_used`, so erfährt der Client, dass die Datei ankam. Abgelaufen
            // (unbenutzt) oder weg: Mit dieser URL geht nichts mehr, für eine neue Absicht braucht es einen neuen Schlüssel.
            if (!intent || (!intent.usedAt && intent.expiresAt <= new Date()))
              throw intentExpired();
            // Ein Blob hat kein Projekt; die Boden-Regel hat `authorize` vor `idempotent` schon erneut geprüft.
            if (intent.target.kind === "blob") return intentResponse(intent);
            // Die Rolle im Projekt, in dem das Ziel jetzt liegt, wie beim ersten Mal; ist das Ziel weg, gilt die Absicht
            // als abgelaufen.
            const projectId = uploadTargetProject(db, intent.target);
            if (projectId === undefined) throw intentExpired();
            assertProjectRole(actor, projectId, "editor", uploadTargetNotFound(intent.target.kind));
            return intentResponse(intent);
          },
        }),
      ] as const,
      request: { ...jsonBody(UploadIntentCreate), headers: IdempotencyHeaders },
      responses: {
        201: replayable(json(UploadIntentSchema, "Angelegt")),
        ...errorResponses(404),
        ...idempotencyErrors(),
        410: errorResponse(
          "Die Upload-Absicht zu diesem `Idempotency-Key` ist abgelaufen (`intent_expired`); mit neuem Schlüssel eine neue anlegen",
        ),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const input = c.req.valid("json");
      // Erst 404 wie ein unbekanntes Ziel, dann die Rolle im Projekt des Ziels (ADR 0016), dann wie bisher. Ein Blob hat
      // kein Projekt: Für ihn genügt die Boden-Regel, die `authorize` vorher geprüft hat (Eintrag mit `floor`).
      if (input.target.kind !== "blob") {
        assertProjectRole(
          actor,
          uploadInputProject(db, input.target),
          "editor",
          uploadTargetNotFound(input.target.kind),
        );
      }
      const issuer = issuerOf(actor);
      const intent = createUploadIntent(
        db,
        {
          ...input,
          issuerKind: issuer.kind,
          issuedBy: issuer.userId,
          tokenId: issuer.tokenId,
        },
        allowedProjects(actor),
      );
      return c.json(intentResponse(intent), 201);
    },
  );

  const tooLarge = () =>
    new ApiError(
      413,
      "too_large",
      `Höchstens ${maxUploadBytes} Bytes je Datei (KISTE_MAX_UPLOAD_BYTES)`,
    );

  router.openapi(
    createRoute({
      method: "put",
      path: "/upload-intents/{id}",
      tags,
      security: [],
      summary: "Datei an eine vorsignierte Upload-URL schicken, ohne Anmeldung (`curl -T`)",
      description: UPLOAD_DESCRIPTION,
      request: {
        params: z.object({
          id: z
            .string()
            .max(100)
            .openapi({ param: { name: "id", in: "path" } }),
        }),
        query: z.object({ sig: Signature }),
        headers: z.object({
          "x-content-sha256": z
            .string()
            .regex(/^[0-9a-fA-F]{64}$/)
            .optional()
            .openapi({ description: "SHA-256 der Datei (hex); weicht der Inhalt ab, 422" }),
        }),
        body: { required: true, content: Binary },
      },
      responses: {
        201: json(
          z.union([CandidateSchema, VersionSchema, BlobSchema]),
          "Angelegt: bei Ziel `candidate` der Kandidat, bei Ziel `blob` der Blob, sonst die neue Version",
        ),
        ...errorResponses(404, 409, 413, 422),
      },
    }),
    async (c) => {
      // Ab hier zählt der Ablauf: Ein Upload, der vorher beginnt, darf danach fertig werden.
      const startedAt = new Date();
      const { id } = c.req.valid("param");
      const body = c.req.raw.body;
      // Alles, was ohne den Body zu entscheiden ist, kommt vor dem Lesen: Ein 4-GiB-Upload soll nicht umsonst laufen.
      if (!presigner.verify("upload", id, c.req.valid("query").sig)) throw invalidSignature();
      const intent = getUploadIntent(db, id);
      if (!intent) throw invalidSignature();
      if (intent.usedAt) throw urlUsed(id);
      // Früh, damit kein abgelaufener Upload läuft; `fulfilUploadIntent` prüft es in der Transaktion noch einmal.
      if (intent.expiresAt <= startedAt) throw expired();
      authorizeUpload(intent);
      if (Number(c.req.header("content-length") ?? 0) > maxUploadBytes) {
        await body?.cancel();
        throw tooLarge();
      }
      if (!body) throw new DomainError("invalid", "Leerer Body");
      // Je Absicht höchstens ein Upload zur Zeit, sonst schriebe jeder gleichzeitige seine Datei; der Prozess ist der
      // einzige (N-2), die Prüfung ist synchron und damit atomar. Endet der Upload ohne Erfolg, ist die URL wieder frei.
      if (uploading.has(id)) {
        throw new DomainError(
          "conflict",
          "Über diese URL läuft schon ein Upload",
          "upload_in_progress",
        );
      }
      uploading.add(id);
      let staged: StagedBlob | undefined;
      try {
        try {
          staged = await blobs.stage(limited(body, maxUploadBytes));
        } catch (err) {
          if (err instanceof TooLarge) throw tooLarge();
          throw err;
        }
        const expected = c.req.valid("header")["x-content-sha256"]?.toLowerCase();
        if (expected && expected !== staged.sha256) {
          throw new DomainError(
            "invalid",
            `SHA-256 der Datei ist ${staged.sha256}, nicht ${expected}`,
            "sha256_mismatch",
          );
        }
        // Einmalnutzung, erneute Rechteprüfung, Anlegen und zuletzt das Ablegen der Datei in einer Transaktion: Was
        // davor scheitert, hinterlässt keine Datei im Speicher.
        let created: FulfilledUpload;
        try {
          created = fulfilUploadIntent(
            db,
            id,
            {
              sha256: staged.sha256,
              size: staged.size,
              mime: intent.mime ?? c.req.header("content-type"),
              commit: staged.commit,
            },
            authorizeUpload,
            startedAt,
            undefined,
            // Der Aussteller handelt (ADR 0009), nicht der HTTP-Client.
            issuerContext(intentIssuer(intent), c.get("requestId") ?? null),
          );
        } catch (err) {
          // Ein anderer Upload hat die Absicht seit der Prüfung oben eingelöst: dieselbe Antwort wie dort.
          if (err instanceof DomainError && err.reason === "url_used") throw urlUsed(id);
          throw err;
        }
        if (created.kind === "blob") return c.json(created.blob, 201);
        if (created.kind !== "candidates") return c.json(toVersionDto(created.version), 201);
        const [candidate] = created.candidates;
        if (!candidate) throw new Error("Upload-Absicht ohne Kandidat eingelöst");
        // Ein frischer Kandidat ist nie übernommen; ohne Akteur ist kein Projekt sichtbar.
        return c.json(toCandidateDto(candidate, [], publicUrl), 201);
      } finally {
        uploading.delete(id);
        // Nach `commit` liegt nichts mehr da; sonst ist es die nie abgelegte Datei eines gescheiterten Versuchs.
        await staged?.discard();
      }
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/download-urls",
      tags,
      summary: "Vorsignierte Download-URL für eine Datei oder Rendition einer Version (15 Minuten)",
      description: DOWNLOAD_URL_DESCRIPTION,
      request: jsonBody(DownloadUrlCreate),
      responses: { 200: json(DownloadUrlSchema, "Ausgestellt"), ...errorResponses(404) },
    }),
    (c) => {
      const actor = c.get("actor");
      const { assetId, version: number, path, rendition } = c.req.valid("json");
      // Ein Asset aus einem fremden Projekt sieht aus wie ein unbekanntes (ADR 0008).
      assertProjectRole(
        actor,
        owningProjectId(db, "asset", assetId),
        "viewer",
        "Asset nicht gefunden",
      );
      const version = getVersion(db, assetId, number);
      if (path !== undefined && !version.files.some((f) => f.path === path)) {
        throw new DomainError("not_found", `Datei „${path}“ nicht gefunden`);
      }
      if (
        rendition !== undefined &&
        !listRenditions(db, version.id).some((r) => r.kind === rendition)
      ) {
        throw new DomainError("not_found", `Rendition „${rendition}“ nicht gefunden`);
      }
      const issuer = issuerOf(actor);
      const expiresAt = Date.now() + DOWNLOAD_URL_TTL_MS;
      const id = encodeGrant({
        v: version.id,
        p: path,
        r: rendition,
        k: issuer.kind,
        u: issuer.userId,
        t: issuer.tokenId,
        e: expiresAt,
      });
      const sig = presigner.sign("download", id);
      // Erst nach den Prüfungen: Ein 404 schreibt nichts. Verdichtet, denn ein Token mit `read` kann beliebig viele
      // URLs ausstellen; `count` zählt die Ausstellungen.
      access.record(auditContext(c), () => ({
        action: "download_url.issued",
        ...versionTarget(db, assetId, number),
        // Das Schema verlangt genau eins von `path` und `rendition`.
        details: path !== undefined ? { number, path } : { number, rendition: rendition ?? "" },
      }));
      return c.json(
        {
          url: `${base}/downloads/${id}?sig=${sig}`,
          method: "GET" as const,
          expiresAt: new Date(expiresAt).toISOString(),
        },
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/downloads/{id}",
      tags,
      security: [],
      summary: "Datei über eine vorsignierte Download-URL, ohne Anmeldung (Range, ETag)",
      description: DOWNLOAD_DESCRIPTION,
      request: {
        params: z.object({
          id: z
            .string()
            .max(4096)
            .openapi({ param: { name: "id", in: "path" } }),
        }),
        query: z.object({ sig: Signature }),
        headers: z.object({ range: z.string().optional().openapi({ example: "bytes=0-1023" }) }),
      },
      responses: {
        200: { description: "Ganze Datei", content: Binary },
        206: { description: "Teilbereich" },
        304: { description: "Unverändert (ETag)" },
        416: { description: "Bereich nicht erfüllbar" },
        ...errorResponses(404),
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      if (!presigner.verify("download", id, c.req.valid("query").sig)) throw invalidSignature();
      const grant = decodeGrant(id);
      if (!grant) throw invalidSignature();
      if (grant.e <= Date.now()) throw expired();
      const version = getVersionById(db, grant.v);
      const issuer: Issuer = { kind: grant.k, userId: grant.u, tokenId: grant.t };
      authorizeIssuer(issuer, "read", owningProjectId(db, "asset", version.assetId));
      /** Ein Abruf zählt für den Aussteller (ADR 0009), auch wenn ein anderer die URL benutzt. */
      const downloaded = (res: Response, details: { path: string } | { rendition: string }) => {
        if (deliversContent(c, res)) {
          access.record(issuerContext(issuer, c.get("requestId") ?? null), () => ({
            action: "file.downloaded",
            ...versionTarget(db, version.assetId, version.number),
            details: { number: version.number, ...details },
          }));
        }
        return res;
      };
      if (grant.p !== undefined) {
        const path = grant.p;
        const file = version.files.find((f) => f.path === path);
        if (!file) throw new DomainError("not_found", `Datei „${path}“ nicht gefunden`);
        return downloaded(await serveBlob(c, blobs, file, path.split("/").at(-1)), { path });
      }
      const rendition = listRenditions(db, version.id).find((r) => r.kind === grant.r);
      if (!rendition) throw new DomainError("not_found", `Rendition „${grant.r}“ nicht gefunden`);
      return downloaded(await serveBlob(c, blobs, rendition), { rendition: rendition.kind });
    },
  );

  return router;
}

// Kandidaten-Sets (F-20–F-22, ADR 0006). Ein Set ist ein Asset der Art `candidate_set`; seine Kandidaten sind
// Versionen, deshalb gelten für Dateien, Renditions, Status und Kommentare die Routen unter /assets/{id}/versions.
import { createRoute, z } from "@hono/zod-openapi";
import { CANDIDATES_PER_REQUEST, DomainError, OUTCOME_NOTE_MAX_LENGTH } from "@kiste/core";
import {
  createCandidateSet,
  type Db,
  findAsset,
  getCandidateSet,
  listAssetRuns,
  listCandidateSets,
  listCandidates,
  setBuilt,
} from "@kiste/core/db";
import { createVersions, decide, favorite, promote } from "@kiste/core/versions";
import { allowedProjects, mayAccessProject, requireScope } from "../access.ts";
import { auditContext } from "../audit.ts";
import { actingUser } from "../auth.ts";
import { IdempotencyHeaders, idempotencyErrors, idempotent, replayable } from "../idempotency.ts";
import {
  AssetArchive,
  createRouter,
  Description,
  errorResponses,
  json,
  jsonBody,
  Name,
  Slug,
} from "../openapi.ts";
import {
  AssetRunSchema,
  AssetSchema,
  CandidateSchema,
  CandidateSetCreate,
  CandidateSetSchema,
  OutcomeReason,
  SetBuiltInput,
  SetBuiltSchema,
  toAssetDto,
  toAssetRunDto,
  toCandidateDto,
  toCandidateSetDto,
  toSetBuiltDto,
  toVersionDto,
  VersionCreate,
  VersionNumber,
  VersionSchema,
} from "../schemas.ts";

const ProjectParam = z.object({
  project: z
    .string()
    .openapi({ param: { name: "project", in: "path" }, description: "ID oder Slug" }),
});
const SetParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, description: "ID des Sets" }),
});
const AssetParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, description: "ID des Assets" }),
});
const tags = ["Kandidaten-Sets"];

const CandidatesCreate = z
  .object({
    candidates: z
      .array(VersionCreate)
      .min(1)
      .max(CANDIDATES_PER_REQUEST)
      .openapi({
        description: `Höchstens ${CANDIDATES_PER_REQUEST} je Request. Je Kandidat die Hauptdatei als Blob-SHA (vorher über /blobs oder /uploads hochgeladen), eigene Herkunft (z. B. Seed, Prompt), optional Metadaten und Renditions.`,
      }),
  })
  .strict()
  .openapi("CandidatesCreate");

const CandidateIds = z
  .array(z.string())
  .min(1)
  .openapi({ description: "Kandidaten-IDs (`Candidate.id`)" });

// Nur ein neues Asset (Behalten, ADR 0020): In ein bestehendes Asset kommt ein Kandidat nur als Favorit oder Wahl. Ein
// anderes `kind` (das frühere `new-version`) scheitert an der Validierung mit 400 `validation_failed`.
const PromoteTarget = z
  .object({
    kind: z.literal("new-asset"),
    name: Name,
    slug: Slug.optional(),
    description: Description.optional(),
  })
  .strict()
  .openapi("PromoteTarget", { description: "Neues Asset im Projekt des Sets" });

const CandidatesPromote = z
  .object({
    ids: CandidateIds.max(CANDIDATES_PER_REQUEST).openapi({
      description:
        "Kandidaten-IDs; mehrere werden Versionen des neuen Assets in dieser Reihenfolge. Jeder Kandidat lässt sich nur einmal behalten.",
    }),
    target: PromoteTarget,
  })
  .strict()
  .openapi("CandidatesPromote");

const CandidateList = z.object({ items: z.array(CandidateSchema) }).openapi("CandidateList");

const FavoriteInput = z
  .object({
    number: VersionNumber.openapi({ description: "Nummer des Kandidaten im Set" }),
  })
  .strict()
  .openapi("SetFavoriteInput");

const DecisionInput = z
  .discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("picked"),
        number: VersionNumber.openapi({
          description:
            "Nummer des Kandidaten, der gilt; bei „Passt“ die der angezeigten Wahl, auch wenn der Agent inzwischen einen anderen Favoriten gesetzt hat",
        }),
        version: VersionNumber.optional().openapi({
          description:
            "Die Version im Ziel, die der Mensch ansieht. Sie gehört zur Freigabe: In einem Rohmaterial-Set gibt die Entscheidung die Version der Wahl nur frei, wenn `version` angegeben ist und passt (dort bestimmt der Agent mit `set_built`, welche Version zum Kandidaten gehört); sonst 409 `version_changed`, und nichts wird geschrieben. Ohne Angabe wird dort nichts freigegeben. In anderen Sets ist die Angabe optional; sie wird dort nur gegen die Version der Wahl geprüft",
        }),
        makeCurrent: z.boolean().default(false).openapi({
          description:
            "`true` („Nehmen“): Die Version des Kandidaten im Ziel wird die aktuelle (ohne eine wird er eine neue; in einem Rohmaterial-Set wird ein nicht gebauter nur die Wahl). `false` („Passt“): Die aktuelle Version des Ziels bleibt; der Kandidat muss schon als Version im Ziel liegen (sonst 409 `not_in_target`), außer in einem Rohmaterial-Set",
        }),
      })
      .strict()
      .openapi("SetDecisionPicked", {
        description:
          "„Passt“ (`makeCurrent: false`) bestätigt diesen Kandidaten als Wahl, „Nehmen“ (`makeCurrent: true`) macht ihn auch zur aktuellen Version des Ziels",
      }),
    z
      .object({
        kind: z.literal("none"),
        reasons: z.array(OutcomeReason).default([]).openapi({
          description:
            "Gründe aus der festen Liste; doppelte zählen einmal, sie stehen danach in der Reihenfolge der Liste. Leer ist möglich",
        }),
        note: z
          .string()
          .max(OUTCOME_NOTE_MAX_LENGTH)
          .default("")
          .openapi({
            description: `Freitext, höchstens ${OUTCOME_NOTE_MAX_LENGTH} Zeichen; zugleich die Begründung, mit der die Version der Wahl verworfen wird`,
          }),
        version: VersionNumber.optional().openapi({
          description:
            "Die Version im Ziel, die der Mensch ansieht. Weicht sie von der Version ab, die verworfen würde (die der Wahl; bei einer nicht gebauten Wahl in einem Rohmaterial-Set die des Favoriten), oder gibt es keine: 409 `version_changed`, und nichts wird geschrieben. Ohne Angabe wird nicht geprüft",
        }),
      })
      .strict()
      .openapi("SetDecisionNone", { description: "„Keiner passt“" }),
  ])
  .openapi("SetDecisionInput");

const DECIDED = "Das Set ist schon entschieden (`set_decided`)";

/**
 * Verweis, den `findAsset` nie findet (höchstens ein `/`). Ein Asset in einem Projekt, das der Akteur nicht sieht, ist
 * wie ein unbekanntes; `setBuilt` bekommt dafür diesen Verweis statt eines eigenen Fehlers der Route. So bleiben
 * Reihenfolge und Meldungen dieselben wie bei einem unbekannten Asset (zuerst `agent_only`, `set_not_raw`, dann
 * `target_mismatch` oder „nicht gefunden“), und die Antwort verrät nicht, dass es das Asset gibt.
 */
const UNKNOWN_ASSET = "-/-/-";

export function candidateRoutes(db: Db, publicUrl: string) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "post",
      path: "/projects/{project}/candidate-sets",
      tags,
      summary:
        "Neues, leeres Kandidaten-Set; Kandidaten folgen über POST /candidate-sets/{id}/candidates",
      description:
        'Ein Lauf, der aus einem früheren hervorgeht, nennt ihn in `provenance.derivedFrom`: `[{ "ref": "projekt/set", "number": 17 }]`, ein Set desselben Projekts und einen Kandidaten, den es gibt (sonst 422 `invalid`, die Meldung nennt die gültigen Nummern; ein Set eines anderen Projekts gilt als unbekannt). Die Antwort liefert die Kette als `derivedFrom` mit Name und Link. Eine Entscheidung „Keiner passt“ (`none`, `PUT /candidate-sets/{id}/decision`) am früheren Set bleibt für den Agenten offen (`GET /feedback/open`), bis ein Set mit diesem Verweis angelegt wird.\n\n`target` nennt das Ziel (ADR 0020): das Asset, in das Favorit und Wahl als Versionen kommen. Ohne `target` erbt ein Set mit `derivedFrom` das eine Ziel seiner Vorgänger; nennen sie verschiedene, ergibt es 422 `invalid`, und `target` muss angegeben werden. Ein Ziel, das inzwischen in einem anderen Projekt liegt, zählt dabei nicht (der Vorgänger zeigt es auch nicht).\n\n`raw: true` legt ein Rohmaterial-Set an (ADR 0021): Baut der Agent aus dem Kandidaten erst das Asset (Schneiden, Kacheln, Konvertieren), kopiert Kiste nie einen Kandidaten ins Ziel. Der Agent lädt die gebaute Version ins Ziel hoch (Herkunft `sources: ["projekt/set#n"]`), meldet sie mit `PUT /candidate-sets/{id}/built` (hat das Set noch kein Ziel, wird das dort genannte `asset` das Ziel; der erste Favorit legt hier keins an) und setzt dann den Favoriten. Ohne `raw` erbt ein Set mit `derivedFrom` das Kennzeichen seiner Vorgänger, wenn sie übereinstimmen (sonst 422 `invalid` mit `details: { "field": "raw" }`, dann `raw` angeben); sonst ist es `false`. Danach ändert es sich nicht mehr.',
      middleware: [idempotent(db)] as const,
      request: {
        params: ProjectParam,
        ...jsonBody(CandidateSetCreate),
        headers: IdempotencyHeaders,
      },
      responses: {
        201: replayable(json(CandidateSetSchema, "Angelegt")),
        ...errorResponses(404),
        ...idempotencyErrors("Slug vergeben"),
      },
    }),
    (c) => {
      const body = c.req.valid("json");
      // Ein Ziel aus einem Projekt, das der Akteur nicht sieht, ist wie ein unbekanntes.
      if (body.target !== undefined) {
        const target = findAsset(db, body.target);
        if (target && !mayAccessProject(c.get("actor"), target.projectId)) {
          throw new DomainError("invalid", "target: Ziel-Asset nicht gefunden");
        }
      }
      const set = createCandidateSet(
        db,
        { ...body, project: c.req.valid("param").project },
        auditContext(c),
      );
      return c.json(toCandidateSetDto(set, publicUrl), 201);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/projects/{project}/candidate-sets",
      tags,
      summary:
        "Kandidaten-Sets eines Projekts mit Anzahl der Kandidaten und der Wahl, neueste zuerst",
      request: {
        params: ProjectParam,
        query: z.object({
          archive: AssetArchive,
          cursor: z.string().optional().openapi({ description: "`nextCursor` der vorigen Seite" }),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
      responses: {
        200: json(
          z
            .object({ items: z.array(CandidateSetSchema), nextCursor: z.string().optional() })
            .openapi("CandidateSetList"),
          "Sets",
        ),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const page = listCandidateSets(db, {
        ...c.req.valid("query"),
        project: c.req.valid("param").project,
      });
      return c.json(
        {
          items: page.items.map((s) => toCandidateSetDto(s, publicUrl)),
          nextCursor: page.nextCursor,
        },
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/runs",
      tags,
      summary:
        "Läufe eines Assets: die Sets, deren Ziel es ist, der Lauf der aktuellen Version zuerst",
      description:
        "Die aktiven Sets im Projekt des Assets mit mindestens einem Kandidaten, deren Ziel (`CandidateSet.target`) das Asset ist (ADR 0021). Der Lauf, dessen Wahl die aktuelle Version des Assets ist (`current`), steht zuerst, die übrigen neueste zuerst; ohne Blättern. Archivierte und leere Sets fehlen, ebenso Sets, die heute in einem anderen Projekt liegen. Für ein Set (`kind: candidate_set`) ist die Liste leer.",
      request: { params: AssetParam },
      responses: {
        200: json(
          z.object({ items: z.array(AssetRunSchema) }).openapi("AssetRunList"),
          "Läufe des Assets",
        ),
        ...errorResponses(404),
      },
    }),
    (c) => {
      const runs = listAssetRuns(db, c.req.valid("param").id);
      return c.json({ items: runs.map((r) => toAssetRunDto(r, publicUrl)) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/candidate-sets/{id}",
      tags,
      summary: "Set mit Kandidaten nach Nummer",
      description:
        "Die `metadata` der Kandidaten hat kein `auto.raw` (die rohen PNG-Textchunks, bei ComfyUI der ganze Workflow), damit die Liste klein bleibt; es steht bei `GET /assets/{id}/versions/{n}` mit der Kandidaten-Nummer.",
      request: {
        params: SetParam,
        query: z.object({
          cursor: z.string().optional().openapi({
            description: "`nextCursor` der vorigen Seite (Nummer des letzten Kandidaten)",
          }),
          limit: z.coerce.number().int().min(1).max(200).default(100),
        }),
      },
      responses: {
        200: json(
          CandidateSetSchema.extend({
            candidates: z.array(CandidateSchema),
            nextCursor: z.string().optional(),
          }).openapi("CandidateSetDetail"),
          "Set mit Kandidaten",
        ),
        ...errorResponses(404, 422),
      },
    }),
    (c) => {
      const { id } = c.req.valid("param");
      const page = listCandidates(db, id, c.req.valid("query"));
      return c.json(
        {
          ...toCandidateSetDto(getCandidateSet(db, id), publicUrl),
          candidates: page.items.map((cand) =>
            toCandidateDto(cand, allowedProjects(c.get("actor")), publicUrl),
          ),
          nextCursor: page.nextCursor,
        },
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/candidate-sets/{id}/candidates",
      tags,
      summary: `Bis zu ${CANDIDATES_PER_REQUEST} Kandidaten anlegen, alle oder keiner; Metadaten und Thumbnails folgen per Job`,
      middleware: [idempotent(db)] as const,
      request: { params: SetParam, ...jsonBody(CandidatesCreate), headers: IdempotencyHeaders },
      responses: {
        201: replayable(json(CandidateList, "Angelegte Kandidaten in Reihenfolge des Requests")),
        ...errorResponses(404),
        ...idempotencyErrors(),
      },
    }),
    (c) => {
      const { candidates } = createVersions(
        db,
        {
          kind: "candidates",
          setId: c.req.valid("param").id,
          candidates: c.req.valid("json").candidates,
        },
        actingUser(c.get("actor")).userId ?? undefined,
        auditContext(c),
      );
      const allowed = allowedProjects(c.get("actor"));
      return c.json(
        { items: candidates.map((cand) => toCandidateDto(cand, allowed, publicUrl)) },
        201,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/candidate-sets/{id}/promote",
      tags,
      summary: "Kandidaten behalten: als neues, eigenes Asset (ADR 0020)",
      description:
        "Behalten legt ein neues Asset im Projekt des Sets an (`target.kind` ist nur `new-asset`; in ein bestehendes Asset kommt ein Kandidat nur als Favorit oder Wahl, `PUT …/favorite` und `PUT …/decision`). Die Kandidaten werden seine Versionen in der Reihenfolge von `ids`; sie verweisen auf dieselben Blobs und übernehmen Notiz, Metadaten und Renditions der Kandidaten (keine Neuberechnung). Ihre Herkunft ist die des Kandidaten plus `candidate: { set, number }`; Ersteller bleibt, wer den Kandidaten angelegt hat. In der Antwort hat ihre `metadata` wie in Listen kein `auto.raw`; die neue Version selbst hat es (`GET /assets/{id}/versions/{n}`). Behalten ist keine Entscheidung. 409: ein schon behaltener Kandidat oder die Wahl des Sets (`conflict`; sie liegt schon im Ziel, ein verdrängter Favorit lässt sich behalten) oder ein archiviertes Set (`set_archived`, erst wiederherstellen).",
      middleware: [idempotent(db)] as const,
      request: { params: SetParam, ...jsonBody(CandidatesPromote), headers: IdempotencyHeaders },
      responses: {
        201: replayable(
          json(
            z
              .object({ asset: AssetSchema, versions: z.array(VersionSchema) })
              .openapi("PromoteResult"),
            "Das Ziel-Asset und die neuen Versionen in Reihenfolge des Requests",
          ),
        ),
        ...errorResponses(404),
        ...idempotencyErrors(
          "Ein Kandidat ist schon behalten oder die Wahl des Sets, oder das Set ist archiviert",
        ),
      },
    }),
    (c) => {
      // Das Set prüft `authorize` (Pfad); das neue Asset entsteht in dessen Projekt.
      const actor = { ...actingUser(c.get("actor")), audit: auditContext(c) };
      const result = promote(db, actor, c.req.valid("param").id, c.req.valid("json"));
      return c.json(
        { asset: toAssetDto(result.asset, publicUrl), versions: result.versions.map(toVersionDto) },
        201,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "put",
      path: "/candidate-sets/{id}/favorite",
      tags,
      summary:
        "Favorit des Agenten setzen: Der Kandidat wird sofort die aktuelle Version des Ziels",
      description: `Nur Agenten (Benutzer der Art \`agent\`, sonst 403 \`agent_only\`, auch für das Admin-Token), ADR 0020. In einer Transaktion:

- Der Kandidat wird eine neue, **aktuelle** Version des Ziels (\`target\`): dieselben Blobs, Renditions, Notiz und Metadaten, Herkunft die des Kandidaten plus \`candidate: { set, number }\`, Ersteller der des Kandidaten, Status \`draft\`; Metadaten- und Thumbnail-Jobs wie nach dem Behalten. Lag der Kandidat schon als Version im Ziel (ein früherer Favorit), wird diese wieder aktuell, ohne zweite.
- Ohne Ziel entsteht ein neues Asset im Projekt des Sets, benannt nach dem Set ohne Laufangabe („Anker, Lauf 1“ wird „Anker“); es wird das Ziel.
- Favorit und Wahl (\`favorite\`, \`pick\`) zeigen auf den Kandidaten; ein früherer Favorit wird ersetzt.
- In einem Rohmaterial-Set (\`raw\`, ADR 0021) kopiert Kiste nie: Favorit wird nur ein gebauter Kandidat (sonst 422 \`not_built\`; erst die gebaute Version ins Ziel hochladen und mit \`PUT …/built\` melden), und seine gebaute Version wird die aktuelle.

Die Antwort ist das Set mit \`favorite\`, \`pick\` und \`target\` (Ref, Version, Link): Mit \`target.ref\` arbeitet der Agent sofort weiter. 409 \`set_decided\`: Ein Mensch hat schon entschieden, dann ein Folge-Set anlegen. 409 \`set_archived\`, \`target_archived\`: erst wiederherstellen; \`target_moved\`: Das Ziel liegt inzwischen in einem anderen Projekt. 422 \`invalid\`: Das Set hat keinen Kandidaten mit dieser Nummer; \`not_built\`: siehe oben.`,
      middleware: [idempotent(db)] as const,
      request: { params: SetParam, ...jsonBody(FavoriteInput), headers: IdempotencyHeaders },
      responses: {
        200: replayable(json(CandidateSetSchema, "Das Set mit Favorit, Wahl und Ziel")),
        ...errorResponses(404),
        ...idempotencyErrors(
          `${DECIDED}, Set oder Ziel archiviert oder verschoben`,
          "Unbekannter Kandidat (`invalid`) oder ein nicht gebauter in einem Rohmaterial-Set (`not_built`)",
        ),
      },
    }),
    (c) => {
      const actor = { ...actingUser(c.get("actor")), audit: auditContext(c) };
      const { set } = favorite(db, actor, c.req.valid("param").id, c.req.valid("json").number);
      return c.json(toCandidateSetDto(set, publicUrl), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "put",
      path: "/candidate-sets/{id}/built",
      tags,
      summary:
        "Gebaute Version melden: Aus einem Kandidaten eines Rohmaterial-Sets ist diese Version des Ziels entstanden",
      description: `Nur Agenten (Benutzer der Art \`agent\`, sonst 403 \`agent_only\`, auch für das Admin-Token) und nur in Rohmaterial-Sets (\`raw\`, ADR 0021; sonst 409 \`set_not_raw\`). Der Agent hat aus Kandidat \`number\` eine Version des Ziels gebaut (geschnitten, gekachelt, konvertiert) und schon hochgeladen; diese Meldung verbindet beide, sonst nichts:

- \`version\` (ohne Angabe die aktuelle Version des Ziels) wird die Version des Kandidaten im Ziel (\`Candidate.targetVersion\`). Eine Version gehört höchstens einem Kandidaten: Hatte sie ein anderer Kandidat desselben Sets, verliert er sie; gehört sie einem Kandidaten eines anderen Sets, 409 \`version_taken\`.
- Hat das Set ein Ziel, fehlt \`asset\` oder nennt es (sonst 422 \`target_mismatch\`). Hat es keins, nennt \`asset\` eines (Art \`asset\`, im Projekt des Sets, nicht archiviert; sonst 422 \`invalid\`, ein Asset, das der Akteur nicht sehen darf, gilt als unbekannt), und es wird das Ziel des Sets.
- Favorit, Wahl, Entscheidung, die aktuelle Version des Ziels und ein offener Thread „Gewählt: … Bau daraus eine neue Version.“ bleiben, wie sie sind; den Thread erledigt der Agent selbst (\`POST /comments/{id}/resolve\`).

Auch nach einer Entscheidung erlaubt. \`isPick\` sagt, ob der Kandidat die Wahl des Sets ist: \`false\` mit einer Wahl heißt, ein Mensch hat inzwischen einen anderen genommen. Der übliche Ablauf: Set mit \`raw: true\` anlegen, Kandidaten hinzufügen, aus einem die Version bauen und ins Ziel hochladen (Herkunft \`sources: ["projekt/set#n"]\`), \`PUT …/built\`, dann \`PUT …/favorite\`. 409 \`set_archived\`, \`target_archived\`, \`target_moved\` wie bei \`PUT …/favorite\`. 422 \`invalid\` auch für einen unbekannten Kandidaten, eine unbekannte Version oder ein Ziel ohne Version.`,
      middleware: [idempotent(db)] as const,
      request: { params: SetParam, ...jsonBody(SetBuiltInput), headers: IdempotencyHeaders },
      responses: {
        200: replayable(json(SetBuiltSchema, "Das Set, der Kandidat und seine Version im Ziel")),
        ...errorResponses(404),
        ...idempotencyErrors(
          "Set oder Ziel archiviert oder verschoben, kein Rohmaterial-Set (`set_not_raw`) oder die Version gehört einem Kandidaten eines anderen Sets (`version_taken`)",
          "Unbekannter Kandidat, unbekannte Version oder unbekanntes Asset (`invalid`), ein anderes Asset als das Ziel des Sets (`target_mismatch`)",
        ),
      },
    }),
    (c) => {
      const input = c.req.valid("json");
      const acting = c.get("actor");
      const asset = input.asset === undefined ? undefined : findAsset(db, input.asset);
      const hidden = asset !== undefined && !mayAccessProject(acting, asset.projectId);
      const actor = { ...actingUser(acting), audit: auditContext(c) };
      const result = setBuilt(db, actor, c.req.valid("param").id, {
        ...input,
        ...(hidden ? { asset: UNKNOWN_ASSET } : {}),
      });
      return c.json(toSetBuiltDto(result, publicUrl), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "put",
      path: "/candidate-sets/{id}/decision",
      tags,
      summary: "Entscheidung eines Menschen: einen Kandidaten nehmen oder „Keiner passt“",
      description: `Schließt das Set ab (ADR 0020, ADR 0021); eine frühere Entscheidung wird ersetzt, samt Urheber und Zeit; zurücknehmen lässt sie sich nicht. Nicht für Agenten (403 \`agent_decision_forbidden\`).

- \`kind: "picked"\`, \`makeCurrent: false\` („Passt“, ohne Angabe): Der Kandidat \`number\` wird die Wahl. Nichts wird kopiert, und die aktuelle Version des Ziels bleibt, auch wenn der Agent seit seinem Favoriten neuere hochgeladen hat. Der Kandidat muss schon als Version im Ziel liegen (409 \`not_in_target\`: dann „Nehmen“).
- \`kind: "picked"\`, \`makeCurrent: true\` („Nehmen“): Der Kandidat \`number\` wird die Wahl, wie beim Favoriten: eine neue, aktuelle Version des Ziels oder seine schon vorhandene dort wieder aktuell, ohne Ziel ein neues Asset. Das gilt auch für die bisherige Wahl, deren Version nicht mehr die aktuelle ist (\`target.version\` ≠ \`target.currentVersion\`).
- Bei beiden wird die Version der Wahl im Ziel freigegeben (\`approved\`, ADR 0025), auch eine verworfene; eine schon freigegebene bleibt, wie sie ist. Der Statusverlauf nennt den Menschen. In einem Rohmaterial-Set nur, wenn die Anfrage die Version nennt, die der Mensch ansieht (\`version\`), denn dort bestimmt der Agent mit \`set_built\`, welche Version zu einem Kandidaten gehört; passt sie nicht, 409 \`version_changed\` und nichts wird geschrieben. Ohne \`version\` wird dort nichts freigegeben (eine verworfene Version wird Entwurf).
- \`kind: "none"\` („Keiner passt“) mit Gründen und Notiz: Gibt es eine Wahl, wird ihre Version im Ziel verworfen, mit der Notiz als Begründung; spätere Versionen bleiben, wie sie sind. Die Wahl bleibt gespeichert (\`decision.pick\`). Nennt die Anfrage die Version, die der Mensch ansieht (\`version\`), und ist es nicht die, die verworfen würde (der Agent hat die Wahl inzwischen verlegt), 409 \`version_changed\` und nichts wird geschrieben.
- In einem Rohmaterial-Set (\`raw\`, ADR 0021) kopiert Kiste nie einen Kandidaten ins Ziel. Ein gebauter Kandidat (mit Version im Ziel, \`PUT …/built\`) wirkt wie oben. Ein nicht gebauter wird bei „Nehmen“ und „Passt“ nur die Wahl: Kein Ziel entsteht, die aktuelle Version des Ziels bleibt, nichts wird freigegeben, und \`decision.pick\` hat \`version: null\` und \`url: null\` (ohne Ziel auch \`ref: null\`); \`not_in_target\` gibt es dort nicht. Bauen wird ihn der Agent. „Keiner passt“ mit einer nicht gebauten Wahl verwirft die Version des Favoriten im Ziel, wenn es eine gibt.

Der Thread „Gewählt: #n statt deines Favoriten #m.“ folgt aus der Entscheidung: Ist sie \`picked\` und weicht die Wahl vom Favoriten des Agenten ab oder ist sie in einem Rohmaterial-Set nicht gebaut, gibt es danach genau einen offenen an diesem Kandidaten (Version = Nummer des Kandidaten, Autor: der Mensch); fehlt er, entsteht er, und der einer früheren Wahl wird erledigt. Bei einer nicht gebauten Wahl endet er mit „Bau daraus eine neue Version.“ (ohne Favorit: „Gewählt: #n. Bau daraus eine neue Version.“). In allen anderen Fällen (Wahl = Favorit, kein Favorit, \`none\`) wird ein offener solcher Thread erledigt.

Der Agent liest die Entscheidung im offenen Feedback (\`FeedbackGroup.decision\`), den Thread in der Gruppe des Sets. Ein entschiedenes Set nimmt weder Favorit noch Kandidaten an (409 \`set_decided\`). Braucht den Scope \`write\`, bei \`none\` dazu \`comment\` (Gründe und Notiz sind Feedback). 409 \`set_archived\`, \`target_archived\`, \`target_moved\` wie bei \`PUT …/favorite\`.`,
      middleware: [idempotent(db)] as const,
      request: { params: SetParam, ...jsonBody(DecisionInput), headers: IdempotencyHeaders },
      responses: {
        200: replayable(json(CandidateSetSchema, "Das Set mit seiner Entscheidung")),
        ...errorResponses(404),
        ...idempotencyErrors(
          "Set oder Ziel archiviert oder verschoben; bei „Passt“ ein Kandidat ohne Version im Ziel (`not_in_target`, nicht in Rohmaterial-Sets)",
        ),
      },
    }),
    (c) => {
      const input = c.req.valid("json");
      const acting = c.get("actor");
      // Agenten scheitern in `decide` an `agent_decision_forbidden`; ein fehlender Scope `comment` soll das nicht
      // verdecken und kein breiteres Token nahelegen.
      if (input.kind === "none" && acting.user?.kind !== "agent") {
        requireScope(c, acting, "comment", ["write", "comment"]);
      }
      const actor = { ...actingUser(c.get("actor")), audit: auditContext(c) };
      const { set } = decide(db, actor, c.req.valid("param").id, input);
      return c.json(toCandidateSetDto(set, publicUrl), 200);
    },
  );

  return router;
}

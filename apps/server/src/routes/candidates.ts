// Kandidaten-Sets (F-20–F-22, ADR 0006). Ein Set ist ein Asset der Art `candidate_set`; seine Kandidaten sind
// Versionen, deshalb gelten für Dateien, Renditions, Status und Kommentare die Routen unter /assets/{id}/versions.
import { createRoute, z } from "@hono/zod-openapi";
import { CANDIDATES_PER_REQUEST, DomainError, OUTCOME_NOTE_MAX_LENGTH } from "@kiste/core";
import {
  createCandidateSet,
  type Db,
  findAsset,
  getCandidateSet,
  listCandidateSets,
  listCandidates,
} from "@kiste/core/db";
import { createVersions, decide, favorite, promote } from "@kiste/core/versions";
import { allowedProjects, mayAccessProject, requireScope } from "../access.ts";
import { auditContext } from "../audit.ts";
import { actingUser } from "../auth.ts";
import { IdempotencyHeaders, idempotencyErrors, idempotent, replayable } from "../idempotency.ts";
import {
  Archive,
  createRouter,
  Description,
  errorResponses,
  json,
  jsonBody,
  Name,
  Slug,
} from "../openapi.ts";
import {
  AssetSchema,
  CandidateSchema,
  CandidateSetCreate,
  CandidateSetSchema,
  OutcomeReason,
  toAssetDto,
  toCandidateDto,
  toCandidateSetDto,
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
        makeCurrent: z.boolean().default(false).openapi({
          description:
            "`true` („Nehmen“): Die Version des Kandidaten im Ziel wird die aktuelle (ohne eine wird er eine neue). `false` („Passt“): Die aktuelle Version des Ziels bleibt; der Kandidat muss schon als Version im Ziel liegen (sonst 409 `not_in_target`)",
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
      })
      .strict()
      .openapi("SetDecisionNone", { description: "„Keiner passt“" }),
  ])
  .openapi("SetDecisionInput");

const DECIDED = "Das Set ist schon entschieden (`set_decided`)";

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
        'Ein Lauf, der aus einem früheren hervorgeht, nennt ihn in `provenance.derivedFrom`: `[{ "ref": "projekt/set", "number": 17 }]`, ein Set desselben Projekts und einen Kandidaten, den es gibt (sonst 422 `invalid`, die Meldung nennt die gültigen Nummern; ein Set eines anderen Projekts gilt als unbekannt). Die Antwort liefert die Kette als `derivedFrom` mit Name und Link. Eine Entscheidung „Keiner passt“ (`none`, `PUT /candidate-sets/{id}/decision`) am früheren Set bleibt für den Agenten offen (`GET /feedback/open`), bis ein Set mit diesem Verweis angelegt wird.\n\n`target` nennt das Ziel (ADR 0020): das Asset, in das Favorit und Wahl als Versionen kommen. Ohne `target` erbt ein Set mit `derivedFrom` das eine Ziel seiner Vorgänger; nennen sie verschiedene, ergibt es 422 `invalid`, und `target` muss angegeben werden. Ein Ziel, das inzwischen in einem anderen Projekt liegt, zählt dabei nicht (der Vorgänger zeigt es auch nicht).',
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
          archive: Archive,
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

Die Antwort ist das Set mit \`favorite\`, \`pick\` und \`target\` (Ref, Version, Link): Mit \`target.ref\` arbeitet der Agent sofort weiter. 409 \`set_decided\`: Ein Mensch hat schon entschieden, dann ein Folge-Set anlegen. 409 \`set_archived\`, \`target_archived\`: erst wiederherstellen; \`target_moved\`: Das Ziel liegt inzwischen in einem anderen Projekt. 422 \`invalid\`: Das Set hat keinen Kandidaten mit dieser Nummer.`,
      middleware: [idempotent(db)] as const,
      request: { params: SetParam, ...jsonBody(FavoriteInput), headers: IdempotencyHeaders },
      responses: {
        200: replayable(json(CandidateSetSchema, "Das Set mit Favorit, Wahl und Ziel")),
        ...errorResponses(404),
        ...idempotencyErrors(`${DECIDED}, Set oder Ziel archiviert oder verschoben`),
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
      path: "/candidate-sets/{id}/decision",
      tags,
      summary: "Entscheidung eines Menschen: einen Kandidaten nehmen oder „Keiner passt“",
      description: `Schließt das Set ab (ADR 0020, ADR 0021); eine frühere Entscheidung wird ersetzt, samt Urheber und Zeit; zurücknehmen lässt sie sich nicht. Nicht für Agenten (403 \`agent_decision_forbidden\`).

- \`kind: "picked"\`, \`makeCurrent: false\` („Passt“, ohne Angabe): Der Kandidat \`number\` wird die Wahl. Nichts wird kopiert, und die aktuelle Version des Ziels bleibt, auch wenn der Agent seit seinem Favoriten neuere hochgeladen hat. Der Kandidat muss schon als Version im Ziel liegen (409 \`not_in_target\`: dann „Nehmen“).
- \`kind: "picked"\`, \`makeCurrent: true\` („Nehmen“): Der Kandidat \`number\` wird die Wahl, wie beim Favoriten: eine neue, aktuelle Version des Ziels oder seine schon vorhandene dort wieder aktuell, ohne Ziel ein neues Asset. Das gilt auch für die bisherige Wahl, deren Version nicht mehr die aktuelle ist (\`target.version\` ≠ \`target.currentVersion\`).
- Bei beiden wird eine verworfene Version der Wahl im Ziel wieder Entwurf.
- \`kind: "none"\` („Keiner passt“) mit Gründen und Notiz: Gibt es eine Wahl, wird ihre Version im Ziel verworfen, mit der Notiz als Begründung; spätere Versionen bleiben, wie sie sind. Die Wahl bleibt gespeichert (\`decision.pick\`).

Der Thread „Gewählt: #n statt deines Favoriten #m.“ folgt aus der Entscheidung: Ist sie \`picked\` und weicht die Wahl vom Favoriten des Agenten ab, gibt es danach genau einen offenen an diesem Kandidaten (Version = Nummer des Kandidaten, Autor: der Mensch); fehlt er, entsteht er, und der einer früheren Wahl wird erledigt. In allen anderen Fällen (Wahl = Favorit, kein Favorit, \`none\`) wird ein offener solcher Thread erledigt.

Der Agent liest die Entscheidung im offenen Feedback (\`FeedbackGroup.decision\`), den Thread in der Gruppe des Sets. Ein entschiedenes Set nimmt weder Favorit noch Kandidaten an (409 \`set_decided\`). Braucht den Scope \`write\`, bei \`none\` dazu \`comment\` (Gründe und Notiz sind Feedback). 409 \`set_archived\`, \`target_archived\`, \`target_moved\` wie bei \`PUT …/favorite\`.`,
      middleware: [idempotent(db)] as const,
      request: { params: SetParam, ...jsonBody(DecisionInput), headers: IdempotencyHeaders },
      responses: {
        200: replayable(json(CandidateSetSchema, "Das Set mit seiner Entscheidung")),
        ...errorResponses(404),
        ...idempotencyErrors(
          "Set oder Ziel archiviert oder verschoben; bei „Passt“ ein Kandidat ohne Version im Ziel (`not_in_target`)",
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

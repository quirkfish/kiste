// Kandidaten-Sets (F-20–F-22, ADR 0006). Ein Set ist ein Asset der Art `candidate_set`; seine Kandidaten sind
// Versionen, deshalb gelten für Dateien, Renditions, Status und Kommentare die Routen unter /assets/{id}/versions.
import { createRoute, z } from "@hono/zod-openapi";
import { CANDIDATES_PER_REQUEST, DomainError, OUTCOME_NOTE_MAX_LENGTH } from "@kiste/core";
import {
  clearCandidateSetOutcome,
  createCandidateSet,
  type Db,
  getCandidateSet,
  listCandidateSets,
  listCandidates,
  markCandidates,
  owningProjectId,
  setCandidateSetOutcome,
} from "@kiste/core/db";
import { createVersions, promote } from "@kiste/core/versions";
import { allowedProjects, mayAccessProject } from "../access.ts";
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
  CandidateMark,
  CandidateSchema,
  CandidateSetCreate,
  CandidateSetSchema,
  OutcomeReason,
  SetOutcomeKind,
  toAssetDto,
  toCandidateDto,
  toCandidateSetDto,
  toVersionDto,
  VersionCreate,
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

const CandidatesMark = z
  .object({ ids: CandidateIds.max(1000), mark: CandidateMark })
  .strict()
  .openapi("CandidatesMark");

const PromoteTarget = z
  .discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("new-asset"),
        name: Name,
        slug: Slug.optional(),
        description: Description.optional(),
      })
      .strict()
      .openapi("PromoteToNewAsset", { description: "Neues Asset im Projekt des Sets" }),
    z
      .object({
        kind: z.literal("new-version"),
        assetId: z.string().openapi({ description: "Asset im Projekt des Sets" }),
      })
      .strict()
      .openapi("PromoteToNewVersion", { description: "Neue Versionen eines bestehenden Assets" }),
  ])
  .openapi("PromoteTarget");

const CandidatesPromote = z
  .object({
    ids: CandidateIds.max(CANDIDATES_PER_REQUEST).openapi({
      description:
        "Kandidaten-IDs; mehrere werden Versionen in dieser Reihenfolge. Jeder Kandidat lässt sich nur einmal übernehmen.",
    }),
    target: PromoteTarget,
  })
  .strict()
  .openapi("CandidatesPromote");

const CandidateList = z.object({ items: z.array(CandidateSchema) }).openapi("CandidateList");

const SetOutcomeInput = z
  .object({
    outcome: SetOutcomeKind,
    reasons: z.array(OutcomeReason).default([]).openapi({
      description:
        "Gründe aus der festen Liste; doppelte zählen einmal, sie stehen danach in der Reihenfolge der Liste. Leer ist möglich",
    }),
    note: z
      .string()
      .max(OUTCOME_NOTE_MAX_LENGTH)
      .default("")
      .openapi({ description: `Freitext, höchstens ${OUTCOME_NOTE_MAX_LENGTH} Zeichen` }),
    rejectAll: z.boolean().default(false).openapi({
      description:
        "`true`: alle noch offenen Kandidaten in derselben Transaktion verwerfen (ohne Markierung und nicht übernommen); Favoriten, schon Verworfene und Übernommene bleiben",
    }),
  })
  .strict()
  .openapi("SetOutcomeInput");

const OUTCOME_ARCHIVED = "Das Set ist archiviert (`set_archived`); erst wiederherstellen";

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
        'Ein Lauf, der aus einem früheren hervorgeht, nennt ihn in `provenance.derivedFrom`: `[{ "ref": "projekt/set", "number": 17 }]`, ein Set desselben Projekts und einen Kandidaten, den es gibt (sonst 422 `invalid`, die Meldung nennt die gültigen Nummern; ein Set eines anderen Projekts gilt als unbekannt). Die Antwort liefert die Kette als `derivedFrom` mit Name und Link. Ein Ausgang („Neuer Lauf“ oder „Keiner passt“, `PUT /candidate-sets/{id}/outcome`) am früheren Set bleibt für den Agenten offen (`GET /feedback/open`), bis ein Set mit diesem Verweis angelegt wird.',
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
      const set = createCandidateSet(
        db,
        { ...c.req.valid("json"), project: c.req.valid("param").project },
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
      summary: "Kandidaten-Sets eines Projekts mit Anzahl je Markierung, neueste zuerst",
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
      summary: "Set mit Kandidaten nach Nummer, optional nur mit einer Markierung",
      description:
        "Die `metadata` der Kandidaten hat kein `auto.raw` (die rohen PNG-Textchunks, bei ComfyUI der ganze Workflow), damit die Liste klein bleibt; es steht bei `GET /assets/{id}/versions/{n}` mit der Kandidaten-Nummer.",
      request: {
        params: SetParam,
        query: z.object({
          mark: CandidateMark.optional(),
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
            toCandidateDto(cand, allowedProjects(c.get("actor"))),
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
      return c.json({ items: candidates.map((cand) => toCandidateDto(cand, allowed)) }, 201);
    },
  );

  router.openapi(
    createRoute({
      method: "patch",
      path: "/candidate-sets/{id}/candidates",
      tags,
      summary: "Einen oder mehrere Kandidaten markieren (Favorit, verworfen, keine)",
      request: { params: SetParam, ...jsonBody(CandidatesMark) },
      responses: {
        200: json(CandidateList, "Die Kandidaten mit ihrer Markierung"),
        ...errorResponses(404, 422),
      },
    }),
    (c) => {
      const marked = markCandidates(
        db,
        actingUser(c.get("actor")),
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      const allowed = allowedProjects(c.get("actor"));
      return c.json({ items: marked.map((cand) => toCandidateDto(cand, allowed)) }, 200);
    },
  );

  router.openapi(
    createRoute({
      method: "post",
      path: "/candidate-sets/{id}/promote",
      tags,
      summary: "Kandidaten als neues Asset oder als neue Versionen eines Assets übernehmen",
      description:
        "Die neuen Versionen verweisen auf dieselben Blobs und übernehmen Notiz, Metadaten und Renditions der Kandidaten (keine Neuberechnung). Ihre Herkunft ist die des Kandidaten plus `candidate: { set, number }`; Ersteller bleibt, wer den Kandidaten angelegt hat. In der Antwort hat ihre `metadata` wie in Listen kein `auto.raw`; die neue Version selbst hat es (`GET /assets/{id}/versions/{n}`). 409: ein schon übernommener Kandidat (`conflict`), ein archiviertes Set (`set_archived`) oder ein archiviertes Ziel-Asset (`target_archived`); erst wiederherstellen.",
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
        ...idempotencyErrors("Ein Kandidat ist schon übernommen, Set oder Ziel-Asset archiviert"),
      },
    }),
    (c) => {
      const input = c.req.valid("json");
      // Das Set prüft `authorize` (Pfad). Ein Ziel-Asset aus einem fremden Projekt sieht für ein beschränktes Token
      // aus wie ein unbekanntes, mit derselben Meldung wie in `promoteCandidates`.
      if (input.target.kind === "new-version") {
        const projectId = owningProjectId(db, "asset", input.target.assetId);
        if (projectId && !mayAccessProject(c.get("actor"), projectId)) {
          throw new DomainError("invalid", "Ziel-Asset nicht gefunden");
        }
      }
      const actor = { ...actingUser(c.get("actor")), audit: auditContext(c) };
      const result = promote(db, actor, c.req.valid("param").id, input);
      return c.json(
        { asset: toAssetDto(result.asset, publicUrl), versions: result.versions.map(toVersionDto) },
        201,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "put",
      path: "/candidate-sets/{id}/outcome",
      tags,
      summary:
        "Ausgang des Laufs festhalten: „Neuer Lauf“ (Richtung aus den Favoriten) oder „Keiner passt“",
      description: `Hält fest, wie der Lauf ausging (F-25, ADR 0014), und sagt es dem Agenten: Er liest den Ausgang im offenen Feedback (\`GET /feedback/open\`, \`FeedbackGroup.outcome\`), bis ein Folge-Set mit \`provenance.derivedFrom\` auf dieses Set angelegt wird (nach \`outcome.at\`) oder der Ausgang zurückgenommen wird.

- \`outcome: "refine"\` („Neuer Lauf“): Die Favoriten dieses Moments werden die \`basis\`; sie bleibt, auch wenn später anders markiert wird.
- \`outcome: "none"\` („Keiner passt“).
- \`reasons\` (feste Liste) und \`note\` (höchstens ${OUTCOME_NOTE_MAX_LENGTH} Zeichen) gibt es für beide.
- \`rejectAll: true\` verwirft in derselben Transaktion alle noch offenen Kandidaten (ohne Markierung und nicht übernommen); scheitert etwas, ändert sich nichts. Dem Agenten erscheinen diese Markierungen wie bisher als Sichtung.

Ein vorhandener Ausgang wird ersetzt, samt Urheber und Zeit: Wer erneut entscheidet, öffnet den Punkt für den Agenten neu. „Übernommen“ ist kein Ausgang, sondern aus \`Candidate.promoted\` abgeleitet. Ein Set mit Ausgang steht bei niemandem mehr unter „Wartet auf dich“ (\`candidates\`); bei dem, der entschieden hat, steht es unter „Wartet auf Agenten“ (\`outcome\`), bis der Agent reagiert hat.

Braucht die Scopes \`write\` und \`comment\`. 409 \`set_archived\`: archivierte Sets erst wiederherstellen, wie beim Übernehmen.`,
      middleware: [idempotent(db)] as const,
      request: { params: SetParam, ...jsonBody(SetOutcomeInput), headers: IdempotencyHeaders },
      responses: {
        200: replayable(json(CandidateSetSchema, "Das Set mit seinem Ausgang")),
        ...errorResponses(404),
        ...idempotencyErrors(OUTCOME_ARCHIVED),
      },
    }),
    (c) => {
      const { outcome, ...input } = c.req.valid("json");
      const actor = { ...actingUser(c.get("actor")), audit: auditContext(c) };
      const set = setCandidateSetOutcome(db, actor, c.req.valid("param").id, {
        kind: outcome,
        ...input,
      });
      return c.json(toCandidateSetDto(set, publicUrl), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "delete",
      path: "/candidate-sets/{id}/outcome",
      tags,
      summary: "Ausgang des Laufs zurücknehmen",
      description:
        "Nimmt den Ausgang zurück: Der Punkt entfällt auch im offenen Feedback des Agenten. Markierungen, die `rejectAll` gesetzt hat, bleiben; sie lassen sich über `PATCH /candidate-sets/{id}/candidates` ändern. Ohne Ausgang ändert sich nichts (200, `outcome: null`). Braucht die Scopes `write` und `comment`. 409 `set_archived`: archivierte Sets erst wiederherstellen.",
      middleware: [idempotent(db)] as const,
      request: { params: SetParam, headers: IdempotencyHeaders },
      responses: {
        200: replayable(json(CandidateSetSchema, "Das Set ohne Ausgang")),
        ...errorResponses(404),
        ...idempotencyErrors(OUTCOME_ARCHIVED),
      },
    }),
    (c) =>
      c.json(
        toCandidateSetDto(
          clearCandidateSetOutcome(db, c.req.valid("param").id, auditContext(c)),
          publicUrl,
        ),
        200,
      ),
  );

  return router;
}

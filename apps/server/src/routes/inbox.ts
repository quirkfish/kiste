// Eingang (F-115, ADR 0012): „Wartet auf dich“ und „Wartet auf Agenten“ als abgeleitete Abfrage, dazu die Zähler für die
// Seitenleiste. Die Domänenlogik steckt in `inbox` und `inboxCounts` (core); hier kommen Akteur und Projektbeschränkung
// dazu.
import { createRoute } from "@hono/zod-openapi";
import { type Db, inbox, inboxCounts } from "@kiste/core/db";
import { actionableProjects, allowedProjects } from "../access.ts";
import type { Actor } from "../auth.ts";
import { ApiError } from "../errors.ts";
import { createRouter, errorResponses, json } from "../openapi.ts";
import { InboxCountsSchema, InboxQuery, InboxSchema, toInboxDto } from "../schemas.ts";

const DESCRIPTION = `Was auf den Benutzer wartet (\`side=me\`, „Wartet auf dich“) und was von seinen Punkten bei Agenten liegt (\`side=agents\`, „Wartet auf Agenten“), mit Session oder Token. Die Listen sind abgeleitet aus Status, Entscheidungen über Sets, Threads und Erwähnungen; es wird nichts zugewiesen und nichts hat eine Fälligkeit. Ein Eintrag je Asset bzw. Set, \`reasons\` nennt alle Gründe.

**\`me\`:**
- \`review\`: die aktuelle Version eines aktiven Assets ist in Prüfung und stammt nicht vom Benutzer, und er hat an ihr keinen offenen Wurzelthread. Kommentiert er sie, liegt der Ball beim Agenten (\`open_thread\`), bis dieser den Thread erledigt oder eine neue Version liefert; offene Threads an älteren Versionen, erledigte und fremde Threads und bloße Antworten ändern daran nichts,
- \`candidates\`: ein aktives Set hat noch keine Entscheidung (ADR 0020, \`PUT /candidate-sets/{id}/decision\`), mindestens einen Kandidaten und ist nicht überholt: Kein später angelegtes Set desselben Projekts mit demselben Ziel (\`target\`) ist entschieden oder wartet selbst (ein leeres oder archiviertes ohne Entscheidung zählt nicht). Ein Favorit des Agenten hält das Set im Eingang; Markierungen und Übernahmen ändern nichts. Ein überholtes Set bleibt über \`GET /candidate-sets/{id}\` und die Suche erreichbar und lässt sich weiter entscheiden,
- \`fix_reported\`: ein Agent hat einen Wurzelthread des Benutzers in der aktuellen Version des Assets erledigt (\`POST /comments/{id}/resolve\` mit \`version\`), und diese ist noch Entwurf oder in Prüfung; Freigeben, Verwerfen oder Wiederöffnen beendet den Punkt,
- \`mentioned\`: ein anderer erwähnt den Benutzer in einem offenen Thread.

**\`agents\`** (nur Punkte des Benutzers):
- \`open_thread\`: ein offener Wurzelthread des Benutzers an einer Version oder einem Kandidaten, den ein Agent angelegt hat,
- \`rejected\`: die aktuelle Version eines Agenten, die der Benutzer zuletzt verworfen hat; eine neue Version erledigt das. Auch die Wahl eines Sets, die bei „Keiner passt“ verworfen wurde (am Ziel),
- \`outcome\`: der Benutzer hat über ein Set eines Agenten „Keiner passt“ entschieden (\`none\`, auch ein alter Ausgang), und es folgte noch kein Folge-Set mit \`provenance.derivedFrom\` darauf.

Nur aktive Assets in aktiven Projekten, die der Akteur sieht; ein auf Projekte beschränktes Token sieht nur seine. \`review\` und \`candidates\` warten auf eine Handlung und erscheinen nur in Projekten, in denen der Benutzer mindestens Bearbeiter ist (nach Rolle, nicht nach den Scopes des Tokens: ein \`read\`-Token eines Bearbeiters sieht sie); \`fix_reported\`, \`mentioned\` und die Gründe von \`agents\` in allen sichtbaren Projekten. Sortiert nach \`changedAt\`, die jüngste Änderung zuerst; \`since\` ist der älteste Grund. Weitere Seiten mit \`cursor\` = \`nextCursor\` und denselben \`side\` und \`project\`. Bei Kandidaten-Sets stehen die Zähler im Eintrag, dieselben wie in \`GET /candidate-sets/{id}\`.`;

/** Der Benutzer, dessen Eingang es ist; das Admin-Token hat keinen. */
function inboxUser(actor: Actor) {
  if (!actor.user) {
    throw new ApiError(
      403,
      "forbidden",
      "Den Eingang gibt es nur für Benutzer; das Admin-Token hat keinen",
    );
  }
  return actor.user;
}

export function inboxRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/inbox",
      tags: ["Eingang"],
      summary: "Eingang: was auf den Benutzer wartet und was bei Agenten liegt",
      description: DESCRIPTION,
      request: {
        query: InboxQuery,
      },
      responses: {
        200: json(InboxSchema, "Einträge, jüngste Änderung zuerst"),
        ...errorResponses(404, 422),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const user = inboxUser(actor);
      const result = inbox(db, {
        ...c.req.valid("query"),
        userId: user.id,
        projectIds: allowedProjects(actor),
        actionableProjectIds: actionableProjects(actor),
      });
      return c.json(toInboxDto(result), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/inbox/counts",
      tags: ["Eingang"],
      summary: "Zähler des Eingangs für die Seitenleiste",
      description:
        "So viele Einträge haben die beiden Listen von `GET /inbox`, mit derselben Projektbeschränkung und derselben Regel für `review` und `candidates` (nur ab Bearbeiter).",
      responses: {
        200: json(InboxCountsSchema, "Zähler"),
        ...errorResponses(),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      const counts = inboxCounts(db, {
        userId: inboxUser(actor).id,
        projectIds: allowedProjects(actor),
        actionableProjectIds: actionableProjects(actor),
      });
      return c.json(counts, 200);
    },
  );

  return router;
}

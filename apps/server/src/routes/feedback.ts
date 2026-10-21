// Offenes Feedback (F-64, #51): der zentrale Einstieg für Agenten, Grundlage für `kiste feedback` und das
// MCP-Werkzeug `list_open_feedback`. Die Domänenlogik steckt in `openFeedback` (core); hier kommen Akteur,
// Projektbeschränkung und die Links in die Web-UI dazu.
import { createRoute } from "@hono/zod-openapi";
import { type Db, openFeedback } from "@kiste/core/db";
import { allowedProjects } from "../access.ts";
import { ApiError } from "../errors.ts";
import { createRouter, errorResponses, json } from "../openapi.ts";
import { FeedbackQuery, OpenFeedbackSchema, toOpenFeedbackDto } from "../schemas.ts";

const DESCRIPTION = `Was der Akteur als Nächstes bearbeiten soll, Agent oder Mensch, mit Session oder Token:

- offene Threads an Versionen und Kandidaten, die er angelegt hat (auch an übernommenen Versionen); ein eigener Wurzelkommentar erst, wenn jemand anderes geantwortet hat,
- offene Threads, in denen ihn jemand anderes @erwähnt (im Wurzelkommentar oder in einer Antwort),
- offene Verwerfungen eigener Versionen: offen, solange die verworfene Version die aktuelle ist,
- die Sichtung eigener Kandidaten: Markierungen anderer (Favorit, verworfen, zurückgenommen) und Übernahmen,
- der Ausgang eines Laufs (ADR 0014): Hat jemand anderes an einem Set, in dem der Akteur Kandidaten angelegt hat, „Neuer Lauf“ (mit der Richtung aus den Favoriten) oder „Keiner passt“ festgehalten, steht er mit Gründen und Notiz als \`outcome\` in der Gruppe des Sets. Er bleibt offen, bis der Akteur ein Folge-Set mit \`provenance.derivedFrom\` auf dieses Set anlegt (angelegt nach \`outcome.at\`) oder der Mensch ihn zurücknimmt; ein Abruf mit \`since\` zeigt ihn nur, wenn er sich seitdem geändert hat.

Ein Thread kommt nur einmal, \`reasons\` nennt die Gründe. Nur aktive Assets in aktiven Projekten; ein auf Projekte beschränktes Token sieht nur seine.

**Abrufen im Kreis.** Der erste Abruf ohne \`since\` liefert alles Offene und die Sichtung der letzten 7 Tage. Danach jeweils \`since\` = \`nextSince\` des vorigen Abrufs: Dann kommt nur, was sich seitdem geändert hat. \`nextSince\` ist die Serverzeit zu Beginn des Abrufs; ein Abruf meldet nur Änderungen vor dieser Zeit, \`since\` schließt seinen Zeitpunkt ein. So fällt jede Änderung in genau einen Abruf (Ausnahmen unter „Blättern“); was in derselben Millisekunde wie ein Abruf geschieht, kommt mit dem nächsten.

Als Änderung zählen: ein neuer Thread, eine Antwort oder Bearbeitung durch andere, das Wiederöffnen eines Threads durch andere, eine Verwerfung, eine Markierung oder Übernahme durch andere und der Ausgang eines Laufs (eine neue Entscheidung zählt wieder). Eigene Kommentare, Bearbeitungen, Markierungen, Wiederöffnen und Übernehmen zählen nicht; ältere Zeilen ohne Urheber (vor der Aufzeichnung, wer wieder geöffnet oder übernommen hat) zählen. Mit \`since\` enthält eine Gruppe nur die geänderten Punkte: \`status\` kann etwa \`rejected\` sein und \`rejection\` trotzdem \`null\`, weil die Verwerfung älter ist.

**Nicht** als Änderung erkannt werden Vorgänge ohne eigenen Zeitstempel: eine ältere verworfene Version wieder als aktuell markieren, ein Asset oder Projekt aus dem Archiv holen, ein Asset verschieben. Was dadurch offen wird, trägt alte Zeiten und erscheint nur in einem Abruf ohne \`since\`.

**Blättern.** Gruppen (Assets bzw. Kandidaten-Sets) nach ihrem ältesten Punkt, älteste zuerst, darin jeder Punkt nach seiner Zeit; je Seite höchstens \`limit\` Gruppen. Weitere Seiten mit \`cursor\` = \`nextCursor\`: Der Cursor trägt Abrufzeit, \`since\` und \`project\` der ersten Seite, Angaben dazu im Request zählen dann nicht. Alle Seiten tragen dasselbe \`nextSince\`; \`since\` erst nach der letzten Seite darauf vorrücken. Ändert sich während des Blätterns etwas, kann eine Gruppe ein zweites Mal kommen, es fehlt aber keine; die Änderung selbst kommt mit dem nächsten Abruf. Ausnahmen, in denen etwas nur noch in einem Abruf ohne \`since\` erscheint:

- die Vorgänge ohne Zeitstempel oben;
- eine Antwort, die während des Blätterns geschrieben und wieder gelöscht wird: Ihr Thread fehlt auf den restlichen Seiten. Liegt seine letzte Änderung ohne diese Antwort vor \`nextSince\`, meldet ihn auch der nächste Abruf mit \`since\` nicht, sonst schon;
- eine eigene Markierung an einem übernommenen Kandidaten während des Blätterns: Der Kandidat fehlt auf den restlichen Seiten, und weil eine eigene Markierung nicht zählt, erscheint die Übernahme nur noch in einem Abruf ohne \`since\` (solange sie keine 7 Tage zurückliegt).

Links zeigen absolut in die Web-UI. Kommentare kommen als Markdown, rohe Metadaten nie.`;

export function feedbackRoutes(db: Db, publicUrl: string) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/feedback/open",
      tags: ["Feedback"],
      summary:
        "Offenes Feedback des Akteurs: Kommentare, Verwerfungen und Sichtung, gruppiert nach Asset bzw. Set",
      description: DESCRIPTION,
      request: {
        query: FeedbackQuery,
      },
      responses: {
        200: json(OpenFeedbackSchema, "Offenes Feedback"),
        ...errorResponses(404, 422),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      if (!actor.user) {
        throw new ApiError(
          403,
          "forbidden",
          "Offenes Feedback gibt es nur für Benutzer; das Admin-Token hat keinen",
        );
      }
      const { since, ...query } = c.req.valid("query");
      const result = openFeedback(db, {
        ...query,
        userId: actor.user.id,
        projectIds: allowedProjects(actor),
        since: since === undefined ? undefined : new Date(since),
      });
      return c.json(toOpenFeedbackDto(result, publicUrl, allowedProjects(actor)), 200);
    },
  );

  return router;
}

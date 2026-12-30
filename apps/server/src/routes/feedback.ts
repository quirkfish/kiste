// Open feedback (F-64): the central entry point for agents, basis of `kiste feedback` and the MCP tool
// `list_open_feedback`. The domain logic is in `openFeedback` (core); actor, project restriction and the links into
// the web UI are added here.
import { createRoute } from "@hono/zod-openapi";
import { type Db, openFeedback } from "@kiste/core/db";
import { allowedProjects } from "../access.ts";
import { ApiError } from "../errors.ts";
import { createRouter, errorResponses, json } from "../openapi.ts";
import type { PublicUrl } from "../public-url.ts";
import { FeedbackQuery, OpenFeedbackSchema, toOpenFeedbackDto } from "../schemas.ts";

const DESCRIPTION = `What the actor should work on next, agent or human, with session or token:

- open threads on versions and candidates they created (also on versions from favorite, pick or keeping); an own root comment only once someone else has replied,
- open threads in which someone else @mentions them (in the root comment or in a reply),
- open rejections of their own versions: open as long as the rejected version is the current one,
- the decision on a set (ADR 0020): if someone else has decided on a set in which the actor created candidates, it appears as \`decision\` in the set's group. "None fits" (\`none\`, with reasons and a note) stays open until the actor creates a follow-up set with \`provenance.derivedFrom\` pointing to this set (created after \`decision.at\`); a request with \`since\` only shows it if it has changed since then. \`picked\` is information and appears only in the window of the request.

A thread comes only once, \`reasons\` names the reasons. Only active assets in active projects; a token restricted to projects sees only its own.

**Polling in a loop.** The first request without \`since\` returns everything open and the \`picked\` decisions of the last 7 days. After that, each time \`since\` = \`nextSince\` of the previous request: then only what has changed since then comes. \`nextSince\` is the server time at the start of the request; a request only reports changes before this time, \`since\` includes its point in time. This way every change falls into exactly one request (exceptions under "Paging"); what happens in the same millisecond as a request comes with the next one.

Changes are: a new thread, a reply or edit by others, the reopening of a thread by others, a rejection and the decision on a set (a new decision counts again). Own comments, edits, reopenings and decisions do not count; older rows without an author (from before recording who reopened) count. With \`since\` a group contains only the changed items: \`status\` can be \`rejected\`, for example, while \`rejection\` is still \`null\` because the rejection is older.

**Not** recognized as changes are operations without their own timestamp: marking an older rejected version as current again, restoring an asset or project from the archive, moving an asset. What becomes open through them carries old times and only appears in a request without \`since\`.

**Paging.** Groups (assets or candidate sets) by their oldest item, oldest first, within them each item by its time; at most \`limit\` groups per page. Further pages with \`cursor\` = \`nextCursor\`: the cursor carries the request time, \`since\` and \`project\` of the first page, values for them in the request then do not count. All pages carry the same \`nextSince\`; only move \`since\` forward to it after the last page. If something changes while paging, a group can come a second time, but none is missing; the change itself comes with the next request. Exceptions in which something only appears in a request without \`since\`:

- the operations without a timestamp above;
- a reply that is written and deleted again while paging: its thread is missing from the remaining pages. If its last change without this reply lies before \`nextSince\`, the next request with \`since\` does not report it either, otherwise it does.

Links point absolutely into the web UI. Comments come as Markdown, raw metadata never.`;

export function feedbackRoutes(db: Db, publicUrl: PublicUrl) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "get",
      path: "/feedback/open",
      tags: ["Feedback"],
      summary:
        "Open feedback of the actor: comments, rejections and decisions on sets, grouped by asset or set",
      description: DESCRIPTION,
      request: {
        query: FeedbackQuery,
      },
      responses: {
        200: json(OpenFeedbackSchema, "Open feedback"),
        ...errorResponses(404, 422),
      },
    }),
    (c) => {
      const actor = c.get("actor");
      if (!actor.user) {
        throw new ApiError(
          403,
          "forbidden",
          "Open feedback only exists for users; the admin token has none",
        );
      }
      const { since, ...query } = c.req.valid("query");
      const result = openFeedback(db, {
        ...query,
        userId: actor.user.id,
        projectIds: allowedProjects(actor),
        since: since === undefined ? undefined : new Date(since),
      });
      return c.json(toOpenFeedbackDto(result, publicUrl(c)), 200);
    },
  );

  return router;
}

// Inbox (F-115, ADR 0012): "Waiting for you" and "Waiting for agents" as a derived query, plus the counters for the
// sidebar. The domain logic is in `inbox` and `inboxCounts` (core); actor and project restriction are added here.
import { createRoute } from "@hono/zod-openapi";
import { type Db, inbox, inboxCounts } from "@kiste/core/db";
import { actionableProjects, allowedProjects } from "../access.ts";
import type { Actor } from "../auth.ts";
import { ApiError } from "../errors.ts";
import { createRouter, errorResponses, json } from "../openapi.ts";
import { InboxCountsSchema, InboxQuery, InboxSchema, toInboxDto } from "../schemas.ts";

const DESCRIPTION = `What is waiting for the user (\`side=me\`, "Waiting for you") and which of their items are with agents (\`side=agents\`, "Waiting for agents"), with session or token. The lists are derived from status, decisions on sets, threads and mentions; nothing is assigned and nothing has a due date. One entry per asset or set, \`reasons\` names all reasons.

**\`me\`:** only what cannot proceed without a human (ADR 0021).
- \`candidates\`: an active set has no decision yet (ADR 0020, \`PUT /candidate-sets/{id}/decision\`), at least one candidate, no favorite and is not superseded: no set created later in the same project with the same target (\`target\`) is decided or active with at least one candidate, with or without a favorite (an empty or archived one without a decision does not count). Without a favorite the agent leaves the pick to the human; a set with a favorite never waits, the favorite applies until a human decides otherwise. Kept candidates change nothing. A superseded set stays reachable via \`GET /candidate-sets/{id}\` and the search and can still be decided,
- \`fix_reported\`: an agent has resolved a root thread of the user in the current version of the asset (\`POST /comments/{id}/resolve\` with \`version\`), and that version is still a draft or in review; approving, rejecting or reopening ends the item, as does a new open root thread of the user on the current version: then the ball is with the agent (\`open_thread\`). Threads on older versions, other people's threads and mere replies change nothing about it,
- \`mentioned\`: someone else mentions the user in an open thread.

**\`agents\`** (only the user's items):
- \`open_thread\`: an open root thread of the user on a version or candidate created by an agent,
- \`rejected\`: the current version of an agent that the user last rejected; a new version resolves it. Also the pick of a set that was rejected with "None fits" (on the target),
- \`outcome\`: the user decided "None fits" on an agent's set (\`none\`), and no follow-up set with \`provenance.derivedFrom\` on it has come yet.

Only active assets in active projects the actor sees; a token restricted to projects sees only its own. \`candidates\` only appears in projects in which the user is at least editor (by role, not by the token's scopes: an editor's \`read\` token sees it); \`fix_reported\`, \`mentioned\` and the reasons of \`agents\` in all visible projects. Sorted by \`changedAt\`, the most recent change first; \`since\` is the oldest reason. Further pages with \`cursor\` = \`nextCursor\` and the same \`side\` and \`project\`. For candidate sets the counters are in the entry, the same as in \`GET /candidate-sets/{id}\`.`;

/** The user whose inbox it is; the admin token has none. */
function inboxUser(actor: Actor) {
  if (!actor.user) {
    throw new ApiError(
      403,
      "forbidden",
      "The inbox only exists for users; the admin token has none",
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
      tags: ["Inbox"],
      summary: "Inbox: what is waiting for the user and what is with agents",
      description: DESCRIPTION,
      request: {
        query: InboxQuery,
      },
      responses: {
        200: json(InboxSchema, "Entries, most recent change first"),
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
      tags: ["Inbox"],
      summary: "Inbox counters for the sidebar",
      description:
        "How many entries the two lists of `GET /inbox` have, with the same project restriction and the same rule for `candidates` (from editor only).",
      responses: {
        200: json(InboxCountsSchema, "Counters"),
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

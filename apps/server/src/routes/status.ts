import { createRoute, z } from "@hono/zod-openapi";
import { type Db, listStatusChanges, setVersionStatus } from "@kiste/core/db";
import { requireScope } from "../access.ts";
import { auditContext } from "../audit.ts";
import { actingUser } from "../auth.ts";
import { createRouter, errorResponse, errorResponses, json, jsonBody } from "../openapi.ts";
import {
  StatusChangeSchema,
  StatusUpdate,
  toStatusChangeDto,
  toVersionDto,
  VersionSchema,
} from "../schemas.ts";

const AssetParam = z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) });
const VersionParams = AssetParam.extend({
  n: z.coerce
    .number()
    .int()
    .min(1)
    .openapi({ param: { name: "n", in: "path" }, description: "Version number" }),
});
const tags = ["Status"];

/** The statuses that judge a version (issue #35): with an API token only with the scope `verdict`. */
const VERDICTS: ReadonlySet<string> = new Set(["approved", "rejected"]);

const StatusHistory = z.object({ items: z.array(StatusChangeSchema) }).openapi("StatusHistory");

export function statusRoutes(db: Db) {
  const router = createRouter();

  router.openapi(
    createRoute({
      method: "post",
      path: "/assets/{id}/versions/{n}/status",
      tags,
      summary:
        "Set the status of a version (draft, review, approved, rejected), optionally with a reason; counts as activity",
      description:
        "Every change to another status is allowed. With the same status nothing changes: no history row, 200 with the unchanged version (safe to repeat). Exception: rejecting an already rejected version again with a non-empty reason that differs from the reason of the last rejection (if it has none, it counts as empty) yields 409 with the code `already_rejected`; `error.details` names the existing rejection (`reason`, `by`, `at`), nothing changes. With the same reason or without one it stays 200. A rejection is open as long as the rejected version is the current one of the asset. Agents only set `draft` and `review`; `approved` and `rejected` yield 403 with the code `agent_status_forbidden` for them. The same applies to every change by an agent on a version that is already `approved` or `rejected`: a human has judged it, the agent's way is a new version. With an API token, `approved` and `rejected` also need the scope `verdict` (403 `insufficient_scope` otherwise); a token never has it by default. Likewise a human's token without `verdict` changes nothing on a version that is already `approved` or `rejected` (403 `insufficient_scope`, `error.details.scope` = `verdict`).",
      request: { params: VersionParams, ...jsonBody(StatusUpdate) },
      responses: {
        200: json(VersionSchema, "Version with the new status"),
        ...errorResponses(404),
        409: errorResponse(
          "Already rejected, with a different reason (`already_rejected`); `error.details`: `reason` (or `null`), `by` (user or `null`) and `at` (ISO time or `null`) of the existing rejection",
        ),
      },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      const input = c.req.valid("json");
      const acting = c.get("actor");
      // Approving and rejecting are verdicts (issue #35): a human's token needs the scope `verdict`. Agents fail in
      // `setVersionStatus` with `agent_status_forbidden`; a missing scope should not hide that.
      if (VERDICTS.has(input.status) && acting.user?.kind !== "agent") {
        requireScope(c, acting, "verdict", ["write", "verdict"]);
      }
      const actor = { ...actingUser(acting), audit: auditContext(c) };
      const version = setVersionStatus(db, actor, id, n, input);
      return c.json(toVersionDto(version), 200);
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/versions/{n}/status-history",
      tags,
      summary: "Status changes of a version with actor, time and reason, oldest first",
      request: { params: VersionParams },
      responses: { 200: json(StatusHistory, "History"), ...errorResponses(404) },
    }),
    (c) => {
      const { id, n } = c.req.valid("param");
      return c.json(
        { items: listStatusChanges(db, id, { version: n }).map(toStatusChangeDto) },
        200,
      );
    },
  );

  router.openapi(
    createRoute({
      method: "get",
      path: "/assets/{id}/status-history",
      tags,
      summary: "Status changes of all versions of an asset, oldest first",
      request: { params: AssetParam },
      responses: { 200: json(StatusHistory, "History"), ...errorResponses(404) },
    }),
    (c) =>
      c.json({ items: listStatusChanges(db, c.req.valid("param").id).map(toStatusChangeDto) }, 200),
  );

  return router;
}

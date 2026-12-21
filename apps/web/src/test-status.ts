// Status endpoints of the fake server (see `test-utils.tsx`), modelled on the real server: any change to another status is
// allowed, the same status changes nothing, the history records actor, time and reason. Rejecting an already rejected
// version again with a different, non-blank reason gives 409 `already_rejected`.

import { STATUS_REASON_MAX_LENGTH, VERSION_STATUSES } from "@kiste/core";
import type { Comment, SearchHit, StatusChange, UserRef, Version } from "@quirkfish/kiste-api";

const NOW = Date.parse("2026-01-01T00:00:00.000Z");

const error = (status: number, code: string, message = code, details?: unknown) =>
  Response.json({ error: { code, message, details } }, { status });

/** Status change with defaults: draft → rejected, by the admin token (no actor), on version 1. */
export function statusChange(
  assetId: string,
  id: string,
  fields: Partial<StatusChange> = {},
): StatusChange {
  return {
    id,
    assetId,
    versionId: `${assetId}-v${fields.version ?? 1}`,
    version: 1,
    from: "draft",
    to: "rejected",
    reason: null,
    actor: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...fields,
  };
}

/** A status change made by "someone else" (see `FakeState.decidedElsewhere`). */
export type ElsewhereChange = {
  to: Version["status"];
  reason?: string | null;
  /** `null`: the admin token. */
  actor: UserRef | null;
  /** Instead of the existing rejection, a following 409 `already_rejected` sends these `details` (e.g. an unknown shape). */
  details?: unknown;
};

type Data = {
  assets: SearchHit[];
  versions: Record<string, Version[]>;
  statusChanges: StatusChange[];
  comments: Comment[];
  me: { id: string; handle: string; name: string };
  /** Per `<asset ID>/<version number>` a change that takes effect there once, before the next status change. */
  elsewhere: Map<string, ElsewhereChange>;
};

/** Writes a change of the version to the history and sets the status on version and asset. */
function applyChange(
  data: Data,
  asset: SearchHit,
  version: Version,
  change: { to: Version["status"]; reason: string | null; actor: UserRef | null },
) {
  const at = new Date(NOW + (data.comments.length + data.statusChanges.length + 1) * 60_000);
  data.statusChanges.push(
    statusChange(asset.id, `s${data.statusChanges.length + 1}`, {
      versionId: version.id,
      version: version.number,
      from: version.status,
      to: change.to,
      reason: change.reason,
      actor: change.actor,
      createdAt: at.toISOString(),
    }),
  );
  version.status = change.to;
  if (asset.currentVersion === version.number) asset.status = version.status;
  asset.updatedAt = at.toISOString();
}

/** `POST …/versions/{n}/status`, `GET …/versions/{n}/status-history` and `GET /assets/{id}/status-history`. */
export function statusApi(data: Data, route: string, body: Record<string, unknown> | undefined) {
  const [method, path = ""] = route.split(" ");
  const match = path.match(/^\/assets\/([^/]+)\/(?:versions\/(\d+)\/)?(status|status-history)$/);
  if (!match) return undefined;
  const [, assetId, number, action] = match;
  const asset = data.assets.find((a) => a.id === assetId);
  if (!asset) return error(404, "not_found");
  const version =
    number === undefined ? undefined : data.versions[asset.id]?.find((v) => v.number === +number);
  if (number !== undefined && !version) return error(404, "not_found");

  if (method === "GET" && action === "status-history") {
    const items = data.statusChanges.filter(
      (c) => c.assetId === asset.id && (!version || c.version === version.number),
    );
    return Response.json({ items });
  }
  if (method === "POST" && action === "status" && version) {
    const status = body?.status;
    const reason = body?.reason;
    const valid =
      VERSION_STATUSES.includes(status as never) &&
      (reason === undefined ||
        (typeof reason === "string" && reason.length <= STATUS_REASON_MAX_LENGTH));
    if (!valid) return error(400, "validation_failed");
    // Someone else was faster (the test's view is stale).
    const key = `${asset.id}/${version.number}`;
    const other = data.elsewhere.get(key);
    if (other) {
      data.elsewhere.delete(key);
      applyChange(data, asset, version, { ...other, reason: other.reason ?? null });
    }
    const details = other && "details" in other ? { override: other.details } : undefined;
    const trimmed = typeof reason === "string" ? reason.trim() || null : null;
    if (version.status === status) {
      if (status === "rejected" && trimmed !== null) {
        const rejections = data.statusChanges.filter(
          (c) => c.assetId === asset.id && c.version === version.number && c.to === "rejected",
        );
        const last = rejections[rejections.length - 1];
        if ((last?.reason ?? null) !== trimmed) {
          return error(
            409,
            "already_rejected",
            "The version is already rejected",
            details
              ? details.override
              : {
                  reason: last?.reason ?? null,
                  by: last?.actor ?? null,
                  at: last?.createdAt ?? null,
                },
          );
        }
      }
      return Response.json(version);
    }
    applyChange(data, asset, version, {
      to: status as Version["status"],
      reason: trimmed,
      actor: { ...data.me, kind: "human" },
    });
    return Response.json(version);
  }
  return undefined;
}

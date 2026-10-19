// Status-Endpunkte des Fake-Servers (siehe `test-utils.tsx`), nach dem Vorbild des echten Servers: jeder Wechsel zu einem
// anderen Status ist erlaubt, derselbe Status ändert nichts, der Verlauf hält Akteur, Zeit und Begründung fest.
import type { Comment, SearchHit, StatusChange, Version } from "@kiste/api";
import { STATUS_REASON_MAX_LENGTH, VERSION_STATUSES } from "@kiste/core";

const NOW = Date.parse("2026-01-01T00:00:00.000Z");

const error = (status: number, code: string, message = code) =>
  Response.json({ error: { code, message } }, { status });

/** Statuswechsel mit Standardwerten: Entwurf → verworfen, vom Admin-Token (ohne Akteur) an Version 1. */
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

type Data = {
  assets: SearchHit[];
  versions: Record<string, Version[]>;
  statusChanges: StatusChange[];
  comments: Comment[];
  me: { id: string; handle: string; name: string };
};

/** `POST …/versions/{n}/status`, `GET …/versions/{n}/status-history` und `GET /assets/{id}/status-history`. */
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
    if (version.status === status) return Response.json(version);

    const at = new Date(NOW + (data.comments.length + data.statusChanges.length + 1) * 60_000);
    data.statusChanges.push(
      statusChange(asset.id, `s${data.statusChanges.length + 1}`, {
        versionId: version.id,
        version: version.number,
        from: version.status,
        to: status as Version["status"],
        reason: typeof reason === "string" ? reason.trim() || null : null,
        actor: { ...data.me, kind: "human" },
        createdAt: at.toISOString(),
      }),
    );
    version.status = status as Version["status"];
    if (asset.currentVersion === version.number) asset.status = version.status;
    asset.updatedAt = at.toISOString();
    return Response.json(version);
  }
  return undefined;
}

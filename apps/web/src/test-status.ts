// Status-Endpunkte des Fake-Servers (siehe `test-utils.tsx`), nach dem Vorbild des echten Servers: jeder Wechsel zu einem
// anderen Status ist erlaubt, derselbe Status ändert nichts, der Verlauf hält Akteur, Zeit und Begründung fest. Eine schon
// verworfene Version mit einer anderen, nicht leeren Begründung erneut verwerfen ergibt 409 `already_rejected` (#185).
import type { Comment, SearchHit, StatusChange, UserRef, Version } from "@kiste/api";
import { STATUS_REASON_MAX_LENGTH, VERSION_STATUSES } from "@kiste/core";

const NOW = Date.parse("2026-01-01T00:00:00.000Z");

const error = (status: number, code: string, message = code, details?: unknown) =>
  Response.json({ error: { code, message, details } }, { status });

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

/** Ein Statuswechsel, den „jemand anderes“ vornimmt (siehe `FakeState.decidedElsewhere`). */
export type ElsewhereChange = {
  to: Version["status"];
  reason?: string | null;
  /** `null`: das Admin-Token. */
  actor: UserRef | null;
  /** Statt der bestehenden Verwerfung schickt ein folgender 409 `already_rejected` diese `details` (etwa eine unbekannte Form). */
  details?: unknown;
};

type Data = {
  assets: SearchHit[];
  versions: Record<string, Version[]>;
  statusChanges: StatusChange[];
  comments: Comment[];
  me: { id: string; handle: string; name: string };
  /** Je `<Asset-ID>/<Versionsnummer>` ein Wechsel, der vor der nächsten Statusänderung dort greift, einmal. */
  elsewhere: Map<string, ElsewhereChange>;
};

/** Schreibt einen Wechsel der Version in den Verlauf und setzt den Status an Version und Asset. */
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
    // Jemand anderes war schneller (die Ansicht des Tests ist veraltet).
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
            "Die Version ist schon verworfen",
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

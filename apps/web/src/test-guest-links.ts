// Endpunkte der Gast-Links für den Fake-Server (siehe `test-utils.tsx`), nach dem Vorbild des echten Servers (#212):
// Anlegen (`POST /share-links`), Liste je Asset und Widerrufen, mit den Rollen- und Zustandsregeln von ADR 0019. Der Link
// mit dem Token steht nur in der Antwort auf das Anlegen.
import type { Project, ProjectRole, SearchHit, ShareLink, UserRef, Version } from "@kiste/api";
import { roleAtLeast, SHARE_LINK_DEFAULT_DAYS, SHARE_LINK_MAX_DAYS } from "@kiste/core";

const NOW = "2026-01-01T00:00:00.000Z";
const DAY_MS = 24 * 60 * 60 * 1000;

const error = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });

/** Ersteller der Gast-Links, die ein Test vorgibt, wenn er keinen nennt. */
export const LINK_CREATOR: UserRef = {
  id: "u-anna",
  handle: "anna",
  name: "Anna Berg",
  kind: "human",
};

/** Gast-Link mit Standardwerten: aktiv, Version 1, ohne Etikett, nie geöffnet, von Anna. */
export function shareLink(id: string, fields: Partial<ShareLink> = {}): ShareLink {
  return {
    id,
    label: "",
    version: 1,
    createdBy: LINK_CREATOR,
    createdAt: NOW,
    expiresAt: "2026-01-08T00:00:00.000Z",
    revokedAt: null,
    revokedBy: null,
    lastAccessedAt: null,
    state: "active",
    ...fields,
  };
}

/** Klartext-Token des `n`-ten Gast-Links, den der Fake anlegt (ab 1): 43 Zeichen base64url wie beim echten. */
export const guestTokenOf = (n: number) =>
  `GuestFake${String(n).padStart(4, "0")}${"g".repeat(30)}`;

export type GuestLinkData = {
  /** Gast-Links je Asset-ID, neueste zuerst; der Fake ändert sie direkt. */
  links: Record<string, ShareLink[]>;
  assets: SearchHit[];
  projects: Project[];
  versions: Record<string, Version[]>;
  me: UserRef & { isAdmin: boolean };
  publicUrl: string;
  created: { count: number };
};

/** Die Rolle der Person im Projekt des Assets; globale Admins sind überall Projekt-Admin. */
function roleOf(data: GuestLinkData, asset: SearchHit): ProjectRole | undefined {
  if (data.me.isAdmin) return "project_admin";
  return data.projects.find((p) => p.id === asset.projectId || p.slug === asset.projectSlug)?.role;
}

/** `/share-links…` und `GET /assets/{id}/share-links`; `undefined` für alle anderen Routen. */
export function guestLinksApi(
  data: GuestLinkData,
  route: string,
  body: Record<string, unknown> | undefined,
) {
  const [method, path = ""] = route.split(" ");

  const list = path.match(/^\/assets\/([^/]+)\/share-links$/);
  if (list) {
    if (method !== "GET") return undefined;
    const asset = data.assets.find((a) => a.id === list[1]);
    const role = asset && roleOf(data, asset);
    if (!asset || !role) return error(404, "not_found");
    if (!roleAtLeast(role, "editor")) return error(403, "insufficient_role");
    return Response.json({ items: data.links[asset.id] ?? [] });
  }

  if (method === "POST" && path === "/share-links") {
    const days = body?.expiresInDays ?? SHARE_LINK_DEFAULT_DAYS;
    if (
      typeof days !== "number" ||
      !Number.isInteger(days) ||
      days < 1 ||
      days > SHARE_LINK_MAX_DAYS
    ) {
      return error(400, "validation_failed");
    }
    const asset = data.assets.find((a) => a.id === body?.assetId);
    const role = asset && roleOf(data, asset);
    if (!asset || !role) return error(404, "not_found");
    if (!roleAtLeast(role, "editor")) return error(403, "insufficient_role");
    if (asset.kind === "candidate_set" || asset.currentVersion === null)
      return error(422, "invalid");
    const project = data.projects.find((p) => p.id === asset.projectId);
    if (asset.archivedAt || project?.archivedAt) return error(409, "conflict");
    const number = (body?.version as number | undefined) ?? asset.currentVersion;
    if (!(data.versions[asset.id] ?? []).some((v) => v.number === number)) {
      return error(404, "not_found");
    }
    data.created.count++;
    const createdAt = new Date().toISOString();
    const link = shareLink(`sl${data.created.count}`, {
      label: String(body?.label ?? "").trim(),
      version: number,
      createdBy: { id: data.me.id, handle: data.me.handle, name: data.me.name, kind: "human" },
      createdAt,
      expiresAt: new Date(Date.parse(createdAt) + days * DAY_MS).toISOString(),
    });
    data.links[asset.id] = [link, ...(data.links[asset.id] ?? [])];
    const { id, label, version, expiresAt } = link;
    return Response.json(
      {
        id,
        url: `${data.publicUrl}/s/${guestTokenOf(data.created.count)}`,
        label,
        version,
        expiresAt,
        createdAt,
      },
      { status: 201 },
    );
  }

  const revoke = path.match(/^\/share-links\/([^/]+)\/revoke$/);
  if (method === "POST" && revoke) {
    const entry = Object.entries(data.links)
      .flatMap(([assetId, links]) => links.map((link) => ({ assetId, link })))
      .find(({ link }) => link.id === revoke[1]);
    const asset = entry && data.assets.find((a) => a.id === entry.assetId);
    const role = asset && roleOf(data, asset);
    if (!entry || !role) return error(404, "not_found");
    const { link } = entry;
    const own = link.createdBy.id === data.me.id;
    if (!roleAtLeast(role, "editor") || (!own && !roleAtLeast(role, "project_admin"))) {
      return error(403, "insufficient_role");
    }
    if (link.state === "active" || link.state === "suspended") {
      link.state = "revoked";
      link.revokedAt = new Date().toISOString();
      link.revokedBy = {
        id: data.me.id,
        handle: data.me.handle,
        name: data.me.name,
        kind: "human",
      };
    }
    return Response.json(link);
  }
  return undefined;
}

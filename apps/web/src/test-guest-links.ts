// Guest link endpoints for the fake server (see `test-utils.tsx`), modelled on the real server: create
// (`POST /share-links`), list per asset and revoke, with the role and state rules of ADR 0019. The link with the token
// is only in the response to the create request.

import { roleAtLeast, SHARE_LINK_DEFAULT_DAYS, SHARE_LINK_MAX_DAYS } from "@kiste/core";
import type {
  Project,
  ProjectRole,
  SearchHit,
  ShareLink,
  UserRef,
  Version,
} from "@quirkfish/kiste-api";

const NOW = "2026-01-01T00:00:00.000Z";
const DAY_MS = 24 * 60 * 60 * 1000;

const error = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });

/** Creator of the guest links a test sets up, when it names none. */
export const LINK_CREATOR: UserRef = {
  id: "u-anna",
  handle: "anna",
  name: "Anna Berg",
  kind: "human",
};

/** A guest link with defaults: active, version 1, no label, never opened, by Anna. */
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

/** Plain-text token of the `n`-th guest link the fake creates (from 1): 43 base64url characters like the real one. */
export const guestTokenOf = (n: number) =>
  `GuestFake${String(n).padStart(4, "0")}${"g".repeat(30)}`;

export type GuestLinkData = {
  /** Guest links per asset ID, newest first; the fake changes them directly. */
  links: Record<string, ShareLink[]>;
  assets: SearchHit[];
  projects: Project[];
  versions: Record<string, Version[]>;
  me: UserRef & { isAdmin: boolean };
  publicUrl: string;
  created: { count: number };
};

/** The person's role in the asset's project; global admins are project admin everywhere. */
function roleOf(data: GuestLinkData, asset: SearchHit): ProjectRole | undefined {
  if (data.me.isAdmin) return "project_admin";
  return data.projects.find((p) => p.id === asset.projectId || p.slug === asset.projectSlug)?.role;
}

/** `/share-links…` and `GET /assets/{id}/share-links`; `undefined` for all other routes. */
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

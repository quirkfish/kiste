// Kommentar- und Benutzer-Endpunkte des Fake-Servers (siehe `test-utils.tsx`), nach dem Vorbild des echten Servers:
// Rechte (eigene Kommentare, Admins auch fremde), 409 beim Löschen eines Wurzelkommentars mit Antworten anderer,
// Zähler `openComments` am Asset.
import type { Comment, SearchHit, UserRef, Version } from "@kiste/api";
import { type Anchor, anchorPixels } from "@kiste/core/anchors";
import { mentionedHandles } from "@kiste/core/mentions";

export type FakeUser = { id: string; handle: string; name: string; kind: string; isAdmin: boolean };

export const CONFLICT_MESSAGE =
  "Der Kommentar hat Antworten anderer; löschen kann ihn dann nur ein Admin";

const NOW = Date.parse("2026-01-01T00:00:00.000Z");

const error = (status: number, code: string, message = code) =>
  Response.json({ error: { code, message } }, { status });

/** Kommentar mit Standardwerten: offener Wurzelkommentar der Admin-Token (ohne Autor) zu Version 1. */
export function comment(assetId: string, id: string, fields: Partial<Comment> = {}): Comment {
  return {
    id,
    assetId,
    versionId: `${assetId}-v${fields.version ?? 1}`,
    version: 1,
    parentId: null,
    author: null,
    body: "Kommentar",
    anchor: null,
    anchorPx: null,
    state: fields.parentId ? null : "open",
    mentions: [],
    resolvedBy: null,
    resolvedAt: null,
    resolvedInVersion: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    editedAt: null,
    editedBy: null,
    ...fields,
  };
}

type Data = {
  assets: SearchHit[];
  comments: Comment[];
  users: UserRef[];
  versions: Record<string, Version[]>;
  me: FakeUser;
};

/** Wie auf dem Server (derselbe Parser): bekannte Handles aus `@handle` im Text, klein geschrieben und ohne Doppelte. */
const mentionsIn = (body: string, users: UserRef[]) =>
  mentionedHandles(body).filter((handle) => users.some((user) => user.handle === handle));

/** Zähler und Aktivität des Assets nach einer Änderung an seinen Kommentaren. */
function touch(data: Data, assetId: string) {
  const asset = data.assets.find((a) => a.id === assetId);
  if (!asset) return;
  asset.openComments = data.comments.filter(
    (c) => c.assetId === assetId && c.parentId === null && c.state === "open",
  ).length;
  asset.updatedAt = new Date(NOW + (data.comments.length + 1) * 60_000).toISOString();
}

/** Die Bildgröße einer Version laut `metadata.auto.image`, wie der Server sie für `anchorPx` liest. */
function imageSizeOf(version: Version) {
  const image = (
    version.metadata.auto as { image?: { width?: number; height?: number } } | undefined
  )?.image;
  return image?.width && image.height ? { width: image.width, height: image.height } : null;
}

/** `GET/POST /assets/{id}/comments`, `PATCH/DELETE /comments/{id}`, `…/resolve`, `…/reopen` und `GET /users`. */
export function commentsApi(
  data: Data,
  route: string,
  body: Record<string, unknown> | undefined,
  query: URLSearchParams,
) {
  const [method, path = ""] = route.split(" ");
  const { me } = data;
  const actor: UserRef = { id: me.id, handle: me.handle, name: me.name, kind: "human" };

  if (route === "GET /users") {
    const prefix = (query.get("prefix") ?? "").replace(/^@/, "").toLowerCase();
    const items = data.users
      .filter(
        (user) => user.handle.startsWith(prefix) || user.name.toLowerCase().startsWith(prefix),
      )
      .slice(0, Number(query.get("limit") ?? 50));
    return Response.json({ items });
  }

  const onAsset = path.match(/^\/assets\/([^/]+)\/comments$/);
  if (onAsset) {
    const asset = data.assets.find((a) => a.id === onAsset[1]);
    if (!asset) return error(404, "not_found");
    if (method === "GET") {
      const version = query.get("version");
      const all = data.comments.filter(
        (c) => c.assetId === asset.id && (!version || c.version === Number(version)),
      );
      // Seitenweise wie der Server; der Cursor ist hier die Zahl der schon gelieferten Kommentare.
      const start = Number(query.get("cursor") ?? 0);
      const limit = Number(query.get("limit") ?? 100);
      return Response.json({
        items: all.slice(start, start + limit),
        nextCursor: start + limit < all.length ? String(start + limit) : undefined,
      });
    }
    if (method === "POST") {
      const text = String(body?.body ?? "");
      if (text.trim() === "") return error(422, "invalid", "Kommentar ist leer");
      const parent = data.comments.find((c) => c.id === body?.parentId);
      if (body?.parentId && (!parent || parent.parentId !== null || parent.assetId !== asset.id)) {
        return error(422, "invalid", "Antwort auf einen Kommentar, den es nicht gibt");
      }
      const number = parent?.version ?? Number(body?.version ?? asset.currentVersion);
      const target = data.versions[asset.id]?.find((v) => v.number === number);
      if (!target) return error(422, "invalid", `Version ${number} gehört nicht zu diesem Asset`);
      // Nur Wurzelkommentare tragen einen Anker; `anchorPx` rechnet der Server aus der Bildgröße der Version.
      const anchor = parent ? null : ((body?.anchor ?? null) as Anchor | null);
      const created = comment(asset.id, `c${data.comments.length + 1}`, {
        versionId: target.id,
        version: number,
        parentId: parent?.id ?? null,
        author: actor,
        body: text,
        anchor,
        anchorPx: anchor && anchorPixels(anchor, imageSizeOf(target)),
        mentions: mentionsIn(text, data.users),
        createdAt: new Date(NOW + (data.comments.length + 1) * 60_000).toISOString(),
      });
      data.comments.push(created);
      touch(data, asset.id);
      return Response.json(created, { status: 201 });
    }
    return undefined;
  }

  const onComment = path.match(/^\/comments\/([^/]+)(?:\/(resolve|reopen))?$/);
  if (!onComment) return undefined;
  const found = data.comments.find((c) => c.id === onComment[1]);
  if (!found) return error(404, "not_found");
  const action = onComment[2];
  const mayChange = me.isAdmin || found.author?.id === me.id;

  if (!action && method === "GET") return Response.json(found);
  if (!action && method === "PATCH") {
    if (!mayChange) return error(403, "forbidden");
    const text = String(body?.body ?? "");
    if (text.trim() === "") return error(422, "invalid", "Kommentar ist leer");
    if (text !== found.body) {
      Object.assign(found, {
        body: text,
        mentions: mentionsIn(text, data.users),
        editedAt: new Date(NOW + (data.comments.length + 1) * 60_000).toISOString(),
        editedBy: { id: me.id, handle: me.handle, name: me.name, kind: "human" },
      });
      touch(data, found.assetId);
    }
    return Response.json(found);
  }
  if (!action && method === "DELETE") {
    if (!mayChange) return error(403, "forbidden");
    const replies = data.comments.filter((c) => c.parentId === found.id);
    if (!me.isAdmin && replies.some((r) => r.author?.id !== me.id)) {
      return error(409, "conflict", CONFLICT_MESSAGE);
    }
    const gone = new Set([found.id, ...replies.map((r) => r.id)]);
    data.comments.splice(0, data.comments.length, ...data.comments.filter((c) => !gone.has(c.id)));
    touch(data, found.assetId);
    return new Response(null, { status: 204 });
  }
  if (action && method === "POST") {
    if (found.parentId !== null) {
      return error(422, "invalid", "Nur Wurzelkommentare sind offen oder erledigt");
    }
    if (action === "resolve") {
      const number = body?.version === undefined ? null : Number(body.version);
      if (number !== null && !data.versions[found.assetId]?.some((v) => v.number === number)) {
        return error(422, "invalid", `Version ${number} gehört nicht zu diesem Asset`);
      }
      Object.assign(found, {
        state: "resolved",
        resolvedBy: actor,
        resolvedAt: new Date(NOW + (data.comments.length + 2) * 60_000).toISOString(),
        resolvedInVersion: number,
      });
    } else {
      Object.assign(found, {
        state: "open",
        resolvedBy: null,
        resolvedAt: null,
        resolvedInVersion: null,
      });
    }
    touch(data, found.assetId);
    return Response.json(found);
  }
  return undefined;
}

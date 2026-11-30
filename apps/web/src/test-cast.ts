// Besetzung des Fake-Servers (siehe `test-utils.tsx`): `GET /projects/{project}/cast` aus den Einträgen des Tests, seitenweise
// wie der Server (der Cursor ist hier die Zahl der gelieferten Einträge). Die Einträge sind in der Reihenfolge des Servers
// anzugeben (Rang des Zustands, darin jüngste Änderung zuerst); `counts` zählt der Fake selbst, nach `type`, nicht nach `state`.
// Ohne eigene Besetzung eines Projekts leitet der Fake sie aus den Assets des Tests ab (`derivedCast`), ohne Abgleich: So
// erscheinen auch hochgeladene Assets auf der Projektseite.
import type { SearchHit } from "@kiste/api";
import { CAST_STATES } from "@kiste/core";
import type { CastEntry } from "@/lib/cast";

/** Die Besetzung eines Projekts im Fake: Einträge und der letzte Abgleich (`null`: nie). */
export type FakeCast = { items: CastEntry[]; syncedAt?: string | null; seenAt?: string | null };

const NOW = "2026-01-01T00:00:00.000Z";

/** Eintrag mit Standardwerten: ein Bild in Version 1, nie im Spiel, Zustand `never`; `assetId` und `ref` folgen aus Projekt und Name. */
export function castEntry(
  projectSlug: string,
  name: string,
  fields: Partial<CastEntry> = {},
): CastEntry {
  const slug = name.toLowerCase().replace(/\W+/g, "-");
  return {
    kind: "asset",
    assetId: `a-${projectSlug}-${slug}`,
    ref: `${projectSlug}/${slug}`,
    slug,
    name,
    type: "image",
    currentVersion: 1,
    status: "draft",
    thumbnailSha256: null,
    creator: null,
    state: "never",
    reasons: [],
    waitingRef: null,
    changedAt: NOW,
    usage: {
      state: "never",
      version: null,
      path: null,
      morePaths: 0,
      until: null,
      consumer: null,
      consumers: 0,
    },
    compareVersion: null,
    runs: 0,
    currentRun: null,
    note: "",
    deletionSuggested: false,
    url: `http://localhost:3000/p/${projectSlug}/a/${slug}`,
    neededFor: null,
    ...fields,
  };
}

/**
 * Die Besetzung aus den Assets eines Projekts, wie der Server sie ohne Abgleich und ohne Durchgang sähe: nicht archivierte
 * Assets, die nicht beurteilten „Neu“, die übrigen „Nie im Spiel“; jüngste zuerst wie die Liste der Assets.
 */
function derivedCast(assets: SearchHit[], projectSlug: string): FakeCast {
  const own = assets.filter(
    (a) => a.projectSlug === projectSlug && a.kind === "asset" && !a.archivedAt && !a.deletedAt,
  );
  const judged = (a: SearchHit) => a.status === "approved" || a.status === "rejected";
  const entry = (a: SearchHit) =>
    castEntry(projectSlug, a.name, {
      assetId: a.id,
      ref: a.ref,
      slug: a.slug,
      type: a.type,
      currentVersion: a.currentVersion,
      status: a.status,
      thumbnailSha256: a.thumbnailSha256,
      state: judged(a) ? "never" : "new",
      changedAt: a.updatedAt,
    });
  return {
    items: [...own.filter((a) => !judged(a)), ...own.filter(judged)].map(entry),
    syncedAt: null,
  };
}

/**
 * Die Besetzung nach „Alles gesehen“ (`PUT /projects/{project}/seen`): Was neu war und sich nicht nach der Marke änderte,
 * ist nicht mehr neu (hier „Nie im Spiel“; der Fake kennt das Spiel nicht).
 */
const afterSeen = (cast: FakeCast): CastEntry[] =>
  cast.seenAt
    ? cast.items.map((entry) =>
        entry.state === "new" && entry.changedAt <= (cast.seenAt ?? "")
          ? { ...entry, state: "never" as const }
          : entry,
      )
    : cast.items;

/** Die Einträge je Zustand, alle sechs wie `counts` des Servers. */
const countStates = (items: CastEntry[]) =>
  Object.fromEntries(
    CAST_STATES.map((state) => [state, items.filter((entry) => entry.state === state).length]),
  );

/**
 * `GET /projects/{project}/cast?state=&type=&cursor=&limit=`, `PUT /projects/{project}/seen` und `GET /cast/counts` (je
 * Projekt `counts` aller Zustände ohne `type` und `syncedAt`); ohne eigene Besetzung eines Projekts die aus den Assets
 * (`derivedCast`). Das Setzen der Marke ändert die Besetzung des Fakes.
 */
export function castApi(
  casts: Record<string, FakeCast>,
  assets: SearchHit[],
  projects: { id: string; slug: string; archivedAt?: string | null }[],
  route: string,
  query: URLSearchParams,
  body?: Record<string, unknown>,
) {
  if (route === "GET /cast/counts") {
    return Response.json({
      items: projects
        .filter((p) => !p.archivedAt)
        .map((p) => {
          const cast = casts[p.slug] ?? derivedCast(assets, p.slug);
          return {
            projectId: p.id,
            projectSlug: p.slug,
            counts: countStates(afterSeen(cast)),
            syncedAt: cast.syncedAt ?? null,
          };
        }),
    });
  }
  const match = route.match(/^(GET|PUT) \/projects\/([^/]+)\/(cast|seen)$/);
  if (!match) return undefined;
  const project = projects.find((p) => p.slug === match[2] || p.id === match[2]);
  if (!project) return undefined;
  if (match[1] === "PUT") {
    const cast = casts[project.slug] ?? derivedCast(assets, project.slug);
    casts[project.slug] = cast;
    const until = String(body?.until ?? "");
    if (!cast.seenAt || until > cast.seenAt) cast.seenAt = until;
    return Response.json({ seenAt: cast.seenAt });
  }
  const cast = casts[project.slug] ?? derivedCast(assets, project.slug);
  const items = afterSeen(cast);
  const type = query.get("type");
  const typed = items.filter((entry) => !type || entry.type === type);
  const counts = countStates(typed);
  const state = query.get("state");
  const entries = typed.filter((entry) => !state || entry.state === state);
  const start = Number(query.get("cursor") ?? 0);
  const limit = Number(query.get("limit") ?? 50);
  return Response.json({
    items: entries.slice(start, start + limit),
    nextCursor: start + limit < entries.length ? String(start + limit) : null,
    counts,
    asOf: NOW,
    seenAt: cast.seenAt ?? null,
    syncedAt: cast.syncedAt ?? null,
  });
}

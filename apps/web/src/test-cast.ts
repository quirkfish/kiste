// The fake server's cast (see `test-utils.tsx`): `GET /projects/{project}/cast` from the test's entries, paged like the
// server (the cursor here is the number of entries already delivered). Entries must be given in the server's order (rank
// of the state, then most recent change first); the fake counts `counts` itself, by `type`, not by `state`.
// Without a cast of its own for a project, the fake derives it from the test's assets (`derivedCast`), without a sync, so
// uploaded assets also appear on the project page.

import { CAST_STATES } from "@kiste/core";
import type { SearchHit } from "@quirkfish/kiste-api";
import type { CastEntry } from "@/lib/cast";

/** A project's cast in the fake: entries and the last sync (`null`: never). */
export type FakeCast = { items: CastEntry[]; syncedAt?: string | null; seenAt?: string | null };

const NOW = "2026-01-01T00:00:00.000Z";

/** Entry with defaults: an image at version 1, never in game, state `never`; `assetId` and `ref` follow from project and name. */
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
 * The cast from a project's assets as the server would see it without a sync and without a pass: non-archived assets,
 * the unjudged ones “New”, the rest “Never in game”; most recent first like the asset list.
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
 * The cast after “Mark all seen” (`PUT /projects/{project}/seen`): what was new and did not change after the mark is no
 * longer new (here “Never in game”; the fake does not know the game).
 */
const afterSeen = (cast: FakeCast): CastEntry[] =>
  cast.seenAt
    ? cast.items.map((entry) =>
        entry.state === "new" && entry.changedAt <= (cast.seenAt ?? "")
          ? { ...entry, state: "never" as const }
          : entry,
      )
    : cast.items;

/** Entries per state, all six like the server's `counts`. */
const countStates = (items: CastEntry[]) =>
  Object.fromEntries(
    CAST_STATES.map((state) => [state, items.filter((entry) => entry.state === state).length]),
  );

/**
 * `GET /projects/{project}/cast?state=&type=&cursor=&limit=`, `PUT /projects/{project}/seen` and `GET /cast/counts` (per
 * project, `counts` of all states without `type`, and `syncedAt`); without a cast of its own for a project, the one
 * derived from the assets (`derivedCast`). Setting the mark changes the fake's cast.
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

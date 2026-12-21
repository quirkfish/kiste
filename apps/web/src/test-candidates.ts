// Candidate set endpoints for the fake server (see `test-utils.tsx`), modelled on the real server: a project's sets
// with counts, a set with candidates (cursor), favorite, pick, target and decision (ADR 0020), "keep" (`POST …/promote`
// as a new asset, 409 for an already kept candidate or an archived set) and the decision (`PUT …/decision`: take,
// `makeCurrent: true`, makes the version in the target current or creates it, without a target a new asset; "looks
// good" only confirms a pick that is already in the target, otherwise 409 `not_in_target` (ADR 0021); "none fits"
// keeps the pick), plus the provenance chain. In a raw set (`raw`, ADR 0021), take and "looks good" only make an
// unbuilt candidate (without `targetVersion`) the pick: no target, no copy, no `not_in_target`.
// Keep and decision honour the `Idempotency-Key` (ADR 0011). A set is an asset of kind `candidate_set` in `assets`;
// its candidates are the versions in `versions` (`candidate()`), as on the server.

import { OUTCOME_NOTE_MAX_LENGTH, OUTCOME_REASONS, suggestName } from "@kiste/core";
import type {
  Candidate,
  CandidateSet,
  Project,
  SearchHit,
  UserRef,
  Version,
} from "@quirkfish/kiste-api";
import type { Origin } from "@/lib/origin";

const NOW = "2026-01-01T00:00:00.000Z";

const error = (status: number, code: string, message = code) =>
  Response.json({ error: { code, message } }, { status });

/** Candidate thumbnail, unless a test sets one. */
export const THUMB = "e".repeat(64);

/** Candidate with defaults: unreviewed, with a thumbnail and one main file `<number>.png`; `id` follows from set and number. */
export function candidate(
  setId: string,
  number: number,
  fields: Partial<Candidate> = {},
): Candidate {
  return {
    id: `${setId}-v${number}`,
    assetId: setId,
    number,
    note: "",
    status: "draft",
    metadata: {},
    provenance: {},
    createdBy: null,
    creator: null,
    createdAt: NOW,
    files: [
      {
        path: `${number}.png`,
        sha256: String(number).padStart(64, "0"),
        role: "main",
        size: 2048,
        mime: "image/png",
      },
    ],
    promoted: null,
    targetVersion: null,
    thumbnailSha256: THUMB,
    ...fields,
  };
}

/** Favorite, pick, target (the ID of an asset in `assets`), decision and raw flag (`raw`) of a set. */
export type FakeChoices = {
  favorite: number | null;
  pick: number | null;
  targetId: string | null;
  decision: CandidateSet["decision"];
  raw: boolean;
};

type Data = {
  assets: SearchHit[];
  projects: Project[];
  versions: Record<string, Version[]>;
  me: { id: string; handle: string; name: string };
  /** Favorite, pick, target, decision and raw flag per set (ID); without an entry the set has none of these. */
  choices: Map<string, Partial<FakeChoices>>;
  /** The direct predecessors per set (ID). */
  derived: Map<string, Origin[]>;
  /** Stored responses per route and `Idempotency-Key`. */
  keys: Map<string, { fingerprint: string; status: number; body: unknown }>;
};

const slugOf = (name: string) => name.toLowerCase().replace(/\W+/g, "-");
const webUrl = (ref: string, version?: number) =>
  `https://kiste.example/p/${ref.replace("/", "/a/")}${version === undefined ? "" : `?v=${version}`}`;

/** Counts like the server (`CandidateCounts`) from the candidates. */
const countsOf = (candidates: readonly Candidate[]): CandidateSet["counts"] => ({
  total: candidates.length,
  kept: candidates.filter((c) => c.promoted).length,
});

/**
 * The set as the API's `CandidateSet`: the asset without search fields, with shared provenance, counts, the creator of
 * the first candidate, the thumbnails of the first four candidates that have one, and favorite, pick, target and
 * decision (like the server).
 */
function setDto(data: Data, set: SearchHit, candidates: Candidate[]): CandidateSet {
  const { highlights: _, thumbnailSha256: __, counts: ___, pick: ____, ...asset } = set;
  const choices = data.choices.get(set.id) ?? {};
  const pick = choices.pick ?? null;
  const target = data.assets.find((a) => a.id === choices.targetId);
  const version = candidates.find((c) => c.number === pick)?.targetVersion?.version ?? null;
  return {
    ...asset,
    provenance: {},
    counts: countsOf(candidates),
    creator: candidates[0]?.creator ?? null,
    previewSha256s: candidates
      .flatMap((c) => (c.thumbnailSha256 ? [c.thumbnailSha256] : []))
      .slice(0, 4),
    // The fake knows no jobs: the preview is always ready.
    previewPending: false,
    derivedFrom: data.derived.get(set.id) ?? [],
    favorite: choices.favorite ?? null,
    pick,
    target: target
      ? {
          id: target.id,
          ref: target.ref,
          name: target.name,
          version,
          currentVersion: target.currentVersion,
          url: webUrl(target.ref, version ?? undefined),
        }
      : null,
    decision: choices.decision ?? null,
    raw: choices.raw ?? false,
  };
}

/**
 * Like the server's middleware (ADR 0011): the same key and the same request replay the stored response (with
 * `Idempotent-Replayed`), the same key with a different body is 422; only successes are stored.
 */
async function idempotent(
  data: Data,
  route: string,
  headers: Headers,
  body: unknown,
  run: () => Response,
): Promise<Response> {
  const key = headers.get("idempotency-key");
  if (!key) return run();
  const id = `${route}|${key}`;
  const fingerprint = JSON.stringify(body ?? null);
  const stored = data.keys.get(id);
  if (stored) {
    if (stored.fingerprint !== fingerprint) return error(422, "idempotency_key_reused");
    return Response.json(stored.body, {
      status: stored.status,
      headers: { "Idempotent-Replayed": "true" },
    });
  }
  const response = run();
  if (response.ok) {
    data.keys.set(id, {
      fingerprint,
      status: response.status,
      body: await response.clone().json(),
    });
  }
  return response;
}

/**
 * `GET /projects/{project}/candidate-sets`, `GET /candidate-sets/{id}`, `POST …/promote` and `PUT …/decision`. Keep and
 * decision create assets and versions in `assets` and `versions`.
 */
export async function candidatesApi(
  data: Data,
  route: string,
  body: Record<string, unknown> | undefined,
  query: URLSearchParams,
  headers: Headers,
) {
  const [method, path = ""] = route.split(" ");
  // Like the server, a project's list only shows active sets; an archived one stays readable.
  const sets = (projectId?: string) =>
    data.assets.filter(
      (a) =>
        a.kind === "candidate_set" && (!projectId || (a.projectId === projectId && !a.archivedAt)),
    );
  const candidatesOf = (set: SearchHit) => (data.versions[set.id] ?? []) as Candidate[];

  const inProject = path.match(/^\/projects\/([^/]+)\/candidate-sets$/);
  if (inProject && method === "GET") {
    const target = data.projects.find((p) => p.slug === inProject[1] || p.id === inProject[1]);
    if (!target) return error(404, "not_found");
    // Newest first; the cursor here is the number of sets already delivered.
    const all = sets(target.id).reverse();
    const start = Number(query.get("cursor") ?? 0);
    const limit = Number(query.get("limit") ?? 50);
    return Response.json({
      items: all.slice(start, start + limit).map((set) => setDto(data, set, candidatesOf(set))),
      nextCursor: start + limit < all.length ? String(start + limit) : undefined,
    });
  }

  const onSet = path.match(/^\/candidate-sets\/([^/]+)(?:\/(promote|decision))?$/);
  if (!onSet) return undefined;
  const set = sets().find((a) => a.id === onSet[1]);
  if (!set) return error(404, "not_found");
  const candidates = candidatesOf(set);
  const action = onSet[2];
  const me: UserRef = { id: data.me.id, handle: data.me.handle, name: data.me.name, kind: "human" };

  if (!action && method === "GET") {
    const after = Number(query.get("cursor") ?? 0);
    const limit = Number(query.get("limit") ?? 100);
    const matching = candidates.filter((c) => c.number > after);
    const page = matching.slice(0, limit);
    return Response.json({
      ...setDto(data, set, candidates),
      candidates: page,
      nextCursor: matching.length > limit ? String(page.at(-1)?.number) : undefined,
    });
  }
  if (action === "promote" && method === "POST") {
    return idempotent(data, route, headers, body, () => keep());
  }
  if (action === "decision" && method === "PUT") {
    return idempotent(data, route, headers, body, () => decide());
  }
  return undefined;

  /** A new asset in the set's project; the slug gets a number suffix if needed, like on the server (`freeSlug`). */
  function newAsset(name: string): SearchHit {
    const projectOf = set as SearchHit;
    const base = slugOf(name);
    let slug = base;
    for (
      let i = 2;
      data.assets.some((a) => a.projectId === projectOf.projectId && a.slug === slug);
      i++
    ) {
      slug = `${base}-${i}`;
    }
    const asset: SearchHit = {
      ...projectOf,
      id: `a-${projectOf.projectSlug}-${slug}`,
      ref: `${projectOf.projectSlug}/${slug}`,
      slug,
      name,
      kind: "asset",
      currentVersion: null,
      thumbnailSha256: null,
      counts: null,
      pick: null,
    };
    data.assets.unshift(asset);
    return asset;
  }

  /** The candidate as a new version of `asset`, like the server (same files, provenance with `candidate`). */
  function copyInto(asset: SearchHit, c: Candidate): Version {
    const versions = data.versions[asset.id] ?? [];
    data.versions[asset.id] = versions;
    const version: Version = {
      id: `${asset.id}-v${versions.length + 1}`,
      assetId: asset.id,
      number: versions.length + 1,
      note: c.note,
      status: "draft",
      metadata: c.metadata,
      provenance: { ...c.provenance, candidate: { set: set?.id, number: c.number } },
      createdBy: c.createdBy,
      creator: c.creator,
      createdAt: NOW,
      files: c.files,
    };
    versions.push(version);
    asset.currentVersion = version.number;
    return version;
  }

  /** "+ Keep" (`POST …/promote` with `new-asset`): a candidate becomes an asset of its own. */
  function keep() {
    if (!set) return error(404, "not_found");
    if (set.archivedAt) return error(409, "set_archived", "The set is archived");
    const ids = (body?.ids ?? []) as string[];
    const target = body?.target as { kind: string; name: string } | undefined;
    const chosen = ids.map((id) => candidates.find((c) => c.id === id));
    if (chosen.some((c) => !c) || target?.kind !== "new-asset") {
      return error(422, "invalid", "Not candidates of this set");
    }
    const picked = chosen as Candidate[];
    if (picked.some((c) => c.promoted)) return error(409, "conflict", "Already kept");
    const asset = newAsset(target.name);
    const versions = picked.map((c) => {
      const version = copyInto(asset, c);
      c.promoted = {
        versionId: version.id,
        assetId: asset.id,
        ref: asset.ref,
        version: version.number,
        by: me,
        at: NOW,
      };
      return version;
    });
    return Response.json({ asset, versions }, { status: 201 });
  }

  /**
   * The decision (`PUT …/decision`): `picked` with `makeCurrent` takes a candidate (take); without it, it only confirms
   * it ("looks good", the target's current version stays); `none` means "none fits".
   */
  function decide() {
    if (!set) return error(404, "not_found");
    if (set.archivedAt) return error(409, "set_archived", "The set is archived");
    const choices = data.choices.get(set.id) ?? {};
    data.choices.set(set.id, choices);
    const asked = (body?.reasons ?? []) as string[];
    const note = String(body?.note ?? "");
    if (
      asked.some((reason) => !(OUTCOME_REASONS as readonly string[]).includes(reason)) ||
      note.length > OUTCOME_NOTE_MAX_LENGTH
    ) {
      return error(422, "invalid", "Invalid decision");
    }
    if (body?.kind === "picked") {
      const chosen = candidates.find((c) => c.number === body.number);
      if (!chosen) return error(422, "invalid", `The set has no candidate ${body.number}`);
      if (body.makeCurrent !== undefined && typeof body.makeCurrent !== "boolean") {
        return error(422, "invalid", "makeCurrent is not a boolean");
      }
      let target = data.assets.find((a) => a.id === choices.targetId);
      // Raw set, not built: take and "looks good" only make it the pick; the target stays as it is.
      const onlyPick = choices.raw === true && !chosen.targetVersion;
      if (!onlyPick && body.makeCurrent !== true) {
        // Looks good: only a candidate that is already a version in the target; nothing changes in the target.
        if (!target || !chosen.targetVersion) {
          return error(409, "not_in_target", `Candidate ${chosen.number} is not in the target`);
        }
      } else if (!onlyPick) {
        if (!target) {
          target = newAsset(suggestName(set.name));
          choices.targetId = target.id;
        }
        if (chosen.targetVersion) {
          target.currentVersion = chosen.targetVersion.version;
        } else {
          const version = copyInto(target, chosen);
          chosen.targetVersion = {
            version: version.number,
            url: webUrl(target.ref, version.number),
          };
        }
      }
      choices.pick = chosen.number;
    } else if (body?.kind !== "none") {
      return error(422, "invalid", "Invalid decision");
    }
    const target = data.assets.find((a) => a.id === choices.targetId);
    const version = candidates.find((c) => c.number === choices.pick)?.targetVersion?.version;
    choices.decision = {
      kind: body.kind,
      // Like the server: the pick is there as soon as there is one; without a version in the target (not built) with
      // `version` and `url` `null`, without a target also `ref`.
      pick:
        choices.pick != null
          ? {
              number: choices.pick,
              ref: target?.ref ?? null,
              version: target && version !== undefined ? version : null,
              url: target && version !== undefined ? webUrl(target.ref, version) : null,
            }
          : null,
      favorite: choices.favorite ?? null,
      reasons: body.kind === "none" ? OUTCOME_REASONS.filter((r) => asked.includes(r)) : [],
      note: body.kind === "none" ? note : "",
      by: me,
      at: NOW,
    };
    return Response.json(setDto(data, set, candidates));
  }
}

// Endpunkte der Kandidaten-Sets für den Fake-Server (siehe `test-utils.tsx`), nach dem Vorbild des echten Servers: Sets
// eines Projekts mit Zählern, ein Set mit Kandidaten (Filter, Cursor), Markieren und Übernehmen (neues Asset oder neue
// Versionen, 409 bei schon Übernommenem, vergebenem Namen, archiviertem Set oder Ziel). Ein Set ist ein Asset der Art
// `candidate_set` in `assets`; seine Kandidaten sind die Versionen in `versions` (`candidate()`), wie auf dem Server.
import type { Candidate, CandidateMark, Project, SearchHit, UserRef, Version } from "@kiste/api";
import { countMarks } from "@/lib/candidates";

const NOW = "2026-01-01T00:00:00.000Z";

const error = (status: number, code: string, message = code) =>
  Response.json({ error: { code, message } }, { status });

/** Thumbnail der Kandidaten, solange ein Test keins vorgibt. */
export const THUMB = "e".repeat(64);

/** Kandidat mit Standardwerten: ungeprüft, mit Thumbnail und einer Hauptdatei `<Nummer>.png`; `id` folgt aus Set und Nummer. */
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
    mark: "none",
    markedBy: null,
    markedAt: null,
    promoted: null,
    thumbnailSha256: THUMB,
    ...fields,
  };
}

type Data = {
  assets: SearchHit[];
  projects: Project[];
  versions: Record<string, Version[]>;
  me: { id: string; handle: string; name: string };
};

const slugOf = (name: string) => name.toLowerCase().replace(/\W+/g, "-");

/**
 * Das Set als `CandidateSet` der API: das Asset ohne Suchfelder, mit gemeinsamer Herkunft, Zählern, dem Ersteller des
 * ersten Kandidaten und den Thumbnails der ersten vier Kandidaten, die eins haben (wie der Server).
 */
function setDto(set: SearchHit, candidates: Candidate[]) {
  const { highlights: _, thumbnailSha256: __, ...asset } = set;
  return {
    ...asset,
    provenance: {},
    counts: countMarks(candidates),
    creator: candidates[0]?.creator ?? null,
    previewSha256s: candidates
      .flatMap((c) => (c.thumbnailSha256 ? [c.thumbnailSha256] : []))
      .slice(0, 4),
    // Der Fake kennt keine Jobs: Die Vorschau ist immer fertig.
    previewPending: false,
    // Und keinen Ausgang eines Laufs (ADR 0014) und keine Herkunftskette.
    outcome: null,
    derivedFrom: [],
  };
}

/**
 * `GET /projects/{project}/candidate-sets`, `GET /candidate-sets/{id}`, `PATCH …/candidates` und `POST …/promote`.
 * Die Markierung wirkt auf die Kandidaten in `versions`; das Übernehmen legt Asset und Versionen dort an.
 */
export function candidatesApi(
  data: Data,
  route: string,
  body: Record<string, unknown> | undefined,
  query: URLSearchParams,
) {
  const [method, path = ""] = route.split(" ");
  // Die Liste eines Projekts zeigt wie der Server nur aktive Sets; ein archiviertes bleibt lesbar.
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
    // Neueste zuerst; der Cursor ist hier die Zahl der schon gelieferten Sets.
    const all = sets(target.id).reverse();
    const start = Number(query.get("cursor") ?? 0);
    const limit = Number(query.get("limit") ?? 50);
    return Response.json({
      items: all.slice(start, start + limit).map((set) => setDto(set, candidatesOf(set))),
      nextCursor: start + limit < all.length ? String(start + limit) : undefined,
    });
  }

  const onSet = path.match(/^\/candidate-sets\/([^/]+)(?:\/(candidates|promote))?$/);
  if (!onSet) return undefined;
  const set = sets().find((a) => a.id === onSet[1]);
  if (!set) return error(404, "not_found");
  const candidates = candidatesOf(set);
  const action = onSet[2];

  if (!action && method === "GET") {
    const mark = query.get("mark");
    const after = Number(query.get("cursor") ?? 0);
    const limit = Number(query.get("limit") ?? 100);
    const matching = candidates.filter((c) => c.number > after && (!mark || c.mark === mark));
    const page = matching.slice(0, limit);
    return Response.json({
      ...setDto(set, candidates),
      candidates: page,
      nextCursor: matching.length > limit ? String(page.at(-1)?.number) : undefined,
    });
  }

  if (action === "candidates" && method === "PATCH") {
    const ids = (body?.ids ?? []) as string[];
    const chosen = candidates.filter((c) => ids.includes(c.id));
    if (chosen.length !== ids.length) return error(422, "invalid", "Keine Kandidaten dieses Sets");
    const mark = body?.mark as CandidateMark;
    const by: UserRef = {
      id: data.me.id,
      handle: data.me.handle,
      name: data.me.name,
      kind: "human",
    };
    for (const c of chosen) {
      Object.assign(c, {
        mark,
        markedBy: mark === "none" ? null : by,
        markedAt: mark === "none" ? null : NOW,
      });
    }
    return Response.json({ items: chosen });
  }

  if (action === "promote" && method === "POST") {
    if (set.archivedAt) return error(409, "set_archived", "Das Set ist archiviert");
    const ids = (body?.ids ?? []) as string[];
    const chosen = ids.map((id) => candidates.find((c) => c.id === id));
    if (chosen.some((c) => !c)) return error(422, "invalid", "Keine Kandidaten dieses Sets");
    const picked = chosen as Candidate[];
    const done = picked.filter((c) => c.promoted);
    if (done.length > 0) {
      return error(
        409,
        "conflict",
        `Bereits übernommen: Kandidat ${done.map((c) => c.number).join(", ")}`,
      );
    }

    const target = body?.target as
      | { kind: "new-asset"; name: string }
      | { kind: "new-version"; assetId: string };
    let asset: SearchHit | undefined;
    if (target.kind === "new-asset") {
      const slug = slugOf(target.name);
      if (data.assets.some((a) => a.projectId === set.projectId && a.slug === slug)) {
        return error(409, "conflict", `Slug „${slug}“ ist bereits vergeben`);
      }
      asset = {
        ...set,
        id: `a-${set.projectSlug}-${slug}`,
        ref: `${set.projectSlug}/${slug}`,
        slug,
        name: target.name,
        kind: "asset",
        currentVersion: null,
        thumbnailSha256: null,
      };
      data.assets.unshift(asset);
    } else {
      asset = data.assets.find((a) => a.id === target.assetId);
      if (asset?.kind !== "asset" || asset.projectId !== set.projectId) {
        return error(422, "invalid", "Ziel-Asset muss im Projekt des Sets liegen");
      }
      if (asset.archivedAt) return error(409, "target_archived", "Das Ziel-Asset ist archiviert");
    }

    const versions = data.versions[asset.id] ?? [];
    data.versions[asset.id] = versions;
    const created = picked.map((c) => {
      const number = versions.length + 1;
      const version: Version = {
        id: `${asset.id}-v${number}`,
        assetId: asset.id,
        number,
        note: c.note,
        status: "draft",
        metadata: c.metadata,
        provenance: { ...c.provenance, candidate: { set: set.id, number: c.number } },
        createdBy: c.createdBy,
        creator: c.creator,
        createdAt: NOW,
        files: c.files,
      };
      versions.push(version);
      c.promoted = { versionId: version.id, assetId: asset.id, ref: asset.ref, version: number };
      return version;
    });
    asset.currentVersion = versions.length;
    return Response.json({ asset, versions: created }, { status: 201 });
  }
  return undefined;
}

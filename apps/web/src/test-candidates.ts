// Endpunkte der Kandidaten-Sets für den Fake-Server (siehe `test-utils.tsx`), nach dem Vorbild des echten Servers: Sets
// eines Projekts mit Zählern, ein Set mit Kandidaten (Filter, Cursor), Markieren und Übernehmen (neues Asset oder neue
// Versionen, 409 bei schon Übernommenem, vergebenem Namen, archiviertem Set oder Ziel), der Ausgang eines Laufs (setzen,
// ersetzen, zurücknehmen, mit `rejectAll`) und die Herkunftskette. Übernehmen und Ausgang kennen den `Idempotency-Key`
// (ADR 0011). Ein Set ist ein Asset der Art `candidate_set` in `assets`; seine Kandidaten sind die Versionen in `versions`
// (`candidate()`), wie auf dem Server.
import type {
  Candidate,
  CandidateMark,
  CandidateSet,
  Project,
  SearchHit,
  UserRef,
  Version,
} from "@kiste/api";
import { OUTCOME_NOTE_MAX_LENGTH, OUTCOME_REASONS, SET_OUTCOMES } from "@kiste/core";
import { countMarks } from "@/lib/candidates";
import type { Origin } from "@/lib/origin";

type SetOutcome = NonNullable<CandidateSet["outcome"]>;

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
    targetVersion: null,
    thumbnailSha256: THUMB,
    ...fields,
  };
}

type Data = {
  assets: SearchHit[];
  projects: Project[];
  versions: Record<string, Version[]>;
  me: { id: string; handle: string; name: string };
  /** Der Ausgang je Set (ID); ohne Eintrag hat das Set keinen. */
  outcomes: Map<string, SetOutcome>;
  /** Die direkten Vorgänger je Set (ID). */
  derived: Map<string, Origin[]>;
  /** Gespeicherte Antworten je Route und `Idempotency-Key`. */
  keys: Map<string, { fingerprint: string; status: number; body: unknown }>;
};

const slugOf = (name: string) => name.toLowerCase().replace(/\W+/g, "-");

/**
 * Das Set als `CandidateSet` der API: das Asset ohne Suchfelder, mit gemeinsamer Herkunft, Zählern, dem Ersteller des
 * ersten Kandidaten und den Thumbnails der ersten vier Kandidaten, die eins haben (wie der Server).
 */
function setDto(data: Data, set: SearchHit, candidates: Candidate[]) {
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
    outcome: data.outcomes.get(set.id) ?? null,
    derivedFrom: data.derived.get(set.id) ?? [],
    // Favorit, Wahl und Entscheidung (ADR 0020) kennt der Fake noch nicht (#294).
    favorite: null,
    pick: null,
    target: null,
    decision: null,
  };
}

/**
 * Wie die Middleware des Servers (ADR 0011): Gleicher Schlüssel und gleiche Anfrage geben die gespeicherte Antwort wieder
 * (mit `Idempotent-Replayed`), derselbe Schlüssel mit anderem Inhalt ist 422; gespeichert werden nur Erfolge.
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
 * `GET /projects/{project}/candidate-sets`, `GET /candidate-sets/{id}`, `PATCH …/candidates`, `POST …/promote` und
 * `PUT`/`DELETE …/outcome`. Die Markierung wirkt auf die Kandidaten in `versions`; das Übernehmen legt Asset und Versionen
 * dort an.
 */
export async function candidatesApi(
  data: Data,
  route: string,
  body: Record<string, unknown> | undefined,
  query: URLSearchParams,
  headers: Headers,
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
      items: all.slice(start, start + limit).map((set) => setDto(data, set, candidatesOf(set))),
      nextCursor: start + limit < all.length ? String(start + limit) : undefined,
    });
  }

  const onSet = path.match(/^\/candidate-sets\/([^/]+)(?:\/(candidates|promote|outcome))?$/);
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
      ...setDto(data, set, candidates),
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
    return idempotent(data, route, headers, body, () => promote());
  }

  if (action === "outcome" && method === "PUT") {
    return idempotent(data, route, headers, body, () => putOutcome());
  }
  if (action === "outcome" && method === "DELETE") {
    return idempotent(data, route, headers, body, () => {
      if (set.archivedAt) return error(409, "set_archived", "Das Set ist archiviert");
      data.outcomes.delete(set.id);
      return Response.json(setDto(data, set, candidates));
    });
  }
  return undefined;

  /** Übernehmen (`POST …/promote`). */
  function promote() {
    if (!set) return error(404, "not_found");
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
      // Wie der Server: Der Slug folgt dem Namen und bekommt bei Bedarf ein Zahlenende (`freeSlug`), das ist kein Fehler.
      const base = slugOf(target.name);
      let slug = base;
      for (
        let i = 2;
        data.assets.some((a) => a.projectId === set.projectId && a.slug === slug);
        i++
      ) {
        slug = `${base}-${i}`;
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
      c.promoted = {
        versionId: version.id,
        assetId: asset.id,
        ref: asset.ref,
        version: number,
        by: null,
        at: version.createdAt,
      };
      return version;
    });
    asset.currentVersion = versions.length;
    return Response.json({ asset, versions: created }, { status: 201 });
  }

  /**
   * Der Ausgang eines Laufs setzen (`PUT …/outcome`): Gründe in der Reihenfolge der Liste, jeder einmal; bei „Neuer Lauf“
   * sind die Favoriten dieses Moments die Basis; `rejectAll` verwirft die offenen Kandidaten (ohne Markierung, nicht
   * übernommen). Ein vorhandener Ausgang wird ersetzt.
   */
  function putOutcome() {
    if (!set) return error(404, "not_found");
    if (set.archivedAt) return error(409, "set_archived", "Das Set ist archiviert");
    const kind = body?.outcome as SetOutcome["kind"];
    const asked = (body?.reasons ?? []) as string[];
    const note = String(body?.note ?? "");
    if (
      !SET_OUTCOMES.includes(kind) ||
      asked.some((reason) => !(OUTCOME_REASONS as readonly string[]).includes(reason)) ||
      note.length > OUTCOME_NOTE_MAX_LENGTH
    ) {
      return error(422, "invalid", "Ungültiger Ausgang");
    }
    const by: UserRef = {
      id: data.me.id,
      handle: data.me.handle,
      name: data.me.name,
      kind: "human",
    };
    if (body?.rejectAll) {
      for (const c of candidates) {
        if (c.mark === "none" && !c.promoted) {
          Object.assign(c, { mark: "rejected", markedBy: by, markedAt: NOW });
        }
      }
    }
    data.outcomes.set(set.id, {
      kind,
      reasons: OUTCOME_REASONS.filter((reason) => asked.includes(reason)),
      note,
      basis: candidates.filter((c) => c.mark === "favorite").map((c) => c.number),
      by,
      at: NOW,
    });
    return Response.json(setDto(data, set, candidates));
  }
}

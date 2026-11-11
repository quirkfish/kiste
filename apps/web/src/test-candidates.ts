// Endpunkte der Kandidaten-Sets für den Fake-Server (siehe `test-utils.tsx`), nach dem Vorbild des echten Servers: Sets
// eines Projekts mit Zählern, ein Set mit Kandidaten (Cursor), Favorit, Wahl, Ziel und Entscheidung (ADR 0020), „Behalten“
// (`POST …/promote` als neues Asset, 409 bei schon Behaltenem oder archiviertem Set) und die Entscheidung
// (`PUT …/decision`: Nehmen, `makeCurrent: true`, macht die Version im Ziel aktuell oder legt sie an, ohne Ziel ein neues
// Asset; Passt bestätigt nur eine Wahl, die schon im Ziel liegt, sonst 409 `not_in_target` (ADR 0021); Keiner passt
// behält die Wahl), dazu die Herkunftskette. In einem Rohmaterial-Set (`raw`, ADR 0021) machen Nehmen und Passt einen
// nicht gebauten Kandidaten (ohne `targetVersion`) nur zur Wahl: kein Ziel, keine Kopie, kein `not_in_target`.
// Behalten und Entscheidung kennen den `Idempotency-Key` (ADR 0011). Ein Set ist ein Asset der Art `candidate_set` in
// `assets`; seine Kandidaten sind die Versionen in `versions` (`candidate()`), wie auf dem Server.
import type { Candidate, CandidateSet, Project, SearchHit, UserRef, Version } from "@kiste/api";
import { OUTCOME_NOTE_MAX_LENGTH, OUTCOME_REASONS, suggestName } from "@kiste/core";
import type { Origin } from "@/lib/origin";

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
    promoted: null,
    targetVersion: null,
    thumbnailSha256: THUMB,
    ...fields,
  };
}

/** Favorit, Wahl, Ziel (die ID eines Assets in `assets`), Entscheidung und Rohmaterial (`raw`) eines Sets. */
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
  /** Favorit, Wahl, Ziel, Entscheidung und Rohmaterial je Set (ID); ohne Eintrag hat das Set nichts davon. */
  choices: Map<string, Partial<FakeChoices>>;
  /** Die direkten Vorgänger je Set (ID). */
  derived: Map<string, Origin[]>;
  /** Gespeicherte Antworten je Route und `Idempotency-Key`. */
  keys: Map<string, { fingerprint: string; status: number; body: unknown }>;
};

const slugOf = (name: string) => name.toLowerCase().replace(/\W+/g, "-");
const webUrl = (ref: string, version?: number) =>
  `https://kiste.example/p/${ref.replace("/", "/a/")}${version === undefined ? "" : `?v=${version}`}`;

/** Zähler wie der Server (`CandidateCounts`) aus den Kandidaten. */
const countsOf = (candidates: readonly Candidate[]): CandidateSet["counts"] => ({
  total: candidates.length,
  kept: candidates.filter((c) => c.promoted).length,
});

/**
 * Das Set als `CandidateSet` der API: das Asset ohne Suchfelder, mit gemeinsamer Herkunft, Zählern, dem Ersteller des
 * ersten Kandidaten, den Thumbnails der ersten vier Kandidaten, die eins haben, und Favorit, Wahl, Ziel und Entscheidung
 * (wie der Server).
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
    // Der Fake kennt keine Jobs: Die Vorschau ist immer fertig.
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
 * `GET /projects/{project}/candidate-sets`, `GET /candidate-sets/{id}`, `POST …/promote` und `PUT …/decision`. Behalten
 * und Entscheidung legen Assets und Versionen in `assets` und `versions` an.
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

  /** Ein neues Asset im Projekt des Sets; der Slug bekommt bei Bedarf ein Zahlenende wie am Server (`freeSlug`). */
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

  /** Der Kandidat als neue Version von `asset`, wie beim Server (dieselben Dateien, Herkunft mit `candidate`). */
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

  /** „+ Behalten“ (`POST …/promote` mit `new-asset`): ein Kandidat wird ein eigenes Asset. */
  function keep() {
    if (!set) return error(404, "not_found");
    if (set.archivedAt) return error(409, "set_archived", "Das Set ist archiviert");
    const ids = (body?.ids ?? []) as string[];
    const target = body?.target as { kind: string; name: string } | undefined;
    const chosen = ids.map((id) => candidates.find((c) => c.id === id));
    if (chosen.some((c) => !c) || target?.kind !== "new-asset") {
      return error(422, "invalid", "Keine Kandidaten dieses Sets");
    }
    const picked = chosen as Candidate[];
    if (picked.some((c) => c.promoted)) return error(409, "conflict", "Bereits behalten");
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
   * Die Entscheidung (`PUT …/decision`): `picked` mit `makeCurrent` nimmt einen Kandidaten (Nehmen), ohne bestätigt es ihn
   * nur (Passt, die aktuelle Version des Ziels bleibt); `none` heißt Keiner passt.
   */
  function decide() {
    if (!set) return error(404, "not_found");
    if (set.archivedAt) return error(409, "set_archived", "Das Set ist archiviert");
    const choices = data.choices.get(set.id) ?? {};
    data.choices.set(set.id, choices);
    const asked = (body?.reasons ?? []) as string[];
    const note = String(body?.note ?? "");
    if (
      asked.some((reason) => !(OUTCOME_REASONS as readonly string[]).includes(reason)) ||
      note.length > OUTCOME_NOTE_MAX_LENGTH
    ) {
      return error(422, "invalid", "Ungültige Entscheidung");
    }
    if (body?.kind === "picked") {
      const chosen = candidates.find((c) => c.number === body.number);
      if (!chosen) return error(422, "invalid", `Das Set hat keinen Kandidaten ${body.number}`);
      if (body.makeCurrent !== undefined && typeof body.makeCurrent !== "boolean") {
        return error(422, "invalid", "makeCurrent ist kein Boolean");
      }
      let target = data.assets.find((a) => a.id === choices.targetId);
      // Rohmaterial-Set, nicht gebaut: Nehmen und Passt machen ihn nur zur Wahl; das Ziel bleibt, wie es ist.
      const onlyPick = choices.raw === true && !chosen.targetVersion;
      if (!onlyPick && body.makeCurrent !== true) {
        // Passt: Nur ein Kandidat, der schon als Version im Ziel liegt; am Ziel ändert sich nichts.
        if (!target || !chosen.targetVersion) {
          return error(409, "not_in_target", `Kandidat ${chosen.number} liegt nicht im Ziel`);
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
      return error(422, "invalid", "Ungültige Entscheidung");
    }
    const target = data.assets.find((a) => a.id === choices.targetId);
    const version = candidates.find((c) => c.number === choices.pick)?.targetVersion?.version;
    choices.decision = {
      kind: body.kind,
      // Wie der Server: Die Wahl steht da, sobald es eine gibt; ohne Version im Ziel (nicht gebaut) mit `version` und
      // `url` `null`, ohne Ziel auch `ref`.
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

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman } from "../../test/humans.ts";
import { CANDIDATES_PER_REQUEST, SET_PREVIEW_SIZE } from "../index.ts";
import {
  addCandidates,
  addGeneratedRendition,
  type Candidate,
  createAsset,
  createCandidateSet,
  createComment,
  createProject,
  createVersion,
  type Db,
  enqueueJob,
  finishJob,
  getAsset,
  getAssetByRef,
  getCandidateSet,
  getVersion,
  JOB_TYPES,
  listAssets,
  listCandidateSets,
  listCandidates,
  listRenditions,
  makeVersionCurrent,
  markCandidates,
  moveAsset,
  openDb,
  openRejections,
  promoteCandidates,
  rebuildSearchIndex,
  registerBlob,
  schema,
  searchAssets,
  setAssetArchived,
  setAssetTags,
  setAutoMetadata,
  setVersionStatus,
  suggestTags,
  updateVersion,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-candidates-")), "data"));
});

/** SHA-256 eines erfundenen PNGs Nummer `i` (der Blob-Datensatz genügt, der Inhalt wird nicht gelesen). */
const sha = (i: number) => i.toString(16).padStart(64, "0");
const blobCount = () => db.$client.prepare("SELECT count(*) AS n FROM blobs").get();

/** `n` Kandidaten-Eingaben mit Seed und Prompt; Kandidat i hat das Bild `sha(i)`. */
function inputs(n: number, from = 1) {
  return Array.from({ length: n }, (_, k) => {
    const i = from + k;
    registerBlob(db, { sha256: sha(i), size: 100 + i, mime: "image/png" });
    return {
      files: [{ path: `anker_${i}.png`, sha256: sha(i), role: "main" as const }],
      provenance: { seed: 1000 + i, prompt: "rostiger anker, lowpoly" },
    };
  });
}

/** Projekt Space Boys, ein Agent, ein Set „Anker-Lauf“ mit `n` Kandidaten (ComfyUI-Workflow als gemeinsame Herkunft). */
function seed(n = 41) {
  const project = createProject(db, { name: "Space Boys" });
  const bot = addHuman(db, "comfy-bot").id;
  const set = createCandidateSet(db, {
    project: project.id,
    name: "Anker-Lauf",
    description: "Seeds 1001–1041",
    provenance: { tool: "comfyui", workflow: "anker.json", seed: 0 },
  });
  const created = n > 0 ? addCandidates(db, set.id, inputs(n), bot) : [];
  return { project, bot, set, candidates: created };
}

/** Element `i` einer Liste, das es geben muss. */
function at<T>(list: T[], i: number): T {
  const item = list[i];
  if (item === undefined) throw new Error(`Element ${i} fehlt`);
  return item;
}

const byNumber = (list: Candidate[], n: number) => {
  const found = list.find((c) => c.number === n);
  if (!found) throw new Error(`Kandidat ${n} fehlt`);
  return found;
};

describe("Kandidaten-Set anlegen", () => {
  test("ist ein Asset der Art candidate_set mit gemeinsamer Herkunft und leeren Zählern", () => {
    const { project, set } = seed(0);
    expect(set).toMatchObject({
      kind: "candidate_set",
      projectId: project.id,
      projectSlug: "space-boys",
      slug: "anker-lauf",
      name: "Anker-Lauf",
      description: "Seeds 1001–1041",
      sharedProvenance: { tool: "comfyui", workflow: "anker.json", seed: 0 },
      currentVersion: null,
      counts: { none: 0, favorite: 0, rejected: 0, total: 0, promoted: 0 },
    });
    // Detail und Referenz funktionieren für beide Arten.
    expect(getAsset(db, set.id).kind).toBe("candidate_set");
    expect(getAssetByRef(db, "space-boys/anker-lauf").id).toBe(set.id);
  });

  test("ein normales Asset ist kein Set", () => {
    const { project } = seed(0);
    const asset = createAsset(db, { project: project.id, name: "Anker" });
    expect(asset.kind).toBe("asset");
    expect(() => getCandidateSet(db, asset.id)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(() => listCandidates(db, "gibt-es-nicht")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("Liste je Projekt mit Zählern, neueste zuerst; normale Assets fehlen", () => {
    const { project, set } = seed(3);
    const other = createCandidateSet(db, { project: project.id, name: "Kabinen-Lauf" });
    createAsset(db, { project: project.id, name: "Anker" });
    markCandidates(db, { userId: null }, set.id, {
      ids: listCandidates(db, set.id).items.map((c) => c.id),
      mark: "favorite",
    });

    const { items } = listCandidateSets(db, { project: "space-boys" });
    expect(items.map((s) => s.name)).toEqual(["Kabinen-Lauf", "Anker-Lauf"]);
    expect(items[1]?.counts).toEqual({ none: 0, favorite: 3, rejected: 0, total: 3, promoted: 0 });
    expect(items[0]?.counts.total).toBe(0);

    const first = listCandidateSets(db, { project: "space-boys", limit: 1 });
    expect(first.items.map((s) => s.id)).toEqual([other.id]);
    expect(
      listCandidateSets(db, { project: "space-boys", cursor: first.nextCursor }).items.map(
        (s) => s.id,
      ),
    ).toEqual([set.id]);
  });
});

describe("Kandidaten anlegen", () => {
  test("stapelweise: Nummern 1…n, gemeinsame Herkunft in jedem Kandidaten, eigene Werte gewinnen", () => {
    const { set, bot, candidates } = seed(41);
    expect(candidates.map((c) => c.number)).toEqual(Array.from({ length: 41 }, (_, i) => i + 1));
    const c7 = byNumber(candidates, 7);
    expect(c7).toMatchObject({
      assetId: set.id,
      mark: "none",
      markedBy: null,
      markedAt: null,
      promoted: null,
      createdBy: bot,
      provenance: {
        tool: "comfyui",
        workflow: "anker.json",
        seed: 1007, // überschreibt `seed: 0` des Sets
        prompt: "rostiger anker, lowpoly",
      },
      thumbnailSha256: null,
    });
    expect(c7.files).toEqual([
      { path: "anker_7.png", sha256: sha(7), role: "main", size: 107, mime: "image/png" },
    ]);
    expect(getCandidateSet(db, set.id)).toMatchObject({
      type: "image",
      currentVersion: 41,
      counts: { none: 41, total: 41 },
    });
  });

  test(`höchstens ${CANDIDATES_PER_REQUEST} je Request, mindestens einer`, () => {
    const { set } = seed(0);
    expect(() => addCandidates(db, set.id, inputs(CANDIDATES_PER_REQUEST + 1))).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(() => addCandidates(db, set.id, [])).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(addCandidates(db, set.id, inputs(CANDIDATES_PER_REQUEST))).toHaveLength(100);
    expect(addCandidates(db, set.id, inputs(1, 101))[0]?.number).toBe(101);
  });

  test("fehlende Blobs: Fehler nennt alle, kein Kandidat entsteht", () => {
    const { set } = seed(0);
    const batch = inputs(5);
    batch[2] = { ...at(batch, 2), files: [{ path: "x.png", sha256: sha(900), role: "main" }] };
    batch[4] = { ...at(batch, 4), files: [{ path: "y.png", sha256: sha(901), role: "main" }] };
    expect(() => addCandidates(db, set.id, batch)).toThrow(
      expect.objectContaining({
        code: "invalid",
        message: expect.stringMatching(new RegExp(`${sha(900)}.*${sha(901)}`)),
      }),
    );
    expect(getCandidateSet(db, set.id).counts.total).toBe(0);
    expect(listCandidates(db, set.id).items).toEqual([]);
  });

  test("ein ungültiger Kandidat im Stapel verwirft den ganzen Stapel", () => {
    const { set } = seed(0);
    const batch = inputs(3);
    batch[1] = { ...at(batch, 1), files: [{ path: "../x.png", sha256: sha(2), role: "main" }] };
    expect(() => addCandidates(db, set.id, batch)).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(getCandidateSet(db, set.id).counts.total).toBe(0);
  });

  test("an ein normales Asset lassen sich keine Kandidaten anhängen", () => {
    const { project } = seed(0);
    const asset = createAsset(db, { project: project.id, name: "Anker" });
    expect(() => addCandidates(db, asset.id, inputs(1))).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  test("eine Version über den allgemeinen Weg (createVersion) wird ebenfalls Kandidat", () => {
    const { set } = seed(2);
    const version = createVersion(db, { ...at(inputs(1, 3), 0), assetId: set.id });
    expect(version.provenance).toMatchObject({ workflow: "anker.json", seed: 1003 });
    expect(listCandidates(db, set.id).items.map((c) => [c.number, c.mark])).toEqual([
      [1, "none"],
      [2, "none"],
      [3, "none"],
    ]);
  });

  test("„als aktuell markieren“ ist bei Sets ungültig", () => {
    const { set } = seed(2);
    expect(() => makeVersionCurrent(db, set.id, 1)).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(getAsset(db, set.id).currentVersion).toBe(2);
  });
});

describe("Markieren und Lesen", () => {
  test("einzeln und mehrere; gleiche Markierung ändert nichts; Zähler und Filter", () => {
    const { set, candidates } = seed(41);
    const anna = addHuman(db, "anna").id;
    const favorites = [3, 17, 29].map((n) => byNumber(candidates, n).id);

    const marked = markCandidates(db, { userId: anna }, set.id, {
      ids: favorites,
      mark: "favorite",
    });
    expect(marked.map((c) => [c.number, c.mark, c.markedBy?.handle])).toEqual([
      [3, "favorite", "anna"],
      [17, "favorite", "anna"],
      [29, "favorite", "anna"],
    ]);
    const markedAt = marked[0]?.markedAt;
    expect(markedAt).toBeInstanceOf(Date);

    const [rejected] = markCandidates(db, { userId: null }, set.id, {
      ids: [byNumber(candidates, 5).id],
      mark: "rejected",
    });
    expect(rejected).toMatchObject({ number: 5, mark: "rejected", markedBy: null });

    // Schon Favorit: bleibt mit Urheber und Zeit wie zuvor.
    const [again] = markCandidates(db, { userId: null }, set.id, {
      ids: [at(favorites, 0)],
      mark: "favorite",
    });
    expect(again?.markedBy?.handle).toBe("anna");
    expect(again?.markedAt).toEqual(markedAt);

    expect(getCandidateSet(db, set.id).counts).toEqual({
      none: 37,
      favorite: 3,
      rejected: 1,
      total: 41,
      promoted: 0,
    });
    expect(listCandidates(db, set.id, { mark: "favorite" }).items.map((c) => c.number)).toEqual([
      3, 17, 29,
    ]);

    // Zurück auf `none`.
    markCandidates(db, { userId: anna }, set.id, { ids: [at(favorites, 2)], mark: "none" });
    expect(getCandidateSet(db, set.id).counts).toMatchObject({ none: 38, favorite: 2 });
  });

  test("fremde oder unbekannte Kandidaten: ungültig, nichts ändert sich", () => {
    const { project, set, candidates } = seed(3);
    const other = createCandidateSet(db, { project: project.id, name: "Anderer Lauf" });
    const foreign = at(addCandidates(db, other.id, inputs(1, 50)), 0);
    expect(() =>
      markCandidates(db, { userId: null }, set.id, {
        ids: [at(candidates, 0).id, foreign.id],
        mark: "favorite",
      }),
    ).toThrow(
      expect.objectContaining({ code: "invalid", message: expect.stringContaining(foreign.id) }),
    );
    expect(() =>
      markCandidates(db, { userId: null }, set.id, { ids: ["gibt-es-nicht"], mark: "rejected" }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(getCandidateSet(db, set.id).counts.favorite).toBe(0);
  });

  test("Cursor blättert nach Nummer, auch mit Filter", () => {
    const { set, candidates } = seed(41);
    markCandidates(db, { userId: null }, set.id, {
      ids: candidates.filter((c) => c.number % 2 === 0).map((c) => c.id),
      mark: "rejected",
    });
    const seen: number[] = [];
    let cursor: string | undefined;
    do {
      const page = listCandidates(db, set.id, { cursor, limit: 10 });
      seen.push(...page.items.map((c) => c.number));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: 41 }, (_, i) => i + 1));

    const rejected = listCandidates(db, set.id, { mark: "rejected", limit: 15 });
    expect(rejected.items).toHaveLength(15);
    expect(rejected.nextCursor).toBe("30");
    const rest = listCandidates(db, set.id, { mark: "rejected", cursor: rejected.nextCursor });
    expect(rest.items.map((c) => c.number)).toEqual([32, 34, 36, 38, 40]);
    expect(rest.nextCursor).toBeUndefined();

    expect(() => listCandidates(db, set.id, { cursor: "abc" })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
  });

  test("Thumbnail des Kandidaten in der Liste", () => {
    const { set, candidates } = seed(2);
    registerBlob(db, { sha256: sha(500), size: 10, mime: "image/webp" });
    addGeneratedRendition(db, byNumber(candidates, 2).id, "thumb-256", sha(500));
    expect(listCandidates(db, set.id).items.map((c) => c.thumbnailSha256)).toEqual([
      null,
      sha(500),
    ]);
  });
});

describe("Ersteller und Vorschau eines Sets", () => {
  /** Thumbnail `sha(1000 + n)` für Kandidat `n` eines Sets. */
  const thumb = (candidate: Candidate, n: number) => {
    registerBlob(db, { sha256: sha(1000 + n), size: 10, mime: "image/webp" });
    addGeneratedRendition(db, candidate.id, "thumb-256", sha(1000 + n));
  };

  test("Ersteller ist der des ersten Kandidaten, ohne Kandidaten oder ohne Benutzer null", () => {
    const { project, bot, set } = seed(3);
    const anna = addHuman(db, "anna").id;
    addCandidates(db, set.id, inputs(1, 10), anna);
    const empty = createCandidateSet(db, { project: project.id, name: "Leer" });
    const admin = createCandidateSet(db, { project: project.id, name: "Per Token" });
    addCandidates(db, admin.id, inputs(1, 20));

    const byName = Object.fromEntries(
      listCandidateSets(db, { project: "space-boys" }).items.map((s) => [s.name, s]),
    );
    expect(byName["Anker-Lauf"]?.creator).toEqual({
      id: bot,
      handle: "comfy-bot",
      name: "comfy-bot",
      kind: "human",
    });
    expect(byName.Leer?.creator).toBeNull();
    expect(empty.creator).toBeNull();
    expect(byName["Per Token"]?.creator).toBeNull();
    expect(getCandidateSet(db, set.id).creator?.handle).toBe("comfy-bot");
  });

  test(`Vorschau: die ersten ${SET_PREVIEW_SIZE} Thumbnails nach Nummer, Kandidaten ohne Thumbnail zählen nicht`, () => {
    const { project, set, candidates } = seed(8);
    const other = createCandidateSet(db, { project: project.id, name: "Kabinen-Lauf" });
    const [x] = addCandidates(db, other.id, inputs(1, 50));
    thumb(x as Candidate, 50);
    // Kandidaten 2, 3, 5, 6, 7, 8 haben ein Thumbnail (1 und 4 noch nicht).
    for (const n of [8, 2, 6, 3, 5, 7]) thumb(byNumber(candidates, n), n);

    const sets = listCandidateSets(db, { project: "space-boys" }).items;
    const preview = (name: string) => sets.find((s) => s.name === name)?.previewSha256s;
    expect(preview("Anker-Lauf")).toEqual([2, 3, 5, 6].map((n) => sha(1000 + n)));
    expect(preview("Kabinen-Lauf")).toEqual([sha(1050)]);
    expect(getCandidateSet(db, set.id).previewSha256s).toEqual(preview("Anker-Lauf"));
    // Ein Kandidat, der später sein Thumbnail bekommt, rückt an seine Stelle.
    thumb(byNumber(candidates, 1), 1);
    expect(getCandidateSet(db, set.id).previewSha256s).toEqual(
      [1, 2, 3, 5].map((n) => sha(1000 + n)),
    );
    // Ohne Thumbnails: leer.
    expect(
      getCandidateSet(db, createCandidateSet(db, { project: project.id, name: "N" }).id),
    ).toMatchObject({ previewSha256s: [] });
  });

  test("der Suchfilter `creator` meint denselben Ersteller wie die Karte: den des ersten Kandidaten", () => {
    const { project, set } = seed(2);
    const anna = addHuman(db, "anna").id;
    // Der neueste Kandidat (die aktuelle Version des Sets) stammt von Anna, das Set vom Agenten.
    addCandidates(db, set.id, inputs(1, 10), anna);
    const annas = createCandidateSet(db, { project: project.id, name: "Annas Lauf" });
    addCandidates(db, annas.id, inputs(1, 20), anna);

    const sets = (creator: string) =>
      searchAssets(db, { kind: "candidate_set", creator }).items.map((s) => s.name);
    expect(getCandidateSet(db, set.id).creator?.handle).toBe("comfy-bot");
    expect(sets("comfy-bot")).toEqual(["Anker-Lauf"]);
    expect(sets("anna")).toEqual(["Annas Lauf"]);
    // Bei Assets bleibt es die aktuelle Version.
    const asset = createAsset(db, { project: project.id, name: "Anker" });
    createVersion(db, { assetId: asset.id, files: at(inputs(1, 30), 0).files, createdBy: anna });
    expect(searchAssets(db, { creator: "anna" }).items.map((a) => a.name)).toEqual(["Anker"]);
  });

  test("Vorschau fertig oder nicht: nur wartende Thumbnail-Jobs, die in die Vorschau gehören, halten sie offen", () => {
    const { set, candidates } = seed(6);
    const pending = () => getCandidateSet(db, set.id).previewPending;
    const job = (n: number) =>
      enqueueJob(db, {
        type: JOB_TYPES.thumbnail,
        ref: byNumber(candidates, n).id,
        payload: { versionId: byNumber(candidates, n).id },
      });
    // Ohne Thumbnail-Job (z. B. 3D-Modelle) wartet nichts, auch wenn Bilder fehlen; ein Metadaten-Job zählt nicht.
    expect(pending()).toBe(false);
    enqueueJob(db, { type: JOB_TYPES.metadata, ref: byNumber(candidates, 1).id, payload: {} });
    expect(pending()).toBe(false);

    const first = job(1);
    expect(pending()).toBe(true);
    finishJob(db, first.id);
    expect(pending()).toBe(false);

    // Volle Vorschau aus den Kandidaten 2–5: ein Job von Kandidat 6 ändert sie nicht mehr, einer von 1 schon.
    for (const n of [2, 3, 4, 5]) thumb(byNumber(candidates, n), n);
    job(6);
    expect(pending()).toBe(false);
    job(1);
    expect(listCandidateSets(db, { project: "space-boys" }).items[0]?.previewPending).toBe(true);
  });

  test("eine Seite von Sets braucht nicht mehr Abfragen als ein einzelnes Set", () => {
    const { project, bot, set } = seed(5);
    for (let i = 0; i < 9; i++) {
      const more = createCandidateSet(db, { project: project.id, name: `Lauf ${i}` });
      addCandidates(db, more.id, inputs(2, 100 + i * 2), bot);
    }
    const prepare = db.$client.prepare.bind(db.$client);
    let statements = 0;
    db.$client.prepare = ((...args: Parameters<typeof prepare>) => {
      statements++;
      return prepare(...args);
    }) as typeof db.$client.prepare;
    const queries = (run: () => void) => {
      statements = 0;
      run();
      return statements;
    };

    const one = queries(() => listCandidateSets(db, { project: "space-boys", limit: 1 }));
    const page = queries(() => listCandidateSets(db, { project: "space-boys", limit: 10 }));
    expect(listCandidateSets(db, { project: "space-boys", limit: 10 }).items).toHaveLength(10);
    expect(page).toBe(one);
    expect(queries(() => getCandidateSet(db, set.id))).toBeLessThanOrEqual(one);
  });
});

describe("Kandidatenlisten ohne auto.raw", () => {
  /** Ein ComfyUI-Workflow von ~50 KB, wie ihn PNG-Textchunks tragen. */
  const workflow = JSON.stringify({ nodes: "x".repeat(50_000) });
  const withRaw = () => {
    const s = seed(41);
    for (const c of s.candidates) {
      setAutoMetadata(db, c.id, {
        image: { width: 1024, height: 1024 },
        generator: { tool: "comfyui", prompt: `anker ${c.number}` },
        raw: { prompt: "{}", workflow },
      });
    }
    return s;
  };
  const autoOf = (c: Candidate) => c.metadata.auto as Record<string, unknown>;

  test("Liste, Anlegen und Markieren liefern kein raw, aber die übrigen Auslesewerte", () => {
    const { set, candidates } = withRaw();
    const listed = listCandidates(db, set.id, { limit: 100 }).items;

    expect(listed).toHaveLength(41);
    for (const c of listed) {
      expect(autoOf(c)).toEqual({
        image: { width: 1024, height: 1024 },
        generator: { tool: "comfyui", prompt: `anker ${c.number}` },
      });
    }
    // 41 × 50 KB blieben sonst in der Antwort.
    expect(JSON.stringify(listed).length).toBeLessThan(100_000);

    const marked = markCandidates(db, { userId: null }, set.id, {
      ids: candidates.slice(0, 3).map((c) => c.id),
      mark: "favorite",
    });
    expect(marked.map((c) => "raw" in autoOf(c))).toEqual([false, false, false]);
    const added = addCandidates(db, set.id, inputs(1, 100));
    expect(JSON.stringify(added).length).toBeLessThan(5_000);
  });

  test("die einzelne Version behält raw; Übernehmen kopiert es in die neue Version", () => {
    const { set, candidates } = withRaw();
    const raw = (getVersion(db, set.id, 5).metadata.auto as { raw: { workflow: string } }).raw;
    expect(raw.workflow).toBe(workflow);

    const { versions } = promoteCandidates(db, { userId: null }, set.id, {
      ids: [byNumber(candidates, 5).id],
      target: { kind: "new-asset", name: "Anker" },
    });
    const promoted = getVersion(db, at(versions, 0).assetId, 1);
    expect((promoted.metadata.auto as { raw: { workflow: string } }).raw.workflow).toBe(workflow);
    // Die Antwort selbst ist eine Liste von Versionen: ohne raw, wie die Versionsliste.
    expect(at(versions, 0).metadata.auto).toEqual({
      image: { width: 1024, height: 1024 },
      generator: { tool: "comfyui", prompt: "anker 5" },
    });
  });
});

describe("Übernehmen", () => {
  /** Kandidat 7 mit Thumbnails (eins erzeugt, eins mitgeliefert), Auto-Metadaten, Notiz und Nutzer-Metadaten. */
  function seedWithRenditions() {
    const s = seed(41);
    const c7 = byNumber(s.candidates, 7);
    registerBlob(db, { sha256: sha(600), size: 10, mime: "image/webp" });
    registerBlob(db, { sha256: sha(601), size: 20, mime: "image/webp" });
    addGeneratedRendition(db, c7.id, "thumb-256", sha(600));
    db.insert(schema.renditions)
      .values({ versionId: c7.id, kind: "thumb-1024", blobSha256: sha(601), source: "uploaded" })
      .run();
    setAutoMetadata(db, c7.id, {
      width: 1024,
      height: 1024,
      generator: { tool: "comfyui", prompt: "rostiger anker, lowpoly, zinnober" },
    });
    updateVersion(db, s.set.id, 7, { note: "schönster Rost", metadata: { palette: "warm" } });
    return { ...s, c7 };
  }

  test("als neues Asset: dieselben Blobs, Metadaten, Renditions und Herkunft mit Kandidat", () => {
    const { project, set, bot, c7 } = seedWithRenditions();
    const blobsBefore = blobCount();

    const { asset, versions } = promoteCandidates(db, { userId: null }, set.id, {
      ids: [c7.id],
      target: { kind: "new-asset", name: "Anker", description: "aus dem Lauf" },
    });

    expect(asset).toMatchObject({
      kind: "asset",
      projectId: project.id,
      slug: "anker",
      name: "Anker",
      description: "aus dem Lauf",
      type: "image",
      currentVersion: 1,
    });
    const v1 = at(versions, 0);
    expect(v1).toMatchObject({
      assetId: asset.id,
      number: 1,
      status: "draft",
      createdBy: bot,
      note: "schönster Rost",
      files: [{ path: "anker_7.png", sha256: sha(7), role: "main" }],
      metadata: {
        palette: "warm",
        auto: { width: 1024, generator: { prompt: "rostiger anker, lowpoly, zinnober" } },
      },
      provenance: {
        tool: "comfyui",
        workflow: "anker.json",
        seed: 1007,
        prompt: "rostiger anker, lowpoly",
        candidate: { set: set.id, number: 7 },
      },
    });
    expect(listRenditions(db, v1.id)).toEqual([
      { kind: "thumb-1024", sha256: sha(601), source: "uploaded", size: 20, mime: "image/webp" },
      { kind: "thumb-256", sha256: sha(600), source: "generated", size: 10, mime: "image/webp" },
    ]);
    expect(blobCount()).toEqual(blobsBefore);

    const [promoted] = listCandidates(db, set.id, { cursor: "6", limit: 1 }).items;
    expect(promoted?.promoted).toEqual({
      versionId: v1.id,
      assetId: asset.id,
      projectId: project.id,
      ref: "space-boys/anker",
      version: 1,
      // Das Admin-Token hinterlässt keinen Urheber; der Zeitpunkt ist der der neuen Version.
      by: null,
      at: v1.createdAt,
    });
    expect(getCandidateSet(db, set.id).counts.promoted).toBe(1);
    // Der Prompt der übernommenen Version zählt für die Suche des neuen Assets.
    expect(searchAssets(db, { q: "zinnober" }).items.map((a) => a.id)).toEqual([asset.id]);
  });

  test("als neue Versionen eines Assets, in Auswahlreihenfolge", () => {
    const { project, set, candidates } = seed(10);
    registerBlob(db, { sha256: sha(700), size: 1, mime: "image/png" });
    const anker = createAsset(db, { project: project.id, name: "Anker" });
    createVersion(db, {
      assetId: anker.id,
      files: [{ path: "alt.png", sha256: sha(700), role: "main" }],
    });

    const { asset, versions } = promoteCandidates(db, { userId: null }, set.id, {
      ids: [byNumber(candidates, 5).id, byNumber(candidates, 2).id],
      target: { kind: "new-version", assetId: anker.id },
    });
    expect(versions.map((v) => [v.number, v.provenance.seed, v.provenance.candidate])).toEqual([
      [2, 1005, { set: set.id, number: 5 }],
      [3, 1002, { set: set.id, number: 2 }],
    ]);
    expect(asset).toMatchObject({ id: anker.id, currentVersion: 3 });
    expect(
      listCandidates(db, set.id)
        .items.filter((c) => c.promoted)
        .map((c) => [c.number, c.promoted?.version]),
    ).toEqual([
      [2, 3],
      [5, 2],
    ]);
  });

  test("`promoted_by` und `promoted_at` stammen vom Übernehmenden, für alle Kandidaten einer Anfrage gleich (#185)", () => {
    const { set, candidates, bot } = seed(5);
    const rainer = addHuman(db, "rainer");
    const { versions } = promoteCandidates(db, { userId: rainer.id }, set.id, {
      ids: [3, 1, 4].map((n) => byNumber(candidates, n).id),
      target: { kind: "new-asset", name: "Anker" },
    });
    const promoted = listCandidates(db, set.id)
      .items.filter((c) => c.promoted)
      .map((c) => c.promoted);
    expect(promoted).toHaveLength(3);
    const when = promoted[0]?.at;
    expect(when).toBeInstanceOf(Date);
    for (const p of promoted) {
      expect(p?.by).toMatchObject({ id: rainer.id, handle: "rainer" });
      expect(p?.at).toEqual(when);
    }
    // Zugleich die Zeit der neuen Versionen; ihr Ersteller bleibt, wer den Kandidaten angelegt hat.
    expect(versions.map((v) => v.createdAt)).toEqual([when, when, when]);
    expect(versions.map((v) => v.createdBy)).toEqual([bot, bot, bot]);
    expect(
      db.$client
        .prepare("SELECT DISTINCT promoted_by FROM candidates WHERE promoted_at IS NOT NULL")
        .all(),
    ).toEqual([{ promoted_by: rainer.id }]);
  });

  test("mehrere Kandidaten als neues Asset: Versionen 1…n in Auswahlreihenfolge", () => {
    const { set, candidates } = seed(5);
    const { versions } = promoteCandidates(db, { userId: null }, set.id, {
      ids: [3, 1, 4].map((n) => byNumber(candidates, n).id),
      target: { kind: "new-asset", name: "Anker" },
    });
    expect(versions.map((v) => [v.number, v.provenance.candidate])).toEqual([
      [1, { set: set.id, number: 3 }],
      [2, { set: set.id, number: 1 }],
      [3, { set: set.id, number: 4 }],
    ]);
  });

  test("Ziel und Auswahl werden geprüft; ein Fehler legt nichts an", () => {
    const { project, set, candidates } = seed(5);
    const c1 = byNumber(candidates, 1).id;
    const c2 = byNumber(candidates, 2).id;
    const elsewhere = createProject(db, { name: "Woanders" });
    const foreignAsset = createAsset(db, { project: elsewhere.id, name: "Fremd" });
    const otherSet = createCandidateSet(db, { project: project.id, name: "Zweiter Lauf" });
    const foreignCandidate = at(addCandidates(db, otherSet.id, inputs(1, 60)), 0);
    const expectError = (code: string, input: Parameters<typeof promoteCandidates>[3]) =>
      expect(() => promoteCandidates(db, { userId: null }, set.id, input)).toThrow(
        expect.objectContaining({ code }),
      );

    expectError("invalid", {
      ids: [c1],
      target: { kind: "new-version", assetId: foreignAsset.id },
    });
    expectError("invalid", { ids: [c1], target: { kind: "new-version", assetId: otherSet.id } });
    expectError("invalid", {
      ids: [c1],
      target: { kind: "new-version", assetId: "gibt-es-nicht" },
    });
    expectError("invalid", { ids: [], target: { kind: "new-asset", name: "X" } });
    expectError("invalid", { ids: [c1, c1], target: { kind: "new-asset", name: "X" } });
    expectError("invalid", {
      ids: [foreignCandidate.id],
      target: { kind: "new-asset", name: "X" },
    });

    promoteCandidates(db, { userId: null }, set.id, {
      ids: [c2],
      target: { kind: "new-asset", name: "Anker" },
    });
    const assetsBefore = listAssets(db, { project: project.id }).items.length;
    expectError("conflict", { ids: [c1, c2], target: { kind: "new-asset", name: "Kabine" } });
    // Kandidat 1 wurde nicht übernommen, das Asset „Kabine“ nicht angelegt.
    expect(listAssets(db, { project: project.id }).items).toHaveLength(assetsBefore);
    expect(byNumber(listCandidates(db, set.id).items, 1).promoted).toBeNull();
    expect(() =>
      promoteCandidates(db, { userId: null }, "gibt-es-nicht", {
        ids: [c1],
        target: { kind: "new-asset", name: "X" },
      }),
    ).toThrow(expect.objectContaining({ code: "not_found" }));
  });
});

describe("Übernommen, und das Ziel zieht um (ADR 0016, #178)", () => {
  test("`promoted` nennt das heutige Projekt; ein erneutes Übernehmen bleibt conflict, `counts.promoted` zählt mit", () => {
    const { project, set, candidates } = seed(2);
    const c1 = byNumber(candidates, 1).id;
    const { asset } = promoteCandidates(db, { userId: null }, set.id, {
      ids: [c1],
      target: { kind: "new-asset", name: "Anker" },
    });
    const elsewhere = createProject(db, { name: "Woanders" });
    moveAsset(db, asset.id, elsewhere.id);

    // Der Core liefert das Ziel ungefiltert, mit dem Projekt von heute; ausblenden muss die Antwort an den Akteur.
    expect(byNumber(listCandidates(db, set.id).items, 1).promoted).toMatchObject({
      assetId: asset.id,
      projectId: elsewhere.id,
      ref: "woanders/anker",
    });
    expect(() =>
      promoteCandidates(db, { userId: null }, set.id, {
        ids: [c1],
        target: { kind: "new-asset", name: "Noch einmal" },
      }),
    ).toThrow(expect.objectContaining({ code: "conflict" }));
    expect(getCandidateSet(db, set.id).counts.promoted).toBe(1);
    expect(listAssets(db, { project: project.id }).items.map((a) => a.name)).not.toContain(
      "Noch einmal",
    );
  });
});

describe("Übernehmen aus archivierten Sets und in archivierte Assets", () => {
  test("ergibt conflict mit eigenem Grund und legt nichts an; nach dem Wiederherstellen geht es", () => {
    const { project, set, candidates } = seed(2);
    const c1 = byNumber(candidates, 1).id;
    const anker = createAsset(db, { project: project.id, name: "Anker" });
    const intoAnker: Parameters<typeof promoteCandidates>[3] = {
      ids: [c1],
      target: { kind: "new-version", assetId: anker.id },
    };

    setAssetArchived(db, set.id, true);
    expect(() =>
      promoteCandidates(db, { userId: null }, set.id, {
        ids: [c1],
        target: { kind: "new-asset", name: "Neu" },
      }),
    ).toThrow(expect.objectContaining({ code: "conflict", reason: "set_archived" }));
    expect(listAssets(db, { project: project.id }).items.map((a) => a.name)).toEqual(["Anker"]);
    setAssetArchived(db, set.id, false);

    setAssetArchived(db, anker.id, true);
    expect(() => promoteCandidates(db, { userId: null }, set.id, intoAnker)).toThrow(
      expect.objectContaining({ code: "conflict", reason: "target_archived" }),
    );
    expect(getAsset(db, anker.id).currentVersion).toBeNull();
    expect(byNumber(listCandidates(db, set.id).items, 1).promoted).toBeNull();

    setAssetArchived(db, anker.id, false);
    expect(
      promoteCandidates(db, { userId: null }, set.id, intoAnker).versions.map((v) => v.number),
    ).toEqual([1]);
  });
});

describe("Sets in Listen, Zählern und Suche", () => {
  test("normale Listen und Suche zeigen nur Assets; kind=candidate_set nur Sets", () => {
    const { project, set } = seed(2);
    const anker = createAsset(db, { project: project.id, name: "Anker" });

    expect(listAssets(db, { project: project.id }).items.map((a) => a.id)).toEqual([anker.id]);
    expect(listAssets(db).items.map((a) => a.id)).toEqual([anker.id]);
    expect(listAssets(db, { kind: "candidate_set" }).items.map((a) => a.id)).toEqual([set.id]);

    expect(searchAssets(db).items.map((a) => a.id)).toEqual([anker.id]);
    expect(searchAssets(db, { q: "anker" }).items.map((a) => a.id)).toEqual([anker.id]);
    const sets = searchAssets(db, { kind: "candidate_set" }).items;
    expect(sets.map((a) => [a.id, a.kind])).toEqual([[set.id, "candidate_set"]]);
    expect(searchAssets(db, { q: "anker" }).items[0]?.kind).toBe("asset");
  });

  test("Status-Filter: wirkt auf Assets, bei Sets ohne Wirkung (ADR 0006)", () => {
    const { project, set } = seed(2);
    const anker = createAsset(db, { project: project.id, name: "Anker" });
    registerBlob(db, { sha256: sha(900), size: 1, mime: "image/png" });
    createVersion(db, {
      assetId: anker.id,
      files: [{ path: "anker.png", sha256: sha(900), role: "main" }],
    });
    setVersionStatus(db, { userId: null }, anker.id, 1, { status: "approved" });

    const ids = (f: Parameters<typeof searchAssets>[1]) =>
      searchAssets(db, f).items.map((a) => a.id);
    expect(ids({ status: "approved" })).toEqual([anker.id]);
    expect(ids({ status: "review" })).toEqual([]);
    // Der neueste Kandidat ist `draft`; der Filter ändert trotzdem nichts, auch mit Suchbegriff.
    expect(ids({ kind: "candidate_set", status: "approved" })).toEqual([set.id]);
    expect(ids({ kind: "candidate_set", status: "review" })).toEqual([set.id]);
    expect(ids({ kind: "candidate_set", status: "rejected", q: "anker" })).toEqual([set.id]);
  });

  test("Volltext: ein Set wird über das Prompt-Wort eines beliebigen Kandidaten gefunden", () => {
    const { set } = seed(0);
    const batch = inputs(5);
    batch[1] = { ...at(batch, 1), provenance: { seed: 2, prompt: "anker mit seepocken" } };
    addCandidates(db, set.id, batch);
    // Kandidat 4 bekommt seinen Prompt erst per Job (Auto-Metadaten); er ist nicht die neueste Version.
    setAutoMetadata(db, byNumber(listCandidates(db, set.id).items, 4).id, {
      generator: { prompt: "anker im nebel" },
    });

    for (const q of ["seepocken", "nebel", "lowpoly"]) {
      const { items } = searchAssets(db, { kind: "candidate_set", q });
      expect(
        items.map((a) => a.id),
        q,
      ).toEqual([set.id]);
      expect(items[0]?.highlights?.prompt, q).toContain(`<mark>`);
    }
    expect(searchAssets(db, { q: "seepocken" }).items).toEqual([]);

    // Der Gesamtaufbau ergibt denselben Index.
    rebuildSearchIndex(db);
    expect(searchAssets(db, { kind: "candidate_set", q: "nebel" }).items.map((a) => a.id)).toEqual([
      set.id,
    ]);
  });

  test("neu indiziert wird ein Set nur, wenn es einen Prompt gewinnt oder verliert", () => {
    const { set } = seed(0);
    const [c1, c2, c3] = addCandidates(
      db,
      set.id,
      inputs(3).map((input) => ({ ...input, provenance: { seed: input.provenance.seed } })),
    );
    if (!c1 || !c2 || !c3) throw new Error("Kandidaten fehlen");
    const found = (q: string) => searchAssets(db, { kind: "candidate_set", q }).items.length > 0;
    // Ein Name, der nur in `assets` steht und erst mit dem nächsten Neuindizieren in den Index kommt: So zeigt die Suche,
    // ob neu indiziert wurde.
    const rename = (name: string) =>
      db.$client.prepare("UPDATE assets SET name = ? WHERE id = ?").run(name, set.id);
    const prompt = (c: Candidate, text: string) =>
      setAutoMetadata(db, c.id, { generator: { tool: "comfyui", prompt: text } });

    rename("Erstname");
    prompt(c1, "zeppelin im nebel");
    expect(found("zeppelin")).toBe(true);
    expect(found("Erstname")).toBe(true);

    // Derselbe Prompt bei weiteren Kandidaten (ein Lauf, viele Seeds): kein Neuindizieren.
    rename("Zweitname");
    prompt(c2, "zeppelin im nebel");
    addCandidates(db, set.id, [
      { ...at(inputs(1, 9), 0), provenance: { prompt: "zeppelin im nebel" } },
    ]);
    expect(found("Zweitname")).toBe(false);

    // Ein neuer Prompt kommt in den Index, ebenso über neue Kandidaten.
    prompt(c3, "luftschiff");
    expect(found("Zweitname")).toBe(true);
    expect(found("luftschiff")).toBe(true);
    addCandidates(db, set.id, [{ ...at(inputs(1, 10), 0), provenance: { prompt: "ballon" } }]);
    expect(found("ballon")).toBe(true);

    // Ebenso über den allgemeinen Weg (`POST /assets/{id}/versions`, eine Upload-Absicht an das Set).
    rename("Drittname");
    const files = (i: number) => at(inputs(1, i), 0).files;
    createVersion(db, { assetId: set.id, files: files(11), provenance: { prompt: "ballon" } });
    expect(found("Drittname")).toBe(false);
    createVersion(db, { assetId: set.id, files: files(12), provenance: { prompt: "kompass" } });
    expect(found("Drittname")).toBe(true);
    expect(found("kompass")).toBe(true);

    // Ersetzt eigene Auto-Metadaten den letzten Prompt „luftschiff“, fällt er heraus.
    updateVersion(db, set.id, c3.number, {
      metadata: { auto: { generator: { prompt: "zeppelin im nebel" } } },
    });
    expect(found("luftschiff")).toBe(false);
    expect(found("zeppelin")).toBe(true);
  });

  test("der Index liest den Prompt aus `search_prompt`, nicht aus den Metadaten samt raw", () => {
    const { set, candidates } = seed(1);
    setAutoMetadata(db, at(candidates, 0).id, {
      generator: { prompt: "zinnober" },
      raw: { workflow: JSON.stringify({ text: "workflowwort" }) },
    });
    expect(
      db.$client
        .prepare("SELECT search_prompt FROM versions WHERE id = ?")
        .get(at(candidates, 0).id),
    ).toEqual({ search_prompt: "zinnober rostiger anker, lowpoly" });
    db.$client
      .prepare("UPDATE versions SET search_prompt = 'umbenannt' WHERE asset_id = ?")
      .run(set.id);
    rebuildSearchIndex(db);
    const ids = (q: string) => searchAssets(db, { kind: "candidate_set", q }).items.length;
    expect([ids("umbenannt"), ids("zinnober"), ids("workflowwort")]).toEqual([1, 0, 0]);
  });

  test("Tag-Vorschläge zählen nur Assets; offene Verwerfungen nur bei Assets", () => {
    const { project, set } = seed(2);
    const anker = createAsset(db, { project: project.id, name: "Anker" });
    setAssetTags(db, anker.id, ["schiff"]);
    setAssetTags(db, set.id, ["schiff", "lauf"]);
    expect(suggestTags(db)).toEqual([{ name: "schiff", count: 1 }]);

    // Den Status eines Kandidaten zu setzen ist technisch möglich, wird aber keine offene Verwerfung.
    setVersionStatus(db, { userId: null }, set.id, 2, { status: "rejected" });
    expect(openRejections(db)).toEqual([]);
  });

  test("Kommentare an einem Kandidaten zählen für das Set", () => {
    const { set } = seed(3);
    const comment = createComment(
      db,
      { userId: null, mayModerate: true },
      { assetId: set.id, version: 2, body: "Der Rost ist zu orange" },
    );
    expect(comment).toMatchObject({ assetId: set.id, version: 2, state: "open" });
    expect(getCandidateSet(db, set.id).openComments).toBe(1);
    expect(searchAssets(db, { kind: "candidate_set", q: "orange" }).items.map((a) => a.id)).toEqual(
      [set.id],
    );
  });
});

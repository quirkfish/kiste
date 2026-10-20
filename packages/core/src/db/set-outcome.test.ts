// Ausgang eines Laufs (F-25, ADR 0014): „Neuer Lauf“ und „Keiner passt“ am Set.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { type CandidateMark, DERIVED_FROM_MAX, newId, OUTCOME_NOTE_MAX_LENGTH } from "../index.ts";
import {
  addCandidates,
  clearCandidateSetOutcome,
  createAgent,
  createAsset,
  createCandidateSet,
  createProject,
  type Db,
  getCandidateSet,
  listCandidateSets,
  listCandidates,
  markCandidates,
  moveAsset,
  openDb,
  promoteCandidates,
  registerBlob,
  schema,
  setAssetArchived,
  setCandidateSetOutcome,
  updateAsset,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-set-outcome-")), "data"));
});

const sha = (i: number) => i.toString(16).padStart(64, "0");

function addHuman(handle: string) {
  const id = newId();
  db.insert(schema.users).values({ id, handle, name: handle, kind: "human" }).run();
  return { id, actor: { userId: id } };
}

/** Projekt Space Boys, der Agent `comfy-bot`, die Menschen Rainer und Anna, ein Set „Anker-Lauf“ mit `n` Kandidaten des Agenten. */
function seed(n = 5) {
  const project = createProject(db, { name: "Space Boys" });
  const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
  const rainer = addHuman("rainer");
  const anna = addHuman("anna");
  const set = createCandidateSet(db, { project: project.id, name: "Anker-Lauf" });
  const inputs = Array.from({ length: n }, (_, k) => {
    registerBlob(db, { sha256: sha(k + 1), size: 100, mime: "image/png" });
    return { files: [{ path: `anker_${k + 1}.png`, sha256: sha(k + 1), role: "main" as const }] };
  });
  addCandidates(db, set.id, inputs, bot.id);
  return { project, bot, rainer, anna, set };
}

/** Markiert die Kandidaten mit diesen Nummern. */
function mark(userId: string | null, setId: string, numbers: number[], to: CandidateMark) {
  const ids = listCandidates(db, setId)
    .items.filter((c) => numbers.includes(c.number))
    .map((c) => c.id);
  markCandidates(db, { userId }, setId, { ids, mark: to });
}

/** Die Markierungen aller Kandidaten nach Nummer. */
const marks = (setId: string) => listCandidates(db, setId).items.map((c) => c.mark);

describe("Ausgang setzen", () => {
  test("Neuer Lauf: Art, Gründe, Notiz, Urheber, Zeit und die Favoriten als Basis stehen am Set", () => {
    const { set, rainer } = seed(5);
    mark(rainer.id, set.id, [2, 4], "favorite");
    mark(rainer.id, set.id, [5], "rejected");
    const before = getCandidateSet(db, set.id);
    expect(before.outcome).toBeNull();
    // Die letzte Aktivität des Sets liegt weit zurück.
    db.$client.prepare("UPDATE assets SET updated_at = 1000 WHERE id = ?").run(set.id);

    const t0 = Date.now();
    const result = setCandidateSetOutcome(db, rainer.actor, set.id, {
      kind: "refine",
      reasons: ["style", "detail"],
      note: "Mehr wie #4, weniger Rost",
    });
    const t1 = Date.now();

    expect(result.outcome).toEqual({
      kind: "refine",
      reasons: ["style", "detail"],
      note: "Mehr wie #4, weniger Rost",
      basis: [2, 4],
      by: { id: rainer.id, handle: "rainer", name: "rainer", kind: "human" },
      at: expect.any(Date),
    });
    expect(result.outcome?.at.getTime()).toBeGreaterThanOrEqual(t0);
    expect(result.outcome?.at.getTime()).toBeLessThanOrEqual(t1);
    // Das Set ist sonst unverändert: Zähler, Markierungen, Name; nur seine Aktivität rückt vor.
    expect(result.counts).toEqual(before.counts);
    expect(marks(set.id)).toEqual(["none", "favorite", "none", "favorite", "rejected"]);
    expect(result.updatedAt.getTime()).toBeGreaterThanOrEqual(t0);
    // Detail und Liste liefern denselben Ausgang.
    expect(getCandidateSet(db, set.id).outcome).toEqual(result.outcome);
    expect(listCandidateSets(db, { project: "space-boys" }).items[0]?.outcome).toEqual(
      result.outcome,
    );
  });

  test("Keiner passt ohne Gründe und Notiz: leere Liste und leerer Text; ohne Favoriten eine leere Basis", () => {
    const { set, rainer } = seed(3);
    const { outcome } = setCandidateSetOutcome(db, rainer.actor, set.id, { kind: "none" });
    expect(outcome).toMatchObject({ kind: "none", reasons: [], note: "", basis: [] });
  });

  test("die Basis bleibt, auch wenn die Favoriten danach anders markiert werden", () => {
    const { set, rainer } = seed(5);
    mark(rainer.id, set.id, [2, 4], "favorite");
    setCandidateSetOutcome(db, rainer.actor, set.id, { kind: "refine", note: "wie #4" });

    mark(rainer.id, set.id, [4], "rejected");
    mark(rainer.id, set.id, [1], "favorite");
    expect(marks(set.id)).toEqual(["favorite", "favorite", "none", "rejected", "none"]);
    expect(getCandidateSet(db, set.id).outcome?.basis).toEqual([2, 4]);
  });

  test("Gründe stehen einmal und in der Reihenfolge der Liste, auch wenn sie doppelt und anders sortiert kommen", () => {
    const { set, rainer } = seed(1);
    const { outcome } = setCandidateSetOutcome(db, rainer.actor, set.id, {
      kind: "none",
      reasons: ["technical", "proportions", "technical", "style"],
    });
    expect(outcome?.reasons).toEqual(["proportions", "style", "technical"]);
  });

  test("ändern ersetzt alles samt Urheber, Basis und Zeit", () => {
    const { set, rainer, anna } = seed(4);
    mark(rainer.id, set.id, [1], "favorite");
    setCandidateSetOutcome(db, rainer.actor, set.id, {
      kind: "refine",
      reasons: ["style"],
      note: "erst",
    });
    // Die erste Entscheidung liegt weit zurück.
    db.$client.prepare("UPDATE assets SET set_outcome_at = 1000 WHERE id = ?").run(set.id);
    mark(anna.id, set.id, [3], "favorite");

    const { outcome } = setCandidateSetOutcome(db, anna.actor, set.id, {
      kind: "none",
      reasons: ["prompt"],
      note: "doch nichts dabei",
    });
    expect(outcome).toMatchObject({
      kind: "none",
      reasons: ["prompt"],
      note: "doch nichts dabei",
      basis: [1, 3],
      by: { handle: "anna" },
    });
    expect(outcome?.at.getTime()).toBeGreaterThan(1000);
  });

  test("das Admin-Token (ohne Benutzer) entscheidet auch: `by` ist leer", () => {
    const { set } = seed(1);
    const { outcome } = setCandidateSetOutcome(db, { userId: null }, set.id, { kind: "none" });
    expect(outcome).toMatchObject({ kind: "none", by: null });
  });

  test("eine Notiz hat höchstens 2000 Zeichen", () => {
    const { set, rainer } = seed(1);
    const longest = "x".repeat(OUTCOME_NOTE_MAX_LENGTH);
    expect(
      setCandidateSetOutcome(db, rainer.actor, set.id, { kind: "none", note: longest }).outcome
        ?.note,
    ).toBe(longest);
    expect(() =>
      setCandidateSetOutcome(db, rainer.actor, set.id, { kind: "none", note: `${longest}x` }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
  });

  test("unbekannte Art und unbekannte Gründe werden abgelehnt, ohne etwas zu ändern", () => {
    const { set, rainer } = seed(1);
    expect(() =>
      setCandidateSetOutcome(db, rainer.actor, set.id, { kind: "maybe" as never }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(() =>
      setCandidateSetOutcome(db, rainer.actor, set.id, {
        kind: "none",
        reasons: ["bunt" as never],
      }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(getCandidateSet(db, set.id).outcome).toBeNull();
  });

  test("ein archiviertes Set ergibt conflict mit eigenem Grund, wie beim Übernehmen; danach geht es", () => {
    const { set, rainer } = seed(1);
    setAssetArchived(db, set.id, true);
    expect(() => setCandidateSetOutcome(db, rainer.actor, set.id, { kind: "none" })).toThrow(
      expect.objectContaining({ code: "conflict", reason: "set_archived" }),
    );
    setAssetArchived(db, set.id, false);
    expect(getCandidateSet(db, set.id).outcome).toBeNull();
    expect(setCandidateSetOutcome(db, rainer.actor, set.id, { kind: "none" }).outcome?.kind).toBe(
      "none",
    );
  });

  test("ein normales Asset und eine unbekannte ID sind kein Set", () => {
    const { project, rainer } = seed(1);
    const asset = createAsset(db, { project: project.id, name: "Anker" });
    for (const id of [asset.id, "gibt-es-nicht"]) {
      expect(() => setCandidateSetOutcome(db, rainer.actor, id, { kind: "none" })).toThrow(
        expect.objectContaining({ code: "not_found" }),
      );
      expect(() => clearCandidateSetOutcome(db, id)).toThrow(
        expect.objectContaining({ code: "not_found" }),
      );
    }
  });
});

describe("Ausgang zurücknehmen", () => {
  test("entfernt den Ausgang ganz; die Markierungen bleiben", () => {
    const { set, rainer } = seed(3);
    mark(rainer.id, set.id, [1], "favorite");
    setCandidateSetOutcome(db, rainer.actor, set.id, {
      kind: "refine",
      reasons: ["style"],
      note: "wie #1",
    });

    db.$client.prepare("UPDATE assets SET updated_at = 1000 WHERE id = ?").run(set.id);
    const cleared = clearCandidateSetOutcome(db, set.id);
    expect(cleared.outcome).toBeNull();
    expect(cleared.updatedAt.getTime()).toBeGreaterThan(1000);
    expect(getCandidateSet(db, set.id).outcome).toBeNull();
    expect(
      db.$client
        .prepare(
          "SELECT set_outcome, set_outcome_reasons, set_outcome_note, set_outcome_basis, set_outcome_by, set_outcome_at FROM assets WHERE id = ?",
        )
        .get(set.id),
    ).toEqual({
      set_outcome: null,
      set_outcome_reasons: null,
      set_outcome_note: null,
      set_outcome_basis: null,
      set_outcome_by: null,
      set_outcome_at: null,
    });
    expect(marks(set.id)).toEqual(["favorite", "none", "none"]);
  });

  test("ohne Ausgang ist es ein No-op, auch wiederholt: keine Änderung, keine Aktivität", () => {
    const { set } = seed(1);
    db.$client.prepare("UPDATE assets SET updated_at = 1000 WHERE id = ?").run(set.id);
    expect(clearCandidateSetOutcome(db, set.id).outcome).toBeNull();
    expect(clearCandidateSetOutcome(db, set.id).updatedAt.getTime()).toBe(1000);
  });

  test("ein archiviertes Set ergibt conflict mit eigenem Grund und behält den Ausgang", () => {
    const { set, rainer } = seed(1);
    setCandidateSetOutcome(db, rainer.actor, set.id, { kind: "none" });
    setAssetArchived(db, set.id, true);
    expect(() => clearCandidateSetOutcome(db, set.id)).toThrow(
      expect.objectContaining({ code: "conflict", reason: "set_archived" }),
    );
    setAssetArchived(db, set.id, false);
    expect(getCandidateSet(db, set.id).outcome?.kind).toBe("none");
  });
});

describe("rejectAll: die offenen Kandidaten verwerfen", () => {
  test("verwirft nur Kandidaten ohne Markierung, mit Urheber und Zeit; Favoriten und Verworfene bleiben", () => {
    const { set, rainer, anna } = seed(6);
    mark(rainer.id, set.id, [2], "favorite");
    mark(anna.id, set.id, [5], "rejected");
    const earlier = listCandidates(db, set.id).items.find((c) => c.number === 5);

    const t0 = Date.now();
    const result = setCandidateSetOutcome(db, rainer.actor, set.id, {
      kind: "none",
      reasons: ["style"],
      rejectAll: true,
    });
    expect(marks(set.id)).toEqual([
      "rejected",
      "favorite",
      "rejected",
      "rejected",
      "rejected",
      "rejected",
    ]);
    expect(result.counts).toEqual({ none: 0, favorite: 1, rejected: 5, total: 6, promoted: 0 });
    const after = listCandidates(db, set.id).items;
    for (const n of [1, 3, 4, 6]) {
      const c = after.find((x) => x.number === n);
      expect(c?.markedBy?.handle, `#${n}`).toBe("rainer");
      expect(c?.markedAt?.getTime(), `#${n}`).toBeGreaterThanOrEqual(t0);
    }
    // Wer vorher markiert hatte, bleibt der, der markiert hat.
    expect(after.find((c) => c.number === 5)).toMatchObject({
      markedBy: { handle: "anna" },
      markedAt: earlier?.markedAt,
    });
    expect(after.find((c) => c.number === 2)?.markedBy?.handle).toBe("rainer");
  });

  test("ohne rejectAll (Standard) und mit rejectAll: false bleibt alles, wie es ist", () => {
    const { set, rainer } = seed(3);
    setCandidateSetOutcome(db, rainer.actor, set.id, { kind: "none" });
    setCandidateSetOutcome(db, rainer.actor, set.id, { kind: "none", rejectAll: false });
    expect(marks(set.id)).toEqual(["none", "none", "none"]);
  });

  test("ein übernommener Kandidat bleibt unberührt: Er ist entschieden, nicht offen", () => {
    const { set, rainer } = seed(3);
    const second = listCandidates(db, set.id).items.find((c) => c.number === 2);
    promoteCandidates(db, set.id, {
      ids: [second?.id ?? ""],
      target: { kind: "new-asset", name: "Anker" },
    });
    setCandidateSetOutcome(db, rainer.actor, set.id, { kind: "refine", rejectAll: true });
    expect(marks(set.id)).toEqual(["rejected", "none", "rejected"]);
    expect(getCandidateSet(db, set.id).counts).toMatchObject({ none: 1, rejected: 2, promoted: 1 });
  });

  test("mit dem Admin-Token (ohne Benutzer) ist `markedBy` leer", () => {
    const { set } = seed(2);
    setCandidateSetOutcome(db, { userId: null }, set.id, { kind: "none", rejectAll: true });
    const items = listCandidates(db, set.id).items;
    expect(items.map((c) => [c.mark, c.markedBy])).toEqual([
      ["rejected", null],
      ["rejected", null],
    ]);
    expect(items.every((c) => c.markedAt !== null)).toBe(true);
  });

  test("scheitert die Entscheidung, bleiben auch die Markierungen, wie sie waren (Fehler beim Speichern des Ausgangs)", () => {
    const { set, rainer } = seed(4);
    mark(rainer.id, set.id, [2], "favorite");
    db.$client.exec(`
      CREATE TRIGGER fail_outcome BEFORE UPDATE OF set_outcome ON assets
      BEGIN SELECT RAISE(ABORT, 'boom'); END`);

    expect(() =>
      setCandidateSetOutcome(db, rainer.actor, set.id, { kind: "none", rejectAll: true }),
    ).toThrow(/boom/);
    expect(marks(set.id)).toEqual(["none", "favorite", "none", "none"]);
    expect(getCandidateSet(db, set.id).outcome).toBeNull();
  });

  test("scheitert das Verwerfen, bleibt auch ein früherer Ausgang, wie er war (Fehler beim Markieren)", () => {
    const { set, rainer, anna } = seed(4);
    setCandidateSetOutcome(db, anna.actor, set.id, { kind: "refine", note: "alt" });
    const earlier = getCandidateSet(db, set.id).outcome;
    db.$client.exec(`
      CREATE TRIGGER fail_mark BEFORE UPDATE OF mark ON candidates
      BEGIN SELECT RAISE(ABORT, 'boom'); END`);

    expect(() =>
      setCandidateSetOutcome(db, rainer.actor, set.id, { kind: "none", rejectAll: true }),
    ).toThrow(/boom/);
    expect(marks(set.id)).toEqual(["none", "none", "none", "none"]);
    expect(getCandidateSet(db, set.id).outcome).toEqual(earlier);
  });

  test("ein ungültiger Wert oder ein archiviertes Set verwirft nichts", () => {
    const { set, rainer } = seed(2);
    expect(() =>
      setCandidateSetOutcome(db, rainer.actor, set.id, {
        kind: "none",
        reasons: ["bunt" as never],
        rejectAll: true,
      }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    setAssetArchived(db, set.id, true);
    expect(() =>
      setCandidateSetOutcome(db, rainer.actor, set.id, { kind: "none", rejectAll: true }),
    ).toThrow(expect.objectContaining({ code: "conflict", reason: "set_archived" }));
    expect(marks(set.id)).toEqual(["none", "none"]);
  });
});

describe("Herkunftskette: provenance.derivedFrom", () => {
  /** Ein weiteres Set im Projekt, mit `n` Kandidaten und eventuell einer Herkunft. */
  function run(project: string, name: string, n: number, provenance?: Record<string, unknown>) {
    const created = createCandidateSet(db, { project, name, provenance });
    const inputs = Array.from({ length: n }, (_, k) => {
      registerBlob(db, { sha256: sha(100 + k), size: 100, mime: "image/png" });
      return { files: [{ path: `x_${k}.png`, sha256: sha(100 + k), role: "main" as const }] };
    });
    if (n > 0) addCandidates(db, created.id, inputs);
    return created;
  }

  test("wird geprüft und mit der aufgelösten Set-ID abgelegt; die Antwort liefert die Kette mit Name", () => {
    const { project, set } = seed(3);
    const next = createCandidateSet(db, {
      project: project.id,
      name: "Anker-Lauf 2",
      provenance: {
        tool: "comfyui",
        derivedFrom: [
          { ref: "space-boys/anker-lauf", number: 3 },
          { ref: "space-boys/anker-lauf", number: 1 },
        ],
      },
    });
    // Abgelegt: die übrige Herkunft bleibt, jeder Verweis trägt dazu die ID des Sets (die Ref ändert sich, die ID nicht).
    expect(next.sharedProvenance).toEqual({
      tool: "comfyui",
      derivedFrom: [
        { ref: "space-boys/anker-lauf", number: 3, set: set.id },
        { ref: "space-boys/anker-lauf", number: 1, set: set.id },
      ],
    });
    expect(next.derivedFrom).toEqual([
      {
        assetId: set.id,
        ref: "space-boys/anker-lauf",
        projectSlug: "space-boys",
        slug: "anker-lauf",
        name: "Anker-Lauf",
        number: 3,
      },
      {
        assetId: set.id,
        ref: "space-boys/anker-lauf",
        projectSlug: "space-boys",
        slug: "anker-lauf",
        name: "Anker-Lauf",
        number: 1,
      },
    ]);
    expect(getCandidateSet(db, next.id).derivedFrom).toEqual(next.derivedFrom);
    // Jeder Kandidat des Folge-Sets trägt sie mit, wie die übrige gemeinsame Herkunft.
    registerBlob(db, { sha256: sha(900), size: 1, mime: "image/png" });
    const [candidate] = addCandidates(db, next.id, [
      { files: [{ path: "a.png", sha256: sha(900), role: "main" }] },
    ]);
    expect(candidate?.provenance.derivedFrom).toEqual(next.sharedProvenance?.derivedFrom);
  });

  test("ohne derivedFrom: keine Kette und die Herkunft bleibt, wie sie war; eine leere Liste ist erlaubt", () => {
    const { project } = seed(1);
    const plain = createCandidateSet(db, {
      project: project.id,
      name: "Plain",
      provenance: { tool: "comfyui" },
    });
    expect(plain.sharedProvenance).toEqual({ tool: "comfyui" });
    expect(plain.derivedFrom).toEqual([]);
    const empty = createCandidateSet(db, {
      project: project.id,
      name: "Leer",
      provenance: { derivedFrom: [] },
    });
    expect([empty.sharedProvenance, empty.derivedFrom]).toEqual([{ derivedFrom: [] }, []]);
    expect(createCandidateSet(db, { project: project.id, name: "Ohne" }).sharedProvenance).toEqual(
      {},
    );
  });

  test("doppelte Verweise zählen einmal; fremde Schlüssel und eine mitgeschickte ID zählen nicht", () => {
    const { project, set } = seed(3);
    const other = run(project.id, "Anderer Lauf", 2);
    const next = createCandidateSet(db, {
      project: project.id,
      name: "Folge",
      provenance: {
        derivedFrom: [
          { ref: "space-boys/anker-lauf", number: 2, note: "dieser", set: other.id },
          { ref: "space-boys/anker-lauf", number: 2 },
          { ref: "space-boys/anderer-lauf", number: 1 },
        ],
      },
    });
    expect(next.sharedProvenance?.derivedFrom).toEqual([
      { ref: "space-boys/anker-lauf", number: 2, set: set.id },
      { ref: "space-boys/anderer-lauf", number: 1, set: other.id },
    ]);
  });

  test("Kette über zwei Stufen: Lauf 1 → Kandidat 2 → Lauf 2 → Kandidat 1 → Lauf 3", () => {
    const { project, set: first } = seed(3);
    const second = run(project.id, "Lauf 2", 2, {
      derivedFrom: [{ ref: "space-boys/anker-lauf", number: 2 }],
    });
    const third = run(project.id, "Lauf 3", 1, {
      derivedFrom: [{ ref: "space-boys/lauf-2", number: 1 }],
    });
    const chain = (id: string) =>
      getCandidateSet(db, id).derivedFrom.map((d) => [d.name, d.ref, d.number]);
    expect(chain(first.id)).toEqual([]);
    expect(chain(second.id)).toEqual([["Anker-Lauf", "space-boys/anker-lauf", 2]]);
    expect(chain(third.id)).toEqual([["Lauf 2", "space-boys/lauf-2", 1]]);
    // Auch die Liste kennt sie.
    expect(
      listCandidateSets(db, { project: "space-boys" }).items.map((s) => [
        s.name,
        s.derivedFrom.length,
      ]),
    ).toEqual([
      ["Lauf 3", 1],
      ["Lauf 2", 1],
      ["Anker-Lauf", 0],
    ]);
  });

  test("ein umbenanntes Set bleibt in der Kette, mit seiner heutigen Ref und seinem Namen", () => {
    const { project, set } = seed(2);
    const next = run(project.id, "Folge", 1, {
      derivedFrom: [{ ref: "space-boys/anker-lauf", number: 1 }],
    });
    updateAsset(db, set.id, { slug: "erster-lauf", name: "Erster Lauf" });
    expect(getCandidateSet(db, next.id).derivedFrom[0]).toMatchObject({
      assetId: set.id,
      ref: "space-boys/erster-lauf",
      name: "Erster Lauf",
      number: 1,
    });
  });

  test("ein Vorgänger in einem anderen Projekt (ein Set wurde verschoben) bleibt verborgen, bis beide wieder zusammen sind", () => {
    const { project, set } = seed(2);
    const next = run(project.id, "Folge", 1, {
      derivedFrom: [{ ref: "space-boys/anker-lauf", number: 1 }],
    });
    const elsewhere = createProject(db, { name: "Woanders" });
    const chain = (id: string) => getCandidateSet(db, id).derivedFrom.map((d) => d.ref);

    // Das Projekt ist die Grenze der Rechte: Name und Link eines Sets aus einem anderen Projekt nennt die Antwort nie.
    moveAsset(db, set.id, elsewhere.id);
    expect(chain(next.id)).toEqual([]);
    expect(
      listCandidateSets(db, { project: "space-boys" }).items.flatMap((s) => s.derivedFrom),
    ).toEqual([]);

    // Wer beide verschiebt, behält die Kette, mit den Refs von heute.
    moveAsset(db, next.id, elsewhere.id);
    expect(chain(next.id)).toEqual(["woanders/anker-lauf"]);
  });

  test("ein Set mit freiem `derivedFrom` aus der Zeit davor macht nichts kaputt: keine Kette", () => {
    const { set } = seed(1);
    for (const old of ['"vom alten lauf"', '[1, "x", null]', '[{"ref":"a/b","number":1}]']) {
      db.$client
        .prepare("UPDATE assets SET shared_provenance = ? WHERE id = ?")
        .run(`{"derivedFrom":${old}}`, set.id);
      expect(getCandidateSet(db, set.id).derivedFrom, old).toEqual([]);
    }
  });

  describe("Fehler: 422, ohne dass ein Set entsteht", () => {
    const create = (project: string, derivedFrom: unknown) =>
      createCandidateSet(db, { project, name: "Folge", provenance: { derivedFrom } });
    const invalid = (message: RegExp) =>
      expect.objectContaining({ code: "invalid", message: expect.stringMatching(message) });
    const names = (project: string) => listCandidateSets(db, { project }).items.map((s) => s.name);

    test("kein Set, ein normales Asset, ein Set in einem anderen Projekt und ein unbekanntes Set: dieselbe Meldung", () => {
      const { project } = seed(2);
      createAsset(db, { project: project.id, name: "Anker" });
      const other = createProject(db, { name: "Geheim" });
      run(other.id, "Tresor-Lauf", 1);
      for (const ref of [
        "space-boys/anker",
        "geheim/tresor-lauf",
        "space-boys/gibt-es-nicht",
        "unsinn",
      ]) {
        expect(() => create(project.id, [{ ref, number: 1 }]), ref).toThrow(
          invalid(new RegExp(`„${ref}“.*kein Kandidaten-Set in diesem Projekt`)),
        );
      }
      expect(names(project.id)).toEqual(["Anker-Lauf"]);
    });

    test("ein Kandidat, den das Set nicht hat: die Meldung nennt die gültigen Nummern", () => {
      const { project } = seed(3);
      run(project.id, "Leer", 0);
      expect(() => create(project.id, [{ ref: "space-boys/anker-lauf", number: 4 }])).toThrow(
        invalid(/„space-boys\/anker-lauf“ hat keinen Kandidaten 4; vorhanden sind 1 bis 3/),
      );
      expect(() => create(project.id, [{ ref: "space-boys/leer", number: 1 }])).toThrow(
        invalid(/„space-boys\/leer“ hat noch keine Kandidaten/),
      );
      // Ein gültiger Verweis rettet einen ungültigen nicht: alle oder keiner.
      expect(() =>
        create(project.id, [
          { ref: "space-boys/anker-lauf", number: 1 },
          { ref: "space-boys/anker-lauf", number: 99 },
        ]),
      ).toThrow(invalid(/vorhanden sind 1 bis 3/));
      expect(names(project.id)).toEqual(["Leer", "Anker-Lauf"]);
    });

    test("eine falsche Form: keine Liste, kein Objekt, keine Ref, keine ganze Nummer ab 1, zu viele", () => {
      const { project } = seed(1);
      const ok = { ref: "space-boys/anker-lauf", number: 1 };
      for (const bad of [
        "space-boys/anker-lauf#1",
        { ref: ok.ref, number: 1 },
        [null],
        ["space-boys/anker-lauf"],
        [{ number: 1 }],
        [{ ref: "", number: 1 }],
        [{ ref: ok.ref }],
        [{ ref: ok.ref, number: 0 }],
        [{ ref: ok.ref, number: -1 }],
        [{ ref: ok.ref, number: 1.5 }],
        [{ ref: ok.ref, number: "1" }],
        Array.from({ length: DERIVED_FROM_MAX + 1 }, () => ok),
      ]) {
        expect(() => create(project.id, bad), JSON.stringify(bad).slice(0, 60)).toThrow(
          invalid(/provenance\.derivedFrom: erwartet/),
        );
      }
      expect(names(project.id)).toEqual(["Anker-Lauf"]);
    });

    test("das Projekt des neuen Sets muss es geben: not_found wie bisher", () => {
      expect(() => create("gibt-es-nicht", [])).toThrow(
        expect.objectContaining({ code: "not_found" }),
      );
    });
  });
});

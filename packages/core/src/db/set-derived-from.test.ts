// Herkunftskette eines Kandidaten-Sets (ADR 0014, 0020): `provenance.derivedFrom` nennt die Kandidaten, aus denen ein Set
// hervorging.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman } from "../../test/humans.ts";
import { DERIVED_FROM_MAX } from "../index.ts";
import {
  addCandidates,
  createAgent,
  createAsset,
  createCandidateSet,
  createProject,
  type Db,
  getCandidateSet,
  listCandidateSets,
  moveAsset,
  openDb,
  registerBlob,
  updateAsset,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-set-derived-from-")), "data"));
});

const sha = (i: number) => i.toString(16).padStart(64, "0");

/** Projekt Space Boys, der Agent `comfy-bot`, die Menschen Rainer und Anna, ein Set „Anker-Lauf“ mit `n` Kandidaten des Agenten. */
function seed(n = 5) {
  const project = createProject(db, { name: "Space Boys" });
  const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
  const rainer = addHuman(db, "rainer");
  const anna = addHuman(db, "anna");
  const set = createCandidateSet(db, { project: project.id, name: "Anker-Lauf" });
  const inputs = Array.from({ length: n }, (_, k) => {
    registerBlob(db, { sha256: sha(k + 1), size: 100, mime: "image/png" });
    return { files: [{ path: `anker_${k + 1}.png`, sha256: sha(k + 1), role: "main" as const }] };
  });
  addCandidates(db, set.id, inputs, bot.id);
  return { project, bot, rainer, anna, set };
}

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

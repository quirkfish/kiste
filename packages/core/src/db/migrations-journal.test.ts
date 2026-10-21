// Prüft das Journal der Migrationen (`drizzle/meta/_journal.json`) am echten Verzeichnis und mit gebauten Journalen, je
// ein Fall pro Fehler. Das ist der einzige Test dieser Art: Migrations-Issues schreiben nur ihren eigenen
// `<name>-migration.test.ts`. Die Prüfungen stehen in `test/journal.ts`; der CI-Schritt „Journal gegen die Basis“
// (`test/check-journal-base.ts`) benutzt `prefixProblems`.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { type JournalEntry, journalProblems, prefixProblems } from "../../test/journal.ts";

const drizzleDir = fileURLToPath(new URL("../../drizzle", import.meta.url));

const entry = (idx: number, name = "m", when = 1000 + idx): JournalEntry => ({
  idx,
  tag: `${String(idx).padStart(4, "0")}_${name}`,
  when,
});
/** Die Dateien, die zu den Einträgen gehören. */
const filesOf = (entries: JournalEntry[]) =>
  entries.flatMap((e) => [`${e.tag}.sql`, `meta/${String(e.idx).padStart(4, "0")}_snapshot.json`]);
const valid = [entry(0, "init"), entry(1, "settings"), entry(2, "jobs")];

test("das Journal im Verzeichnis ist in Ordnung", () => {
  const { entries } = JSON.parse(readFileSync(`${drizzleDir}/meta/_journal.json`, "utf8")) as {
    entries: JournalEntry[];
  };
  const files = readdirSync(drizzleDir, { recursive: true, encoding: "utf8" }).map((f) =>
    f.replaceAll("\\", "/"),
  );
  expect(journalProblems(entries, files)).toEqual([]);
});

describe("journalProblems", () => {
  const problems = (entries: JournalEntry[], files = filesOf(entries)) =>
    journalProblems(entries, files);

  test("ein gültiges Journal hat keine Fehler", () => {
    expect(problems(valid)).toEqual([]);
  });

  test("doppelter idx", () => {
    expect(problems([...valid, { ...entry(2, "again"), when: 5000 }])).toEqual([
      expect.stringContaining("0002_again: idx 2 kommt doppelt vor"),
    ]);
  });

  test("Lücke im idx", () => {
    expect(problems([entry(0), entry(1), entry(3)])).toEqual([
      expect.stringContaining("an Position 2 muss er 2 sein"),
    ]);
  });

  test("gleiches when wie der Vorgänger", () => {
    expect(problems([entry(0), entry(1, "m", 1000)])).toEqual([
      expect.stringContaining("0001_m: when 1000 ist nicht größer als 1000 (0000_m)"),
    ]);
  });

  test("kleineres when als der Vorgänger", () => {
    expect(problems([entry(0), entry(1), entry(2, "m", 900)])).toEqual([
      expect.stringContaining("0002_m: when 900 ist nicht größer als 1001 (0001_m)"),
    ]);
  });

  test("Tag mit falscher Nummer", () => {
    expect(problems([entry(0), { ...entry(1), tag: "0007_m" }])).toEqual([
      expect.stringContaining("0007_m: der Tag muss mit 0001_ beginnen"),
    ]);
  });

  test("fehlende SQL-Datei", () => {
    const files = filesOf(valid).filter((f) => f !== "0001_settings.sql");
    expect(problems(valid, files)).toEqual([
      expect.stringContaining("0001_settings: 0001_settings.sql fehlt"),
    ]);
  });

  test("fehlender Snapshot", () => {
    const files = filesOf(valid).filter((f) => f !== "meta/0002_snapshot.json");
    expect(problems(valid, files)).toEqual([
      expect.stringContaining("0002_jobs: meta/0002_snapshot.json fehlt"),
    ]);
  });

  test("SQL-Datei ohne Eintrag", () => {
    expect(problems(valid, [...filesOf(valid), "0003_forgotten.sql"])).toEqual([
      "0003_forgotten.sql hat keinen Eintrag im Journal",
    ]);
  });

  test("Snapshot ohne Eintrag", () => {
    expect(problems(valid, [...filesOf(valid), "meta/0003_snapshot.json"])).toEqual([
      "meta/0003_snapshot.json hat keinen Eintrag im Journal",
    ]);
  });

  test("andere Dateien im Verzeichnis stören nicht", () => {
    expect(problems(valid, [...filesOf(valid), "meta/_journal.json", "meta"])).toEqual([]);
  });
});

describe("prefixProblems", () => {
  const e0 = entry(0, "init");
  const e1 = entry(1, "settings");
  const e2 = entry(2, "jobs");
  const base = [e0, e1, e2];
  const rebase = "rebasen und die eigene Migration neu erzeugen";

  test("ein PR ohne Migration ist grün, auch wenn main inzwischen weitergelaufen ist", () => {
    expect(prefixProblems(base, base)).toEqual([]);
    // Die Basis ist die des PR-Ereignisses, der Checkout enthält schon neuere Einträge von main.
    expect(prefixProblems(base, [...base, entry(3, "newer")])).toEqual([]);
  });

  test("genau eine neue Migration am Ende ist grün", () => {
    expect(prefixProblems(base, [...base, entry(3, "mine")])).toEqual([]);
  });

  test("eine leere Basis ist grün", () => {
    expect(prefixProblems([], base)).toEqual([]);
  });

  test("geändertes when eines Alt-Eintrags", () => {
    const head = [e0, { ...e1, when: 5 }, e2];
    expect(prefixProblems(base, head)).toEqual([
      expect.stringContaining(
        "Position 1 weicht von der Basis ab: Basis idx 1, 0001_settings, when 1001, PR idx 1, 0001_settings, when 5",
      ),
    ]);
    expect(prefixProblems(base, head)[0]).toContain(rebase);
  });

  test("geänderter Tag eines Alt-Eintrags", () => {
    const head = [e0, e1, { ...e2, tag: "0002_renamed" }];
    expect(prefixProblems(base, head)).toEqual([
      expect.stringContaining("Position 2 weicht von der Basis ab"),
    ]);
  });

  test("entfernter Alt-Eintrag in der Mitte", () => {
    expect(prefixProblems(base, [e0, e2])).toEqual([expect.stringContaining("Position 1 weicht")]);
  });

  test("entfernter letzter Alt-Eintrag", () => {
    expect(prefixProblems(base, base.slice(0, 2))).toEqual([
      expect.stringContaining(
        "Position 2 weicht von der Basis ab: Basis idx 2, 0002_jobs, when 1002, PR fehlt",
      ),
    ]);
  });

  test("umsortierte Alt-Einträge", () => {
    expect(prefixProblems(base, [e0, e2, e1])).toEqual([
      expect.stringContaining("Position 1 weicht"),
    ]);
  });

  test("eine neue Migration vor einem Alt-Eintrag", () => {
    expect(prefixProblems(base, [e0, entry(1, "mine", 1500), e1, e2])).toEqual([
      expect.stringContaining("Position 1 weicht"),
    ]);
  });
});

// Checks the migration journal (`drizzle/meta/_journal.json`) on the real directory and with built journals, one case
// per error. This is the only test of its kind: a new migration only adds its own `<name>-migration.test.ts`. The checks
// are in `test/journal.ts`; the CI step "journal against the base" (`test/check-journal-base.ts`) uses `prefixProblems`.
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
/** The files that belong to the entries. */
const filesOf = (entries: JournalEntry[]) =>
  entries.flatMap((e) => [`${e.tag}.sql`, `meta/${String(e.idx).padStart(4, "0")}_snapshot.json`]);
const valid = [entry(0, "init"), entry(1, "settings"), entry(2, "jobs")];

test("the journal in the directory is fine", () => {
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

  test("a valid journal has no errors", () => {
    expect(problems(valid)).toEqual([]);
  });

  test("duplicate idx", () => {
    expect(problems([...valid, { ...entry(2, "again"), when: 5000 }])).toEqual([
      expect.stringContaining("0002_again: idx 2 occurs twice"),
    ]);
  });

  test("gap in idx", () => {
    expect(problems([entry(0), entry(1), entry(3)])).toEqual([
      expect.stringContaining("at position 2 it must be 2"),
    ]);
  });

  test("same when as the predecessor", () => {
    expect(problems([entry(0), entry(1, "m", 1000)])).toEqual([
      expect.stringContaining("0001_m: when 1000 is not greater than 1000 (0000_m)"),
    ]);
  });

  test("smaller when than the predecessor", () => {
    expect(problems([entry(0), entry(1), entry(2, "m", 900)])).toEqual([
      expect.stringContaining("0002_m: when 900 is not greater than 1001 (0001_m)"),
    ]);
  });

  test("tag with the wrong number", () => {
    expect(problems([entry(0), { ...entry(1), tag: "0007_m" }])).toEqual([
      expect.stringContaining("0007_m: the tag must start with 0001_"),
    ]);
  });

  test("missing SQL file", () => {
    const files = filesOf(valid).filter((f) => f !== "0001_settings.sql");
    expect(problems(valid, files)).toEqual([
      expect.stringContaining("0001_settings: 0001_settings.sql is missing"),
    ]);
  });

  test("missing snapshot", () => {
    const files = filesOf(valid).filter((f) => f !== "meta/0002_snapshot.json");
    expect(problems(valid, files)).toEqual([
      expect.stringContaining("0002_jobs: meta/0002_snapshot.json is missing"),
    ]);
  });

  test("SQL file without an entry", () => {
    expect(problems(valid, [...filesOf(valid), "0003_forgotten.sql"])).toEqual([
      "0003_forgotten.sql has no entry in the journal",
    ]);
  });

  test("snapshot without an entry", () => {
    expect(problems(valid, [...filesOf(valid), "meta/0003_snapshot.json"])).toEqual([
      "meta/0003_snapshot.json has no entry in the journal",
    ]);
  });

  test("other files in the directory do not matter", () => {
    expect(problems(valid, [...filesOf(valid), "meta/_journal.json", "meta"])).toEqual([]);
  });
});

describe("prefixProblems", () => {
  const e0 = entry(0, "init");
  const e1 = entry(1, "settings");
  const e2 = entry(2, "jobs");
  const base = [e0, e1, e2];
  const rebase = "rebase and regenerate your own migration";

  test("a PR without a migration is green, even if main has moved on in the meantime", () => {
    expect(prefixProblems(base, base)).toEqual([]);
    // The base is that of the PR event; the checkout already contains newer entries from main.
    expect(prefixProblems(base, [...base, entry(3, "newer")])).toEqual([]);
  });

  test("exactly one new migration at the end is green", () => {
    expect(prefixProblems(base, [...base, entry(3, "mine")])).toEqual([]);
  });

  test("an empty base is green", () => {
    expect(prefixProblems([], base)).toEqual([]);
  });

  test("changed when of an old entry", () => {
    const head = [e0, { ...e1, when: 5 }, e2];
    expect(prefixProblems(base, head)).toEqual([
      expect.stringContaining(
        "position 1 differs from the base: base idx 1, 0001_settings, when 1001, PR idx 1, 0001_settings, when 5",
      ),
    ]);
    expect(prefixProblems(base, head)[0]).toContain(rebase);
  });

  test("changed tag of an old entry", () => {
    const head = [e0, e1, { ...e2, tag: "0002_renamed" }];
    expect(prefixProblems(base, head)).toEqual([
      expect.stringContaining("position 2 differs from the base"),
    ]);
  });

  test("removed old entry in the middle", () => {
    expect(prefixProblems(base, [e0, e2])).toEqual([expect.stringContaining("position 1 differs")]);
  });

  test("removed last old entry", () => {
    expect(prefixProblems(base, base.slice(0, 2))).toEqual([
      expect.stringContaining(
        "position 2 differs from the base: base idx 2, 0002_jobs, when 1002, PR missing",
      ),
    ]);
  });

  test("reordered old entries", () => {
    expect(prefixProblems(base, [e0, e2, e1])).toEqual([
      expect.stringContaining("position 1 differs"),
    ]);
  });

  test("a new migration before an old entry", () => {
    expect(prefixProblems(base, [e0, entry(1, "mine", 1500), e1, e2])).toEqual([
      expect.stringContaining("position 1 differs"),
    ]);
  });
});

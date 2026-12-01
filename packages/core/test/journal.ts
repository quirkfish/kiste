// Checks for the migration journal (`drizzle/meta/_journal.json`), pure and without file access. Used by the test
// `migrations-journal.test.ts` and by the CI script `check-journal-base.ts`. The migrator applies a migration only if
// its `when` is greater than that of the last applied one; a misplaced or later modified entry is therefore silently
// skipped on existing databases.

export interface JournalEntry {
  idx: number;
  tag: string;
  when: number;
}

const pad = (idx: number) => String(idx).padStart(4, "0");

/**
 * Problems in the journal and the directory. `files` are the paths relative to `drizzle/`, such as `0000_init.sql` and
 * `meta/0000_snapshot.json`.
 */
export function journalProblems(entries: JournalEntry[], files: string[]): string[] {
  const problems: string[] = [];
  const present = new Set(files);
  const expected = new Set<string>();
  const seen = new Set<number>();
  entries.forEach(({ idx, tag, when }, position) => {
    if (seen.has(idx)) problems.push(`${tag}: idx ${idx} occurs twice`);
    else if (idx !== position) {
      problems.push(
        `${tag}: idx is ${idx}, at position ${position} it must be ${position} (gapless from 0)`,
      );
    }
    seen.add(idx);
    const previous = entries[position - 1];
    if (previous && when <= previous.when) {
      problems.push(
        `${tag}: when ${when} is not greater than ${previous.when} (${previous.tag}); the migrator skips it on existing databases`,
      );
    }
    if (!tag.startsWith(`${pad(idx)}_`))
      problems.push(`${tag}: the tag must start with ${pad(idx)}_`);
    for (const file of [`${tag}.sql`, `meta/${pad(idx)}_snapshot.json`]) {
      expected.add(file);
      if (!present.has(file)) problems.push(`${tag}: ${file} is missing`);
    }
  });
  for (const file of files) {
    if (expected.has(file)) continue;
    if (/^[^/]+\.sql$/.test(file) || /^meta\/[^/]+_snapshot\.json$/.test(file)) {
      problems.push(`${file} has no entry in the journal`);
    }
  }
  return problems;
}

/**
 * The base's entries must be an unchanged prefix of the PR's entries (`idx`, `tag`, `when`); new migrations at the end
 * are allowed. Returns at most the message for the first differing entry.
 */
export function prefixProblems(base: JournalEntry[], head: JournalEntry[]): string[] {
  const show = (e: JournalEntry | undefined) =>
    e ? `idx ${e.idx}, ${e.tag}, when ${e.when}` : "missing";
  for (const [position, b] of base.entries()) {
    const h = head[position];
    if (h && h.idx === b.idx && h.tag === b.tag && h.when === b.when) continue;
    return [
      `Entry at position ${position} differs from the base: base ${show(b)}, PR ${show(h)}. ` +
        "An old migration was changed or the PR is not rebased on `main`: rebase and regenerate your own migration",
    ];
  }
  return [];
}

// Prüfungen für das Migrations-Journal (`drizzle/meta/_journal.json`), rein und ohne Dateizugriff. Benutzt vom Test
// `migrations-journal.test.ts` und vom CI-Skript `check-journal-base.ts`. Der Migrator wendet eine Migration nur an, wenn
// ihr `when` größer ist als das der zuletzt angewandten; ein falsch einsortierter oder nachträglich geänderter Eintrag
// wird auf bestehenden Datenbanken daher stillschweigend übersprungen.

export interface JournalEntry {
  idx: number;
  tag: string;
  when: number;
}

const pad = (idx: number) => String(idx).padStart(4, "0");

/**
 * Fehler im Journal und im Verzeichnis. `files` sind die Pfade relativ zu `drizzle/`, etwa `0000_init.sql` und
 * `meta/0000_snapshot.json`.
 */
export function journalProblems(entries: JournalEntry[], files: string[]): string[] {
  const problems: string[] = [];
  const present = new Set(files);
  const expected = new Set<string>();
  const seen = new Set<number>();
  entries.forEach(({ idx, tag, when }, position) => {
    if (seen.has(idx)) problems.push(`${tag}: idx ${idx} kommt doppelt vor`);
    else if (idx !== position) {
      problems.push(
        `${tag}: idx ist ${idx}, an Position ${position} muss er ${position} sein (lückenlos ab 0)`,
      );
    }
    seen.add(idx);
    const previous = entries[position - 1];
    if (previous && when <= previous.when) {
      problems.push(
        `${tag}: when ${when} ist nicht größer als ${previous.when} (${previous.tag}); der Migrator überspringt sie auf bestehenden Datenbanken`,
      );
    }
    if (!tag.startsWith(`${pad(idx)}_`))
      problems.push(`${tag}: der Tag muss mit ${pad(idx)}_ beginnen`);
    for (const file of [`${tag}.sql`, `meta/${pad(idx)}_snapshot.json`]) {
      expected.add(file);
      if (!present.has(file)) problems.push(`${tag}: ${file} fehlt`);
    }
  });
  for (const file of files) {
    if (expected.has(file)) continue;
    if (/^[^/]+\.sql$/.test(file) || /^meta\/[^/]+_snapshot\.json$/.test(file)) {
      problems.push(`${file} hat keinen Eintrag im Journal`);
    }
  }
  return problems;
}

/**
 * Die Einträge der Basis müssen ein unveränderter Präfix der Einträge des PR sein (`idx`, `tag`, `when`); neue
 * Migrationen am Ende sind erlaubt. Liefert höchstens die Meldung zum ersten abweichenden Eintrag.
 */
export function prefixProblems(base: JournalEntry[], head: JournalEntry[]): string[] {
  const show = (e: JournalEntry | undefined) =>
    e ? `idx ${e.idx}, ${e.tag}, when ${e.when}` : "fehlt";
  for (const [position, b] of base.entries()) {
    const h = head[position];
    if (h && h.idx === b.idx && h.tag === b.tag && h.when === b.when) continue;
    return [
      `Eintrag an Position ${position} weicht von der Basis ab: Basis ${show(b)}, PR ${show(h)}. ` +
        "Alt-Migration geändert oder PR nicht auf `main` rebased: rebasen und die eigene Migration neu erzeugen",
    ];
  }
  return [];
}

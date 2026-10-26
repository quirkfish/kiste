// Ein eigener Ordner für die temporären Dateien jedes Testlaufs. Viele Tests legen ihre Datenverzeichnisse mit
// `mkdtempSync(join(tmpdir(), "kiste-…-"))` an und löschen sie nicht; bis Oktober 2026 sammelten sich so ~155 GB in
// %TEMP%. Statt jede Stelle einzeln aufzuräumen (unter Windows scheitert das, solange SQLite oder ein Server die Dateien
// offen hält), lenkt dieses Setup `tmpdir()` für den ganzen Lauf in einen eigenen Ordner um, auch in den Workern und
// deren Kindprozessen, und löscht ihn am Ende. Den Ordner eines abgebrochenen Laufs (Strg+C, Timeout) löscht der nächste.
import { readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RUN_PREFIX = "kiste-vitest-";

/** Lebt der Prozess noch? `EPERM`: Er lebt, gehört aber einem anderen Benutzer. */
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

// Vitest beendet die letzten Worker erst nach dem Teardown; bis dahin hält Windows deren Dateien gesperrt (`EBUSY`).
const removeDir = (dir: string) =>
  rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

export default async function setup() {
  const systemTmp = tmpdir();
  for (const name of readdirSync(systemTmp)) {
    const pid = Number(name.match(/^kiste-vitest-(\d+)-/)?.[1]);
    if (pid && !alive(pid)) await removeDir(join(systemTmp, name)).catch(() => {});
  }
  const before = new Set(readdirSync(systemTmp));
  const runDir = await mkdtemp(join(systemTmp, `${RUN_PREFIX}${process.pid}-`));
  // Vitest gibt `process.env` an die Worker weiter; `tmpdir()` liest TEMP/TMP (Windows) bzw. TMPDIR bei jedem Aufruf.
  for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = runDir;

  return async () => {
    await removeDir(runDir);
    // Was trotzdem in %TEMP% landet, lief an `tmpdir()` vorbei (fester Pfad, Kindprozess ohne TEMP) und bliebe liegen.
    const leaked = readdirSync(systemTmp).filter(
      (name) => name.startsWith("kiste-") && !name.startsWith(RUN_PREFIX) && !before.has(name),
    );
    if (leaked.length > 0) {
      throw new Error(
        `Der Testlauf hat ${leaked.length} Ordner in ${systemTmp} hinterlassen (oder ein paralleler Lauf ohne ` +
          `dieses Setup): ${leaked.slice(0, 5).join(", ")}`,
      );
    }
  };
}

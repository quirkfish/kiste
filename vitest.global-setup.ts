// A dedicated folder for the temporary files of every test run. Many tests create their data directories with
// `mkdtempSync(join(tmpdir(), "kiste-…-"))` and do not delete them, which once piled up ~155 GB in %TEMP%. Instead of
// cleaning up every place individually (on Windows that fails while SQLite or a server keeps the files open), this setup
// redirects `tmpdir()` to a dedicated folder for the whole run, including the workers and their child processes, and
// deletes it at the end. The next run deletes the folder of an aborted run (Ctrl+C, timeout).
import { readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RUN_PREFIX = "kiste-vitest-";

/** Is the process still alive? `EPERM`: it is alive but belongs to another user. */
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

// Vitest only terminates the last workers after teardown; until then Windows keeps their files locked (`EBUSY`).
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
  // Vitest passes `process.env` on to the workers; `tmpdir()` reads TEMP/TMP (Windows) or TMPDIR on every call.
  for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = runDir;

  return async () => {
    await removeDir(runDir);
    // Whatever still lands in %TEMP% bypassed `tmpdir()` (fixed path, child process without TEMP) and would be left behind.
    const leaked = readdirSync(systemTmp).filter(
      (name) => name.startsWith("kiste-") && !name.startsWith(RUN_PREFIX) && !before.has(name),
    );
    if (leaked.length > 0) {
      throw new Error(
        `The test run left ${leaked.length} folders in ${systemTmp} (or a parallel run without ` +
          `this setup): ${leaked.slice(0, 5).join(", ")}`,
      );
    }
  };
}

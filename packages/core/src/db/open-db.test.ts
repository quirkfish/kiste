// Permissions of a new data directory (S-07): only the server's user may read database and files.
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { openDb } from "./index.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Windows has no POSIX modes; CI runs on Linux.
test.skipIf(process.platform === "win32")(
  "a new install creates the data directory with 0700 and the database with 0600",
  () => {
    const root = mkdtempSync(join(tmpdir(), "kiste-open-"));
    dirs.push(root);
    const dataDir = join(root, "data");
    // Without the fix, both follow the umask (typically 0755 and 0644).
    openDb(dataDir).$client.close();
    expect(statSync(dataDir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dataDir, "kiste.db")).mode & 0o777).toBe(0o600);
  },
);

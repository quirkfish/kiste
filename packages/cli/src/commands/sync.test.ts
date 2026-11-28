// „Im Spiel“ (ADR 0023, #335): `kiste init`, `kiste pull` trägt in `kiste.json` ein, `kiste sync` meldet die Liste.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  ASSET,
  json,
  kiste,
  recordingFetch,
  SERVER,
  sha256Of,
  TOKEN,
  tempDir,
  VERSION,
} from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";
const CONTENT = "Anker-Bild";

const before = process.cwd();
let repo: string;
beforeEach(() => {
  repo = tempDir();
  process.chdir(repo);
});
afterEach(() => process.chdir(before));

const manifest = () => JSON.parse(readFileSync(join(repo, "kiste.json"), "utf8"));

/** Server mit `space/anker` Version 2 zum Holen und einer Route für `PUT …/usage`. */
function server() {
  const version = {
    ...VERSION,
    number: 2,
    files: [
      {
        path: "anker.png",
        sha256: sha256Of(CONTENT),
        role: "main",
        size: CONTENT.length,
        mime: "image/png",
      },
    ],
  };
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: () => json(ASSET),
    [`GET ${API}/assets/a1/versions/2`]: () => json(version),
    [`GET ${API}/assets/a1/versions/2/files/anker.png`]: () => new Response(CONTENT),
    [`PUT ${API}/projects/space/usage`]: (r) => {
      const { entries } = JSON.parse(r.body.toString());
      return json({
        added: entries.length,
        removed: 0,
        changed: 0,
        unchanged: 0,
        syncedAt: "2026-11-25T12:00:00.000Z",
      });
    },
  });
}

test("init legt kiste.json an, ein zweites Mal ist ein Fehler", async () => {
  const named = join(tempDir(), "spiel-eins");
  mkdirSync(named);
  process.chdir(named);
  repo = named;
  expect((await kiste(["init"])).code).toBe(0);
  expect(manifest()).toEqual({ version: 1, consumer: "spiel-eins", projects: [], assets: [] });
  const again = await kiste(["init"]);
  expect(again.code).not.toBe(0);
  expect(again.stderr).toContain("already exists");
});

test("pull trägt unter kiste.json ein und ersetzt denselben Pfad; ohne kiste.json bleibt alles wie bisher", async () => {
  const outside = tempDir();
  const plain = await kiste(["pull", "space/anker", "-o", join(outside, "a.png"), "--json"], {
    env,
    fetch: server().fetch,
  });
  expect(JSON.parse(plain.stdout).recorded).toBeNull();

  await kiste(["init"]);
  mkdirSync(join(repo, "assets"));
  const first = await kiste(["pull", "space/anker", "-o", "assets/anker.png"], {
    env,
    fetch: server().fetch,
  });
  expect(first.code, first.stderr).toBe(0);
  expect(first.stdout).toContain("as assets/anker.png");
  await kiste(["pull", "space/anker", "-o", "assets/anker.png", "--force"], {
    env,
    fetch: server().fetch,
  });
  expect(manifest().assets).toEqual([
    { path: "assets/anker.png", ref: "space/anker", version: 2, sha256: sha256Of(CONTENT) },
  ]);
});

test("sync meldet je Projekt, markiert geänderte Dateien und streicht fehlende; leere Projekte bekommen eine leere Liste", async () => {
  await kiste(["init"]);
  writeFileSync(join(repo, "anker.png"), CONTENT);
  writeFileSync(join(repo, "boje.png"), "lokal geändert");
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({
      version: 1,
      projects: ["alt"],
      assets: [
        { path: "anker.png", ref: "space/anker", version: 2, sha256: sha256Of(CONTENT) },
        { path: "boje.png", ref: "space/boje", version: 1, sha256: sha256Of("Original") },
        { path: "weg.png", ref: "space/weg", version: 1, sha256: sha256Of("x") },
      ],
    }),
  );
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () =>
      json({
        added: 2,
        removed: 0,
        changed: 0,
        unchanged: 0,
        syncedAt: "2026-11-25T12:00:00.000Z",
      }),
    [`PUT ${API}/projects/alt/usage`]: () =>
      json({
        added: 0,
        removed: 3,
        changed: 0,
        unchanged: 0,
        syncedAt: "2026-11-25T12:00:00.000Z",
      }),
  });

  const dry = await kiste(["sync", "--dry-run"], { env, fetch });
  expect(dry.code, dry.stderr).toBe(0);
  expect(requests).toHaveLength(0);

  const result = await kiste(["sync"], { env, fetch });
  expect(result.code, result.stderr).toBe(0);
  const bodies = Object.fromEntries(requests.map((r) => [r.path, JSON.parse(r.body.toString())]));
  expect(bodies[`${API}/projects/space/usage`]).toEqual({
    consumer: "default",
    entries: [
      { asset: "anker", version: 2, path: "anker.png", modified: false },
      { asset: "boje", version: 1, path: "boje.png", modified: true },
    ],
  });
  expect(bodies[`${API}/projects/alt/usage`]).toEqual({ consumer: "default", entries: [] });
  expect(result.stdout).toContain("Missing, no longer in the game: weg.png");
  expect(result.stdout).toContain("Modified in the repo: boje.png");
  expect(manifest().assets.map((e: { path: string }) => e.path)).toEqual(["anker.png", "boje.png"]);
  expect(manifest().projects).toEqual(["alt", "space"]);
});

test("sync ohne kiste.json und mit ungültigem Pfad darin bricht ab, ohne zu melden", async () => {
  const { fetch, requests } = recordingFetch({});
  const none = await kiste(["sync"], { env, fetch });
  expect(none.code).not.toBe(0);
  expect(none.stderr).toContain("kiste init");

  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({
      version: 1,
      assets: [{ path: "../x.png", ref: "space/x", version: 1, sha256: "a" }],
    }),
  );
  const bad = await kiste(["sync"], { env, fetch });
  expect(bad.code).not.toBe(0);
  expect(bad.stderr).toContain("not a valid kiste.json");
  expect(requests).toHaveLength(0);
  rmSync(join(repo, "kiste.json"));
});

test("die Suche nach kiste.json endet an der Wurzel des Git-Repos", async () => {
  await kiste(["init"]);
  const inner = join(repo, "spiel");
  mkdirSync(join(inner, ".git"), { recursive: true });
  process.chdir(inner);
  const result = await kiste(["sync", "--dry-run"], { env });
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain("kiste init");
});

const SYNCED = {
  added: 0,
  removed: 0,
  changed: 0,
  unchanged: 0,
  syncedAt: "2026-11-25T12:00:00.000Z",
};

test("init nennt den Verbraucher nach dem Verzeichnis (in die Form des ADR gebracht), --name gibt ihn vor, ein ungültiger Name ist ein Aufruffehler", async () => {
  const dir = join(tempDir(), "Mein Spiel_2!");
  mkdirSync(dir);
  process.chdir(dir);
  expect((await kiste(["init"])).code).toBe(0);
  expect(JSON.parse(readFileSync(join(dir, "kiste.json"), "utf8")).consumer).toBe("mein-spiel-2");

  const named = join(tempDir(), "x");
  mkdirSync(named);
  process.chdir(named);
  const bad = await kiste(["init", "--name", "Mein Spiel"]);
  expect(bad.code).toBe(2);
  expect(() => readFileSync(join(named, "kiste.json"))).toThrow();
  expect((await kiste(["init", "--name", "kritzel"])).code).toBe(0);
  expect(JSON.parse(readFileSync(join(named, "kiste.json"), "utf8")).consumer).toBe("kritzel");

  const odd = join(tempDir(), "___");
  mkdirSync(odd);
  process.chdir(odd);
  await kiste(["init"]);
  expect(JSON.parse(readFileSync(join(odd, "kiste.json"), "utf8")).consumer).toBe("default");
});

test("sync schickt den Namen mit; eine alte Datei ohne Namen meldet default und bleibt ohne Namen", async () => {
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () => json(SYNCED),
  });
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({ version: 1, projects: ["space"], assets: [] }),
  );
  const old = await kiste(["sync", "--json"], { env, fetch });
  expect(old.code, old.stderr).toBe(0);
  expect(JSON.parse(requests[0]?.body.toString() ?? "{}").consumer).toBe("default");
  expect(JSON.parse(old.stdout).consumer).toBe("default");
  expect(manifest()).not.toHaveProperty("consumer");

  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({ version: 1, consumer: "kritzel", projects: ["space"], assets: [] }),
  );
  const dry = await kiste(["sync", "--dry-run"], { env, fetch });
  expect(dry.stdout).toContain("kritzel");
  expect(requests).toHaveLength(1);
  await kiste(["sync"], { env, fetch });
  expect(JSON.parse(requests[1]?.body.toString() ?? "{}").consumer).toBe("kritzel");
  expect(manifest().consumer).toBe("kritzel");
});

test("sync überspringt ein Projekt, das das Token nicht erreicht (404, 403), meldet die übrigen und endet mit Fehlercode", async () => {
  writeFileSync(join(repo, "anker.png"), CONTENT);
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({
      version: 1,
      consumer: "kritzel",
      projects: ["fremd", "gesperrt"],
      assets: [{ path: "anker.png", ref: "space/anker", version: 2, sha256: sha256Of(CONTENT) }],
    }),
  );
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/fremd/usage`]: () =>
      json({ error: { code: "not_found", message: "Projekt" } }, 404),
    [`PUT ${API}/projects/gesperrt/usage`]: () =>
      json({ error: { code: "insufficient_role", message: "Rolle" } }, 403),
    [`PUT ${API}/projects/space/usage`]: () => json({ ...SYNCED, added: 1 }),
  });
  const result = await kiste(["sync", "--json"], { env, fetch });
  expect(result.code).toBe(1);
  expect(requests.map((r) => r.path).sort()).toEqual([
    `${API}/projects/fremd/usage`,
    `${API}/projects/gesperrt/usage`,
    `${API}/projects/space/usage`,
  ]);
  const out = JSON.parse(result.stdout);
  expect(out.consumer).toBe("kritzel");
  expect(out.skipped).toEqual(["fremd", "gesperrt"]);
  expect(Object.keys(out.projects)).toEqual(["space"]);
  // Die übersprungenen Projekte bleiben in der Datei.
  expect(manifest().projects).toEqual(["fremd", "gesperrt", "space"]);

  const human = await kiste(["sync"], { env, fetch });
  expect(human.code).toBe(1);
  expect(human.stdout).toContain("space: 1 in the game");
  expect(human.stderr).toContain("kiste: Skipped fremd");
  expect(human.stderr).toContain("kiste: Skipped gesperrt");
  // Status, Code des Servers und was zu tun ist (#379).
  expect(human.stderr).toContain("HTTP 404 not_found");
  expect(human.stderr).toContain("HTTP 403 insufficient_role");
  expect(human.stderr).toContain("take the project and its entries out of kiste.json");

  // Auch mit --quiet und --json steht je übersprungenem Projekt eine Zeile auf stderr, und der Exit-Code ist 1.
  for (const flag of ["--quiet", "--json"]) {
    const run = await kiste(["sync", flag], { env, fetch });
    expect(run.code).toBe(1);
    expect(run.stderr.trim().split("\n")).toHaveLength(2);
    expect(run.stderr).toContain("Skipped fremd");
    expect(run.stderr).toContain("Skipped gesperrt");
  }
  const quiet = await kiste(["sync", "--quiet"], { env, fetch });
  expect(quiet.stdout).toBe("");
  const asJson = await kiste(["sync", "--json"], { env, fetch });
  expect(JSON.parse(asJson.stdout).skipped).toEqual(["fremd", "gesperrt"]);
});

test("eine Datei ohne Namen: sync und pull sagen einmal je Lauf auf stderr, dass das Repo als default meldet; stdout bleibt gleich (#379)", async () => {
  const { fetch } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () => json(SYNCED),
  });
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({ version: 1, projects: ["space"], assets: [] }),
  );
  for (const flag of [[], ["--json"], ["--quiet"]]) {
    const result = await kiste(["sync", ...flag], { env, fetch });
    expect(result.code, result.stderr).toBe(0);
    const lines = result.stderr.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"default"');
    expect(lines[0]).toContain("overwrite");
    expect(lines[0]).toContain("kiste init --name <repo>");
  }
  expect(JSON.parse((await kiste(["sync", "--json"], { env, fetch })).stdout).consumer).toBe(
    "default",
  );
  mkdirSync(join(repo, "assets"));
  const pulled = await kiste(["pull", "space/anker", "-o", "assets/anker.png"], {
    env,
    fetch: server().fetch,
  });
  expect(pulled.code, pulled.stderr).toBe(0);
  expect(pulled.stderr.trim().split("\n")).toHaveLength(1);
  expect(pulled.stderr).toContain("kiste init --name <repo>");

  // Mit Namen kein Hinweis.
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({ version: 1, consumer: "kritzel", projects: ["space"], assets: [] }),
  );
  expect((await kiste(["sync"], { env, fetch })).stderr).toBe("");
  const named = await kiste(["pull", "space/anker", "-o", "assets/anker.png", "--force"], {
    env,
    fetch: server().fetch,
  });
  expect(named.stderr).toBe("");
});

test("pull lässt das Feld consumer in einer alten Datei weg", async () => {
  writeFileSync(join(repo, "kiste.json"), JSON.stringify({ version: 1, projects: [], assets: [] }));
  mkdirSync(join(repo, "assets"));
  const result = await kiste(["pull", "space/anker", "-o", "assets/anker.png"], {
    env,
    fetch: server().fetch,
  });
  expect(result.code, result.stderr).toBe(0);
  expect(manifest().assets).toHaveLength(1);
  expect(manifest()).not.toHaveProperty("consumer");
});

test("ein ungültiger consumer in kiste.json wird abgelehnt und nennt die Regel", async () => {
  const { fetch, requests } = recordingFetch({});
  for (const consumer of ["Mein Spiel", "", 5, "a".repeat(65)]) {
    writeFileSync(
      join(repo, "kiste.json"),
      JSON.stringify({ version: 1, consumer, projects: [], assets: [] }),
    );
    const result = await kiste(["sync"], { env, fetch });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("1 to 64 characters of a-z, 0-9 and -");
  }
  expect(requests).toHaveLength(0);
});

test("init --name ohne Projekte in der Datei braucht keine Verbindung", async () => {
  writeFileSync(join(repo, "kiste.json"), JSON.stringify({ version: 1, projects: [], assets: [] }));
  const result = await kiste(["init", "--name", "neu"]);
  expect(result.code, result.stderr).toBe(0);
  expect(manifest().consumer).toBe("neu");
});

test("init --name in einer Datei ohne consumer meldet erst unter dem neuen Namen, dann default ab", async () => {
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({ version: 1, projects: ["space"], assets: [] }),
  );
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () => json(SYNCED),
  });
  const result = await kiste(["init", "--name", "neu"], { env, fetch });
  expect(result.code, result.stderr).toBe(0);
  expect(requests.map((r) => JSON.parse(r.body.toString()))).toEqual([
    { consumer: "neu", entries: [] },
    { consumer: "default", entries: [] },
  ]);
  expect(manifest().consumer).toBe("neu");
});

test("init --name: ein Fehler, der nicht 404 oder 403 ist, lässt die Datei unverändert; der Befehl lässt sich wiederholen", async () => {
  const original = JSON.stringify({ version: 1, consumer: "alt", projects: ["space"], assets: [] });
  writeFileSync(join(repo, "kiste.json"), original);
  const failing = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () =>
      json({ error: { code: "internal", message: "kaputt" } }, 500),
  });
  const failed = await kiste(["init", "--name", "neu"], { env, fetch: failing.fetch });
  expect(failed.code).toBe(1);
  expect(readFileSync(join(repo, "kiste.json"), "utf8")).toBe(original);

  const working = recordingFetch({ [`PUT ${API}/projects/space/usage`]: () => json(SYNCED) });
  const again = await kiste(["init", "--name", "neu"], { env, fetch: working.fetch });
  expect(again.code, again.stderr).toBe(0);
  expect(manifest().consumer).toBe("neu");
});

test("init --name in einem Repo mit kiste.json zieht die Liste um und schreibt den neuen Namen", async () => {
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({
      version: 1,
      consumer: "alt",
      projects: ["space", "fremd"],
      assets: [{ path: "anker.png", ref: "space/anker", version: 2, sha256: "a" }],
    }),
  );
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () => json({ ...SYNCED, removed: 2 }),
    [`PUT ${API}/projects/fremd/usage`]: () => json({ error: { code: "not_found" } }, 404),
  });
  // Ohne --name bleibt es beim Fehler.
  expect((await kiste(["init"], { env, fetch })).code).not.toBe(0);
  expect(requests).toHaveLength(0);

  const same = await kiste(["init", "--name", "alt"], { env, fetch });
  expect(same.code, same.stderr).toBe(0);
  expect(requests).toHaveLength(0);

  const renamed = await kiste(["init", "--name", "neu"], { env, fetch });
  // `space` ist umgezogen, `fremd` nicht: Die Datei hat den neuen Namen, der Exit-Code ist 1, stderr nennt das Projekt.
  expect(renamed.code).toBe(1);
  expect(renamed.stderr).toContain("fremd");
  expect(renamed.stderr).toContain("Sign off");
  expect(renamed.stderr).not.toContain("space");
  expect(requests.map((r) => [r.path, JSON.parse(r.body.toString())])).toEqual([
    // anker.png fehlt im Repo: geprüft wie bei kiste sync, also nicht mehr im Spiel.
    [`${API}/projects/space/usage`, { consumer: "neu", entries: [] }],
    [`${API}/projects/space/usage`, { consumer: "alt", entries: [] }],
    [`${API}/projects/fremd/usage`, { consumer: "neu", entries: [] }],
  ]);
  expect(renamed.stdout).toContain("space");
  expect(manifest().consumer).toBe("neu");
});

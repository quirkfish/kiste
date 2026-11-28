// `kiste init` (ADR 0026, #379): der Name kommt vom Repository, nicht vom Verzeichnis; `--name` benennt die nächste
// `kiste.json` um und meldet dabei erst unter dem neuen Namen, dann den alten ab. Echte Git-Repos, kein nachgebautes Git.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { json, kiste, recordingFetch, SERVER, sha256Of, TOKEN, tempDir } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";
const SYNCED = {
  added: 0,
  removed: 0,
  changed: 0,
  unchanged: 0,
  syncedAt: "2026-11-28T12:00:00.000Z",
};

const before = process.cwd();
afterEach(() => process.chdir(before));

/** Git ohne Einfluss des Repos, in dem die Tests laufen (etwa aus einem Hook), und ohne globale Einstellungen. */
function git(cwd: string, ...args: string[]) {
  const { GIT_DIR: _d, GIT_WORK_TREE: _w, GIT_INDEX_FILE: _i, ...rest } = process.env;
  return execFileSync("git", args, {
    cwd,
    env: { ...rest, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    stdio: "pipe",
  }).toString();
}

/** Ein Repo `kritzel` mit einem Commit, ohne `origin`. */
function mainRepo(): { root: string; main: string } {
  const root = tempDir();
  const main = join(root, "kritzel");
  mkdirSync(main);
  git(main, "init", "-q");
  git(
    main,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "a",
  );
  return { root, main };
}

const consumerIn = (dir: string) =>
  JSON.parse(readFileSync(join(dir, "kiste.json"), "utf8")).consumer as string;

async function init(dir: string, ...args: string[]) {
  process.chdir(dir);
  return kiste(["init", ...args]);
}

test("der Name kommt vom Hauptverzeichnis des Repos: gleich im Hauptverzeichnis, in einem Worktree und in einem Klon unter anderem Namen", async () => {
  const { root, main } = mainRepo();
  const worktree = join(root, "kritzel-wt-379-ab12");
  git(main, "worktree", "add", "-q", worktree);
  const clone = join(root, "workspace");
  git(root, "clone", "-q", main, clone);

  const inMain = await init(main);
  expect(inMain.code, inMain.stderr).toBe(0);
  expect(consumerIn(main)).toBe("kritzel");
  // Die Ausgabe nennt den Namen und wie man ihn ändert.
  expect(inMain.stdout).toContain("kritzel");
  expect(inMain.stdout).toContain("kiste init --name");

  expect((await init(worktree)).code).toBe(0);
  expect(consumerIn(worktree)).toBe("kritzel");
  // Der Klon heißt `workspace`; `origin` zeigt auf `…/kritzel`.
  expect((await init(clone)).code).toBe(0);
  expect(consumerIn(clone)).toBe("kritzel");
});

test("der Name kommt aus der Adresse von `origin` (ohne .git), vor dem Verzeichnis, in die Form des ADR gebracht", async () => {
  const { root, main } = mainRepo();
  git(main, "remote", "add", "origin", "git@github.com:gluehwurst/Mond_Spiel.git");
  const worktree = join(root, "wt");
  git(main, "worktree", "add", "-q", worktree);
  expect((await init(main)).code).toBe(0);
  expect(consumerIn(main)).toBe("mond-spiel");
  expect((await init(worktree)).code).toBe(0);
  expect(consumerIn(worktree)).toBe("mond-spiel");

  const https = join(tempDir(), "checkout");
  mkdirSync(https);
  git(https, "init", "-q");
  git(https, "remote", "add", "origin", "https://github.com/gluehwurst/kiste-demo/");
  expect((await init(https)).code).toBe(0);
  expect(consumerIn(https)).toBe("kiste-demo");
});

test("Zugangsdaten in der Adresse von `origin` werden nie zum Namen: ohne Pfad zählt das Verzeichnis des Repos", async () => {
  const { main } = mainRepo();
  git(main, "remote", "add", "origin", "https://bot:s3cr3t@example.org");
  const bare = await init(main);
  expect(bare.code, bare.stderr).toBe(0);
  expect(consumerIn(main)).toBe("kritzel");
  expect(bare.stdout + bare.stderr + readFileSync(join(main, "kiste.json"), "utf8")).not.toContain(
    "s3cr3t",
  );

  const { main: withPath } = mainRepo();
  git(withPath, "remote", "add", "origin", "https://bot:s3cr3t@example.org/me/Spiel.git");
  expect((await init(withPath)).code).toBe(0);
  expect(consumerIn(withPath)).toBe("spiel");
});

test("außerhalb eines Git-Repos der Name des Verzeichnisses; ergibt er keinen Namen, sagt init, dass es als default meldet", async () => {
  const plain = join(tempDir(), "Mein Spiel");
  mkdirSync(plain);
  expect((await init(plain)).code).toBe(0);
  expect(consumerIn(plain)).toBe("mein-spiel");

  const odd = join(tempDir(), "___");
  mkdirSync(odd);
  const result = await init(odd);
  expect(result.code).toBe(0);
  expect(consumerIn(odd)).toBe("default");
  expect(result.stderr).toContain("kiste init --name");
});

test("init in einem Unterverzeichnis eines Repos mit kiste.json legt keine zweite an; --name benennt die vorhandene um", async () => {
  const repo = tempDir();
  mkdirSync(join(repo, ".git"));
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({ version: 1, consumer: "alt", projects: [], assets: [] }),
  );
  const sub = join(repo, "assets");
  mkdirSync(sub);
  const plain = await init(sub);
  expect(plain.code).not.toBe(0);
  expect(plain.stderr).toContain(join(repo, "kiste.json"));
  const renamed = await init(sub, "--name", "neu");
  expect(renamed.code, renamed.stderr).toBe(0);
  expect(consumerIn(repo)).toBe("neu");
  expect(() => readFileSync(join(sub, "kiste.json"))).toThrow();
});

/** Ein Repo mit `kiste.json` unter dem Namen `alt`, Dateien aus `space` (eine fehlt, eine ist geändert) und `fremd`. */
function renameRepo() {
  const repo = tempDir();
  process.chdir(repo);
  writeFileSync(join(repo, "anker.png"), "Anker");
  writeFileSync(join(repo, "boje.png"), "lokal geändert");
  writeFileSync(join(repo, "ton.wav"), "Ton");
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({
      version: 1,
      consumer: "alt",
      projects: ["fremd", "space"],
      assets: [
        { path: "anker.png", ref: "space/anker", version: 2, sha256: sha256Of("Anker") },
        { path: "boje.png", ref: "space/boje", version: 1, sha256: sha256Of("Original") },
        { path: "weg.png", ref: "space/weg", version: 1, sha256: sha256Of("x") },
        { path: "ton.wav", ref: "fremd/ton", version: 3, sha256: sha256Of("Ton") },
      ],
    }),
  );
  return repo;
}

const manifestOf = (repo: string) => JSON.parse(readFileSync(join(repo, "kiste.json"), "utf8"));
const bodies = (requests: { method: string; path: string; body: Buffer }[]) =>
  requests.map((r) => [r.path, JSON.parse(r.body.toString())]);

test("init --name meldet je Projekt erst die geprüfte Liste unter dem neuen Namen und erst danach den alten ab", async () => {
  const repo = renameRepo();
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () => json(SYNCED),
    [`PUT ${API}/projects/fremd/usage`]: () => json(SYNCED),
  });
  const result = await kiste(["init", "--name", "neu", "--json"], { env, fetch });
  expect(result.code, result.stderr).toBe(0);
  expect(bodies(requests)).toEqual([
    [
      `${API}/projects/fremd/usage`,
      {
        consumer: "neu",
        entries: [{ asset: "ton", version: 3, path: "ton.wav", modified: false }],
      },
    ],
    [`${API}/projects/fremd/usage`, { consumer: "alt", entries: [] }],
    [
      `${API}/projects/space/usage`,
      {
        consumer: "neu",
        entries: [
          { asset: "anker", version: 2, path: "anker.png", modified: false },
          { asset: "boje", version: 1, path: "boje.png", modified: true },
        ],
      },
    ],
    [`${API}/projects/space/usage`, { consumer: "alt", entries: [] }],
  ]);
  const out = JSON.parse(result.stdout);
  expect(out).toMatchObject({
    consumer: "neu",
    previous: "alt",
    moved: ["fremd", "space"],
    skipped: [],
  });
  // Wie nach einem Sync: die fehlende Datei ist gestrichen, der neue Name steht in der Datei.
  const written = manifestOf(repo);
  expect(written.consumer).toBe("neu");
  expect(written.assets.map((e: { path: string }) => e.path)).toEqual([
    "anker.png",
    "boje.png",
    "ton.wav",
  ]);
});

test("init --name: scheitert das Melden in einem Projekt, bleibt dort der alte Name; die Datei bekommt den neuen, der Exit-Code ist 1", async () => {
  const repo = renameRepo();
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () => json(SYNCED),
    [`PUT ${API}/projects/fremd/usage`]: () =>
      json({ error: { code: "insufficient_scope", message: "Scope" } }, 403),
  });
  const result = await kiste(["init", "--name", "neu"], { env, fetch });
  expect(result.code).toBe(1);
  // In `fremd` nur der Versuch unter dem neuen Namen, kein Abmelden.
  expect(bodies(requests).filter(([path]) => path === `${API}/projects/fremd/usage`)).toEqual([
    [
      `${API}/projects/fremd/usage`,
      {
        consumer: "neu",
        entries: [{ asset: "ton", version: 3, path: "ton.wav", modified: false }],
      },
    ],
  ]);
  expect(result.stderr).toContain("fremd");
  expect(result.stderr).toContain("403");
  expect(result.stderr).toContain("insufficient_scope");
  expect(result.stderr).toContain("Sign off");
  expect(manifestOf(repo).consumer).toBe("neu");
});

test("init --name: wird kein Projekt umgezogen, bleibt die Datei unverändert", async () => {
  const repo = renameRepo();
  const original = readFileSync(join(repo, "kiste.json"), "utf8");
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () =>
      json({ error: { code: "not_found", message: "x" } }, 404),
    [`PUT ${API}/projects/fremd/usage`]: () =>
      json({ error: { code: "internal", message: "kaputt" } }, 500),
  });
  const result = await kiste(["init", "--name", "neu"], { env, fetch });
  expect(result.code).toBe(1);
  expect(requests.every((r) => JSON.parse(r.body.toString()).consumer === "neu")).toBe(true);
  expect(readFileSync(join(repo, "kiste.json"), "utf8")).toBe(original);
});

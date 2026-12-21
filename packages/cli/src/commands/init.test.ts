// `kiste init` (ADR 0026): the name comes from the repository, not from the directory; `--name` renames the nearest
// `kiste.json` and first reports under the new name, then unregisters the old one. Real Git repositories, no fake Git.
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

/** Git without influence from the repository the tests run in (e.g. from a hook), and without global settings. */
function git(cwd: string, ...args: string[]) {
  const { GIT_DIR: _d, GIT_WORK_TREE: _w, GIT_INDEX_FILE: _i, ...rest } = process.env;
  return execFileSync("git", args, {
    cwd,
    env: { ...rest, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    stdio: "pipe",
  }).toString();
}

/** A repository `sketchbook` with one commit, without `origin`. */
function mainRepo(): { root: string; main: string } {
  const root = tempDir();
  const main = join(root, "sketchbook");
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

test("the name comes from the repository's main directory: the same in the main directory, in a worktree and in a clone under another name", async () => {
  const { root, main } = mainRepo();
  const worktree = join(root, "sketchbook-wt-379-ab12");
  git(main, "worktree", "add", "-q", worktree);
  const clone = join(root, "workspace");
  git(root, "clone", "-q", main, clone);

  const inMain = await init(main);
  expect(inMain.code, inMain.stderr).toBe(0);
  expect(consumerIn(main)).toBe("sketchbook");
  // The output names the name and how to change it.
  expect(inMain.stdout).toContain("sketchbook");
  expect(inMain.stdout).toContain("kiste init --name");

  expect((await init(worktree)).code).toBe(0);
  expect(consumerIn(worktree)).toBe("sketchbook");
  // The clone is called `workspace`; `origin` points to `…/sketchbook`.
  expect((await init(clone)).code).toBe(0);
  expect(consumerIn(clone)).toBe("sketchbook");
});

test("the name comes from the `origin` URL (without .git), before the directory, brought into the form of the ADR", async () => {
  const { root, main } = mainRepo();
  git(main, "remote", "add", "origin", "git@github.com:someone/Moon_Game.git");
  const worktree = join(root, "wt");
  git(main, "worktree", "add", "-q", worktree);
  expect((await init(main)).code).toBe(0);
  expect(consumerIn(main)).toBe("moon-game");
  expect((await init(worktree)).code).toBe(0);
  expect(consumerIn(worktree)).toBe("moon-game");

  const https = join(tempDir(), "checkout");
  mkdirSync(https);
  git(https, "init", "-q");
  git(https, "remote", "add", "origin", "https://github.com/someone/kiste-demo/");
  expect((await init(https)).code).toBe(0);
  expect(consumerIn(https)).toBe("kiste-demo");
});

test("credentials in the `origin` URL never become the name: without a path the repository's directory counts", async () => {
  const { main } = mainRepo();
  git(main, "remote", "add", "origin", "https://bot:s3cr3t@example.org");
  const bare = await init(main);
  expect(bare.code, bare.stderr).toBe(0);
  expect(consumerIn(main)).toBe("sketchbook");
  expect(bare.stdout + bare.stderr + readFileSync(join(main, "kiste.json"), "utf8")).not.toContain(
    "s3cr3t",
  );

  const { main: withPath } = mainRepo();
  git(withPath, "remote", "add", "origin", "https://bot:s3cr3t@example.org/me/Game.git");
  expect((await init(withPath)).code).toBe(0);
  expect(consumerIn(withPath)).toBe("game");
});

test("outside a Git repository the directory name; if it yields no name, init says it reports as default", async () => {
  const plain = join(tempDir(), "My Game");
  mkdirSync(plain);
  expect((await init(plain)).code).toBe(0);
  expect(consumerIn(plain)).toBe("my-game");

  const odd = join(tempDir(), "___");
  mkdirSync(odd);
  const result = await init(odd);
  expect(result.code).toBe(0);
  expect(consumerIn(odd)).toBe("default");
  expect(result.stderr).toContain("kiste init --name");
});

test("init in a subdirectory of a repository with kiste.json creates no second one; --name renames the existing one", async () => {
  const repo = tempDir();
  mkdirSync(join(repo, ".git"));
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({ version: 1, consumer: "old", projects: [], assets: [] }),
  );
  const sub = join(repo, "assets");
  mkdirSync(sub);
  const plain = await init(sub);
  expect(plain.code).not.toBe(0);
  expect(plain.stderr).toContain(join(repo, "kiste.json"));
  const renamed = await init(sub, "--name", "new", "--yes");
  expect(renamed.code, renamed.stderr).toBe(0);
  expect(consumerIn(repo)).toBe("new");
  expect(() => readFileSync(join(sub, "kiste.json"))).toThrow();
});

/** A repository with `kiste.json` under the name `old`, files from `space` (one missing, one modified) and `other`. */
function renameRepo() {
  const repo = tempDir();
  process.chdir(repo);
  writeFileSync(join(repo, "anchor.png"), "Anchor");
  writeFileSync(join(repo, "buoy.png"), "changed locally");
  writeFileSync(join(repo, "tone.wav"), "Tone");
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({
      version: 1,
      consumer: "old",
      projects: ["other", "space"],
      assets: [
        { path: "anchor.png", ref: "space/anchor", version: 2, sha256: sha256Of("Anchor") },
        { path: "buoy.png", ref: "space/buoy", version: 1, sha256: sha256Of("Original") },
        { path: "gone.png", ref: "space/gone", version: 1, sha256: sha256Of("x") },
        { path: "tone.wav", ref: "other/tone", version: 3, sha256: sha256Of("Tone") },
      ],
    }),
  );
  return repo;
}

const manifestOf = (repo: string) => JSON.parse(readFileSync(join(repo, "kiste.json"), "utf8"));
const bodies = (requests: { method: string; path: string; body: Buffer }[]) =>
  requests.map((r) => [r.path, JSON.parse(r.body.toString())]);

test("init --name reports per project the checked list under the new name first and only then unregisters the old one", async () => {
  const repo = renameRepo();
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () => json(SYNCED),
    [`PUT ${API}/projects/other/usage`]: () => json(SYNCED),
  });
  const result = await kiste(["init", "--name", "new", "--yes", "--json"], { env, fetch });
  expect(result.code, result.stderr).toBe(0);
  expect(bodies(requests)).toEqual([
    [
      `${API}/projects/other/usage`,
      {
        consumer: "new",
        entries: [{ asset: "tone", version: 3, path: "tone.wav", modified: false }],
      },
    ],
    [`${API}/projects/other/usage`, { consumer: "old", entries: [] }],
    [
      `${API}/projects/space/usage`,
      {
        consumer: "new",
        entries: [
          { asset: "anchor", version: 2, path: "anchor.png", modified: false },
          { asset: "buoy", version: 1, path: "buoy.png", modified: true },
        ],
      },
    ],
    [`${API}/projects/space/usage`, { consumer: "old", entries: [] }],
  ]);
  const out = JSON.parse(result.stdout);
  expect(out).toMatchObject({
    consumer: "new",
    previous: "old",
    moved: ["other", "space"],
    skipped: [],
  });
  // As after a sync: the missing file is dropped, the new name is in the file.
  const written = manifestOf(repo);
  expect(written.consumer).toBe("new");
  expect(written.assets.map((e: { path: string }) => e.path)).toEqual([
    "anchor.png",
    "buoy.png",
    "tone.wav",
  ]);
});

test("init --name: if reporting fails in one project, the old name stays there; the file gets the new one, the exit code is 1", async () => {
  const repo = renameRepo();
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () => json(SYNCED),
    [`PUT ${API}/projects/other/usage`]: () =>
      json({ error: { code: "insufficient_scope", message: "Scope" } }, 403),
  });
  const result = await kiste(["init", "--name", "new", "--yes"], { env, fetch });
  expect(result.code).toBe(1);
  // In `other` only the attempt under the new name, no unregistering.
  expect(bodies(requests).filter(([path]) => path === `${API}/projects/other/usage`)).toEqual([
    [
      `${API}/projects/other/usage`,
      {
        consumer: "new",
        entries: [{ asset: "tone", version: 3, path: "tone.wav", modified: false }],
      },
    ],
  ]);
  expect(result.stderr).toContain("other");
  expect(result.stderr).toContain("403");
  expect(result.stderr).toContain("insufficient_scope");
  expect(result.stderr).toContain("Sign off");
  expect(manifestOf(repo).consumer).toBe("new");
});

test("init --name: if no project moves, the file stays unchanged", async () => {
  const repo = renameRepo();
  const original = readFileSync(join(repo, "kiste.json"), "utf8");
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () =>
      json({ error: { code: "not_found", message: "x" } }, 404),
    [`PUT ${API}/projects/other/usage`]: () =>
      json({ error: { code: "internal", message: "broken" } }, 500),
  });
  const result = await kiste(["init", "--name", "new", "--yes"], { env, fetch });
  expect(result.code).toBe(1);
  expect(requests.every((r) => JSON.parse(r.body.toString()).consumer === "new")).toBe(true);
  expect(readFileSync(join(repo, "kiste.json"), "utf8")).toBe(original);
});

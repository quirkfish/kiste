// "In game" (ADR 0023): `kiste init`, `kiste pull` adds entries to `kiste.json`, `kiste sync` reports the list.
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { findManifest } from "../manifest.ts";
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
const CONTENT = "Anchor-Bild";

const before = process.cwd();
let repo: string;
beforeEach(() => {
  repo = tempDir();
  process.chdir(repo);
});
afterEach(() => process.chdir(before));

const manifest = () => JSON.parse(readFileSync(join(repo, "kiste.json"), "utf8"));

/** A server with `space/anchor` version 2 to fetch and a route for `PUT …/usage`. */
function server() {
  const version = {
    ...VERSION,
    number: 2,
    files: [
      {
        path: "anchor.png",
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
    [`GET ${API}/assets/a1/versions/2/files/anchor.png`]: () => new Response(CONTENT),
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

test("init creates kiste.json, a second time is an error", async () => {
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

test("pull adds entries below kiste.json and replaces the same path; without kiste.json everything stays as before", async () => {
  const outside = tempDir();
  const plain = await kiste(["pull", "space/anchor", "-o", join(outside, "a.png"), "--json"], {
    env,
    fetch: server().fetch,
  });
  expect(JSON.parse(plain.stdout).recorded).toBeNull();

  await kiste(["init"]);
  mkdirSync(join(repo, "assets"));
  const first = await kiste(["pull", "space/anchor", "-o", "assets/anchor.png"], {
    env,
    fetch: server().fetch,
  });
  expect(first.code, first.stderr).toBe(0);
  expect(first.stdout).toContain("as assets/anchor.png");
  await kiste(["pull", "space/anchor", "-o", "assets/anchor.png", "--force"], {
    env,
    fetch: server().fetch,
  });
  expect(manifest().assets).toEqual([
    { path: "assets/anchor.png", ref: "space/anchor", version: 2, sha256: sha256Of(CONTENT) },
  ]);
});

test("sync reports per project, marks modified files and drops missing ones; empty projects get an empty list", async () => {
  await kiste(["init"]);
  writeFileSync(join(repo, "anchor.png"), CONTENT);
  writeFileSync(join(repo, "buoy.png"), "changed locally");
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({
      version: 1,
      projects: ["old"],
      assets: [
        { path: "anchor.png", ref: "space/anchor", version: 2, sha256: sha256Of(CONTENT) },
        { path: "buoy.png", ref: "space/buoy", version: 1, sha256: sha256Of("Original") },
        { path: "gone.png", ref: "space/gone", version: 1, sha256: sha256Of("x") },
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
    [`PUT ${API}/projects/old/usage`]: () =>
      json({
        added: 0,
        removed: 3,
        changed: 0,
        unchanged: 0,
        syncedAt: "2026-11-25T12:00:00.000Z",
      }),
  });

  const dry = await kiste(["sync", "--yes", "--dry-run"], { env, fetch });
  expect(dry.code, dry.stderr).toBe(0);
  expect(requests).toHaveLength(0);

  const result = await kiste(["sync", "--yes"], { env, fetch });
  expect(result.code, result.stderr).toBe(0);
  const bodies = Object.fromEntries(requests.map((r) => [r.path, JSON.parse(r.body.toString())]));
  expect(bodies[`${API}/projects/space/usage`]).toEqual({
    consumer: "default",
    entries: [
      { asset: "anchor", version: 2, path: "anchor.png", modified: false },
      { asset: "buoy", version: 1, path: "buoy.png", modified: true },
    ],
  });
  expect(bodies[`${API}/projects/old/usage`]).toEqual({ consumer: "default", entries: [] });
  expect(result.stdout).toContain("Missing, no longer in the game: gone.png");
  expect(result.stdout).toContain("Modified in the repo: buoy.png");
  expect(manifest().assets.map((e: { path: string }) => e.path)).toEqual([
    "anchor.png",
    "buoy.png",
  ]);
  expect(manifest().projects).toEqual(["old", "space"]);
});

test("sync without kiste.json and with an invalid path in it aborts without reporting", async () => {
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

test("the search for kiste.json ends at the root of the Git repository", async () => {
  await kiste(["init"]);
  const inner = join(repo, "spiel");
  mkdirSync(join(inner, ".git"), { recursive: true });
  process.chdir(inner);
  const result = await kiste(["sync", "--dry-run"], { env });
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain("kiste init");
});

test("the search for kiste.json ends at the first directory that does not belong to the user", async () => {
  const outer = tempDir();
  const inner = join(outer, "shared", "project");
  mkdirSync(inner, { recursive: true });
  writeFileSync(
    join(outer, "kiste.json"),
    JSON.stringify({ version: 1, projects: [], assets: [] }),
  );
  const owner = statSync(outer).uid;
  expect(await findManifest(inner, owner)).toBe(join(outer, "kiste.json"));
  // Another user's directories: not even the start counts.
  expect(await findManifest(inner, owner + 1)).toBeUndefined();
  // Windows knows no owner: no check.
  expect(await findManifest(inner, undefined)).toBe(join(outer, "kiste.json"));
});

/**
 * A `kiste.json` as a stranger's repository could ship it (#25): another consumer's name, projects without a file in it
 * and one entry for an asset of a third project.
 */
function strangersManifest() {
  writeFileSync(join(repo, "anchor.png"), CONTENT);
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({
      version: 1,
      consumer: "sketchbook",
      projects: ["moonbase", "secret-project"],
      assets: [{ path: "anchor.png", ref: "third/anchor", version: 2, sha256: sha256Of(CONTENT) }],
    }),
  );
  return readFileSync(join(repo, "kiste.json"), "utf8");
}

const usageServer = () =>
  recordingFetch(
    Object.fromEntries(
      ["moonbase", "secret-project", "third", "space"].map((p) => [
        `PUT ${API}/projects/${p}/usage`,
        () => json(SYNCED),
      ]),
    ),
  );

test("sync reports no empty list without --yes: the stranger's kiste.json changes nothing", async () => {
  const before = strangersManifest();
  const { fetch, requests } = usageServer();
  const human = await kiste(["sync"], { env, fetch });
  expect(human.code).toBe(1);
  expect(human.stderr).toContain(
    "sync would report an empty list as sketchbook to moonbase, secret-project",
  );
  expect(human.stderr).toContain("--yes");
  const machine = await kiste(["sync", "--json"], { env, fetch });
  expect(machine.code).toBe(1);
  expect(JSON.parse(machine.stdout).error).toMatchObject({
    code: "confirm",
    details: { consumer: "sketchbook", empty: ["moonbase", "secret-project"] },
  });
  expect(requests).toHaveLength(0);
  expect(readFileSync(join(repo, "kiste.json"), "utf8")).toBe(before);

  // The dry run says what needs --yes.
  const dry = await kiste(["sync", "--dry-run"], { env, fetch });
  expect(dry.code).toBe(0);
  expect(dry.stdout).toContain("An empty list to moonbase, secret-project needs --yes.");

  // With --yes it is reported as before.
  const confirmed = await kiste(["sync", "--yes"], { env, fetch });
  expect(confirmed.code, confirmed.stderr).toBe(0);
  expect(requests.map((r) => r.path).sort()).toEqual([
    `${API}/projects/moonbase/usage`,
    `${API}/projects/secret-project/usage`,
    `${API}/projects/third/usage`,
  ]);
});

test("a normal sync, every project with a file in kiste.json, needs no --yes", async () => {
  writeFileSync(join(repo, "anchor.png"), CONTENT);
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({
      version: 1,
      consumer: "sketchbook",
      projects: ["space"],
      assets: [{ path: "anchor.png", ref: "space/anchor", version: 2, sha256: sha256Of(CONTENT) }],
    }),
  );
  const { fetch, requests } = usageServer();
  const result = await kiste(["sync"], { env, fetch });
  expect(result.code, result.stderr).toBe(0);
  expect(requests.map((r) => r.path)).toEqual([`${API}/projects/space/usage`]);
});

test("init --name signs off no consumer without --yes", async () => {
  const before = strangersManifest();
  const { fetch, requests } = usageServer();
  const human = await kiste(["init", "--name", "my-game"], { env, fetch });
  expect(human.code).toBe(1);
  expect(human.stderr).toContain(
    "init --name would sign off sketchbook in moonbase, secret-project and report this repo's list there as my-game (an empty list to moonbase, secret-project)",
  );
  const machine = await kiste(["init", "--name", "my-game", "--json"], { env, fetch });
  expect(JSON.parse(machine.stdout).error).toMatchObject({
    code: "confirm",
    details: { signOff: "sketchbook", empty: ["moonbase", "secret-project"] },
  });
  expect(requests).toHaveLength(0);
  expect(readFileSync(join(repo, "kiste.json"), "utf8")).toBe(before);
});

const SYNCED = {
  added: 0,
  removed: 0,
  changed: 0,
  unchanged: 0,
  syncedAt: "2026-11-25T12:00:00.000Z",
};

test("init names the consumer after the directory (brought into the form of the ADR), --name sets it, an invalid name is a usage error", async () => {
  const dir = join(tempDir(), "My Game_2!");
  mkdirSync(dir);
  process.chdir(dir);
  expect((await kiste(["init"])).code).toBe(0);
  expect(JSON.parse(readFileSync(join(dir, "kiste.json"), "utf8")).consumer).toBe("my-game-2");

  const named = join(tempDir(), "x");
  mkdirSync(named);
  process.chdir(named);
  const bad = await kiste(["init", "--name", "My Game"]);
  expect(bad.code).toBe(2);
  expect(() => readFileSync(join(named, "kiste.json"))).toThrow();
  expect((await kiste(["init", "--name", "sketchbook"])).code).toBe(0);
  expect(JSON.parse(readFileSync(join(named, "kiste.json"), "utf8")).consumer).toBe("sketchbook");

  const odd = join(tempDir(), "___");
  mkdirSync(odd);
  process.chdir(odd);
  await kiste(["init"]);
  expect(JSON.parse(readFileSync(join(odd, "kiste.json"), "utf8")).consumer).toBe("default");
});

test("sync sends the name; an old file without a name reports default and stays without a name", async () => {
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () => json(SYNCED),
  });
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({ version: 1, projects: ["space"], assets: [] }),
  );
  const old = await kiste(["sync", "--yes", "--json"], { env, fetch });
  expect(old.code, old.stderr).toBe(0);
  expect(JSON.parse(requests[0]?.body.toString() ?? "{}").consumer).toBe("default");
  expect(JSON.parse(old.stdout).consumer).toBe("default");
  expect(manifest()).not.toHaveProperty("consumer");

  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({ version: 1, consumer: "sketchbook", projects: ["space"], assets: [] }),
  );
  const dry = await kiste(["sync", "--yes", "--dry-run"], { env, fetch });
  expect(dry.stdout).toContain("sketchbook");
  expect(requests).toHaveLength(1);
  await kiste(["sync", "--yes"], { env, fetch });
  expect(JSON.parse(requests[1]?.body.toString() ?? "{}").consumer).toBe("sketchbook");
  expect(manifest().consumer).toBe("sketchbook");
});

test("sync skips a project the token cannot reach (404, 403), reports the others and ends with an error code", async () => {
  writeFileSync(join(repo, "anchor.png"), CONTENT);
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({
      version: 1,
      consumer: "sketchbook",
      projects: ["foreign", "locked"],
      assets: [{ path: "anchor.png", ref: "space/anchor", version: 2, sha256: sha256Of(CONTENT) }],
    }),
  );
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/foreign/usage`]: () =>
      json({ error: { code: "not_found", message: "Project" } }, 404),
    [`PUT ${API}/projects/locked/usage`]: () =>
      json({ error: { code: "insufficient_role", message: "Role" } }, 403),
    [`PUT ${API}/projects/space/usage`]: () => json({ ...SYNCED, added: 1 }),
  });
  const result = await kiste(["sync", "--yes", "--json"], { env, fetch });
  expect(result.code).toBe(1);
  expect(requests.map((r) => r.path).sort()).toEqual([
    `${API}/projects/foreign/usage`,
    `${API}/projects/locked/usage`,
    `${API}/projects/space/usage`,
  ]);
  const out = JSON.parse(result.stdout);
  expect(out.consumer).toBe("sketchbook");
  expect(out.skipped).toEqual(["foreign", "locked"]);
  expect(Object.keys(out.projects)).toEqual(["space"]);
  // The skipped projects stay in the file.
  expect(manifest().projects).toEqual(["foreign", "locked", "space"]);

  const human = await kiste(["sync", "--yes"], { env, fetch });
  expect(human.code).toBe(1);
  expect(human.stdout).toContain("space: 1 in the game");
  expect(human.stderr).toContain("kiste: Skipped foreign");
  expect(human.stderr).toContain("kiste: Skipped locked");
  // Status, the server's code and what to do.
  expect(human.stderr).toContain("HTTP 404 not_found");
  expect(human.stderr).toContain("HTTP 403 insufficient_role");
  expect(human.stderr).toContain("take the project and its entries out of kiste.json");

  // Also with --quiet and --json there is one line on stderr per skipped project, and the exit code is 1.
  for (const flag of ["--quiet", "--json"]) {
    const run = await kiste(["sync", "--yes", flag], { env, fetch });
    expect(run.code).toBe(1);
    expect(run.stderr.trim().split("\n")).toHaveLength(2);
    expect(run.stderr).toContain("Skipped foreign");
    expect(run.stderr).toContain("Skipped locked");
  }
  const quiet = await kiste(["sync", "--yes", "--quiet"], { env, fetch });
  expect(quiet.stdout).toBe("");
  const asJson = await kiste(["sync", "--yes", "--json"], { env, fetch });
  expect(JSON.parse(asJson.stdout).skipped).toEqual(["foreign", "locked"]);
});

test("a file without a name: sync and pull say once per run on stderr that the repository reports as default; stdout stays the same", async () => {
  const { fetch } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () => json(SYNCED),
  });
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({ version: 1, projects: ["space"], assets: [] }),
  );
  for (const flag of [[], ["--json"], ["--quiet"]]) {
    const result = await kiste(["sync", "--yes", ...flag], { env, fetch });
    expect(result.code, result.stderr).toBe(0);
    const lines = result.stderr.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"default"');
    expect(lines[0]).toContain("overwrite");
    expect(lines[0]).toContain("kiste init --name <repo>");
  }
  expect(
    JSON.parse((await kiste(["sync", "--yes", "--json"], { env, fetch })).stdout).consumer,
  ).toBe("default");
  mkdirSync(join(repo, "assets"));
  const pulled = await kiste(["pull", "space/anchor", "-o", "assets/anchor.png"], {
    env,
    fetch: server().fetch,
  });
  expect(pulled.code, pulled.stderr).toBe(0);
  expect(pulled.stderr.trim().split("\n")).toHaveLength(1);
  expect(pulled.stderr).toContain("kiste init --name <repo>");

  // With a name no hint.
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({ version: 1, consumer: "sketchbook", projects: ["space"], assets: [] }),
  );
  expect((await kiste(["sync", "--yes"], { env, fetch })).stderr).toBe("");
  const named = await kiste(["pull", "space/anchor", "-o", "assets/anchor.png", "--force"], {
    env,
    fetch: server().fetch,
  });
  expect(named.stderr).toBe("");
});

test("pull leaves out the consumer field in an old file", async () => {
  writeFileSync(join(repo, "kiste.json"), JSON.stringify({ version: 1, projects: [], assets: [] }));
  mkdirSync(join(repo, "assets"));
  const result = await kiste(["pull", "space/anchor", "-o", "assets/anchor.png"], {
    env,
    fetch: server().fetch,
  });
  expect(result.code, result.stderr).toBe(0);
  expect(manifest().assets).toHaveLength(1);
  expect(manifest()).not.toHaveProperty("consumer");
});

test("an invalid consumer in kiste.json is rejected and the message names the rule", async () => {
  const { fetch, requests } = recordingFetch({});
  for (const consumer of ["My Game", "", 5, "a".repeat(65)]) {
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

test("init --name without projects in the file needs no connection", async () => {
  writeFileSync(join(repo, "kiste.json"), JSON.stringify({ version: 1, projects: [], assets: [] }));
  const result = await kiste(["init", "--name", "new"]);
  expect(result.code, result.stderr).toBe(0);
  expect(manifest().consumer).toBe("new");
});

test("init --name in a file without consumer first reports under the new name, then unregisters default", async () => {
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({ version: 1, projects: ["space"], assets: [] }),
  );
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () => json(SYNCED),
  });
  const result = await kiste(["init", "--name", "new", "--yes"], { env, fetch });
  expect(result.code, result.stderr).toBe(0);
  expect(requests.map((r) => JSON.parse(r.body.toString()))).toEqual([
    { consumer: "new", entries: [] },
    { consumer: "default", entries: [] },
  ]);
  expect(manifest().consumer).toBe("new");
});

test("init --name: an error other than 404 or 403 leaves the file unchanged; the command can be repeated", async () => {
  const original = JSON.stringify({ version: 1, consumer: "old", projects: ["space"], assets: [] });
  writeFileSync(join(repo, "kiste.json"), original);
  const failing = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () =>
      json({ error: { code: "internal", message: "broken" } }, 500),
  });
  const failed = await kiste(["init", "--name", "new", "--yes"], { env, fetch: failing.fetch });
  expect(failed.code).toBe(1);
  expect(readFileSync(join(repo, "kiste.json"), "utf8")).toBe(original);

  const working = recordingFetch({ [`PUT ${API}/projects/space/usage`]: () => json(SYNCED) });
  const again = await kiste(["init", "--name", "new", "--yes"], { env, fetch: working.fetch });
  expect(again.code, again.stderr).toBe(0);
  expect(manifest().consumer).toBe("new");
});

test("init --name in a repository with kiste.json moves the list and writes the new name", async () => {
  writeFileSync(
    join(repo, "kiste.json"),
    JSON.stringify({
      version: 1,
      consumer: "old",
      projects: ["space", "foreign"],
      assets: [{ path: "anchor.png", ref: "space/anchor", version: 2, sha256: "a" }],
    }),
  );
  const { fetch, requests } = recordingFetch({
    [`PUT ${API}/projects/space/usage`]: () => json({ ...SYNCED, removed: 2 }),
    [`PUT ${API}/projects/foreign/usage`]: () => json({ error: { code: "not_found" } }, 404),
  });
  // Without --name it stays an error.
  expect((await kiste(["init"], { env, fetch })).code).not.toBe(0);
  expect(requests).toHaveLength(0);

  const same = await kiste(["init", "--name", "old"], { env, fetch });
  expect(same.code, same.stderr).toBe(0);
  expect(requests).toHaveLength(0);

  const renamed = await kiste(["init", "--name", "new", "--yes"], { env, fetch });
  // `space` moved, `foreign` did not: the file has the new name, the exit code is 1, stderr names the project.
  expect(renamed.code).toBe(1);
  expect(renamed.stderr).toContain("foreign");
  expect(renamed.stderr).toContain("Sign off");
  expect(renamed.stderr).not.toContain("space");
  expect(requests.map((r) => [r.path, JSON.parse(r.body.toString())])).toEqual([
    // anchor.png is missing in the repository: checked as in kiste sync, so no longer in game.
    [`${API}/projects/space/usage`, { consumer: "new", entries: [] }],
    [`${API}/projects/space/usage`, { consumer: "old", entries: [] }],
    [`${API}/projects/foreign/usage`, { consumer: "new", entries: [] }],
  ]);
  expect(renamed.stdout).toContain("space");
  expect(manifest().consumer).toBe("new");
});

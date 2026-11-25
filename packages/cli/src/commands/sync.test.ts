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
  expect((await kiste(["init"])).code).toBe(0);
  expect(manifest()).toEqual({ version: 1, projects: [], assets: [] });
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
    entries: [
      { asset: "anker", version: 2, path: "anker.png", modified: false },
      { asset: "boje", version: 1, path: "boje.png", modified: true },
    ],
  });
  expect(bodies[`${API}/projects/alt/usage`]).toEqual({ entries: [] });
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

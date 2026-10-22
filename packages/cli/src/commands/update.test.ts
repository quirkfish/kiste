import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Asset } from "@kiste/api";
import { describe, expect, test } from "vitest";
import {
  ASSET,
  json,
  kiste,
  type Recorded,
  recordingFetch,
  SERVER,
  TOKEN,
  tempDir,
} from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

const ANKER: Asset = { ...ASSET, description: "Alt", tags: ["schiff", "stil/rost"] };

const bodyOf = (request: Recorded | undefined) => JSON.parse(request?.body.toString() ?? "null");
const calls = (requests: Recorded[]) => requests.map((r) => `${r.method} ${r.path}`);

/**
 * Ein Server mit einem Asset, das `PUT …/tags` und `PATCH …` wirklich ändern; wie der echte liefert er die Tags
 * alphabetisch. `patchStatus` lässt das `PATCH` mit diesem Status scheitern.
 */
function updateServer(options: { asset?: Asset; patchStatus?: number } = {}) {
  let current: Asset = options.asset ?? ANKER;
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: (r) =>
      r.query.get("ref") === current.ref
        ? json(current)
        : json({ error: { code: "not_found", message: "Asset nicht gefunden" } }, 404),
    [`PUT ${API}/assets/${current.id}/tags`]: (r) => {
      current = { ...current, tags: [...bodyOf(r).tags].sort() };
      return json(current);
    },
    [`PATCH ${API}/assets/${current.id}`]: (r) => {
      if (options.patchStatus) {
        return json({ error: { code: "x", message: "Ungültig" } }, options.patchStatus);
      }
      current = { ...current, ...bodyOf(r) };
      return json(current);
    },
  });
}

describe("update", () => {
  test("--untag entfernt genau diesen Tag, die anderen bleiben; es werden nur die Tags geschrieben", async () => {
    const { fetch, requests } = updateServer();
    const result = await kiste(["update", "space/anker", "--untag", "schiff"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Updated space/anker\nTags: stil/rost\nWeb UI: http://kiste.test:3000/p/space/a/anker\n",
    );
    expect(result.stderr).toBe("");
    expect(calls(requests)).toEqual([`GET ${API}/assets/by-ref`, `PUT ${API}/assets/a1/tags`]);
    expect(requests[0]?.query.get("ref")).toBe("space/anker");
    expect(bodyOf(requests[1])).toEqual({ tags: ["stil/rost"] });
    for (const request of requests) {
      expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
  });

  test("--tag fügt hinzu, --untag entfernt, beide mehrfach; Namen werden normalisiert und ein fehlender Tag ist kein Fehler", async () => {
    const { fetch, requests } = updateServer();
    const result = await kiste(
      [
        "update",
        "space/anker",
        "--tag",
        "Stil/Eisen",
        "--tag",
        "Neu",
        "--tag",
        "schiff",
        "--untag",
        "STIL/ROST",
        "--untag",
        "gibtsnicht",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    // Was schon da ist, bleibt einmal; die Liste geht komplett an den Server (PUT ersetzt sie).
    expect(bodyOf(requests[1])).toEqual({ tags: ["schiff", "stil/eisen", "neu"] });
    expect(result.stdout).toContain("Tags: neu, schiff, stil/eisen\n");
  });

  test("ein Tag, den es nicht gibt, zu entfernen ändert nichts und ist kein Fehler", async () => {
    const { fetch } = updateServer();
    const result = await kiste(["update", "space/anker", "--untag", "gibtsnicht"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Tags: schiff, stil/rost\n");
  });

  test("--name und --description: ein PATCH ohne Tags; die Ausgabe nennt, was jetzt gilt", async () => {
    const { fetch, requests } = updateServer();
    const result = await kiste(
      ["update", "space/anker", "--name", "Großer Anker", "--description", "Rostig\nund schwer"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Updated space/anker\nName: Großer Anker\nDescription: Rostig und schwer\nWeb UI: http://kiste.test:3000/p/space/a/anker\n",
    );
    expect(calls(requests)).toEqual([`GET ${API}/assets/by-ref`, `PATCH ${API}/assets/a1`]);
    expect(bodyOf(requests[1])).toEqual({
      name: "Großer Anker",
      description: "Rostig\nund schwer",
    });
  });

  test("--description @datei liest die Datei; ein leerer Text leert die Beschreibung", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "text.md"), "Aus der Datei\n");
    const { fetch, requests } = updateServer();
    const fromFile = await kiste(
      ["update", "space/anker", "--description", `@${join(dir, "text.md")}`],
      { env, fetch },
    );
    expect(fromFile.stdout).toContain("Description: Aus der Datei\n");
    expect(bodyOf(requests.at(-1))).toEqual({ description: "Aus der Datei" });

    const cleared = await kiste(["update", "space/anker", "--description", ""], { env, fetch });
    expect(cleared.code).toBe(0);
    expect(cleared.stdout).toContain("Description: (none)\n");
    expect(bodyOf(requests.at(-1))).toEqual({ description: "" });
  });

  test("eine lange Beschreibung steht in der Ausgabe gekürzt", async () => {
    const { fetch } = updateServer();
    const result = await kiste(
      ["update", "space/anker", "--description", "Ruhig und weit. ".repeat(40)],
      {
        env,
        fetch,
      },
    );
    const line = result.stdout.split("\n").find((l) => l.startsWith("Description: ")) ?? "";
    expect(line.length).toBeLessThanOrEqual("Description: ".length + 160);
    expect(line.endsWith("…")).toBe(true);
  });

  test("alles zusammen: erst die Tags, dann Name und Beschreibung; --json ist genau ein Dokument, das Asset danach", async () => {
    const { fetch, requests } = updateServer();
    const result = await kiste(
      ["update", "space/anker", "--name", "Neu", "--tag", "eisen", "--untag", "schiff", "--json"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      ref: "space/anker",
      name: "Neu",
      tags: ["eisen", "stil/rost"],
    });
    expect(calls(requests)).toEqual([
      `GET ${API}/assets/by-ref`,
      `PUT ${API}/assets/a1/tags`,
      `PATCH ${API}/assets/a1`,
    ]);
  });

  test("--quiet: keine Ausgabe, nur der Exit-Code", async () => {
    const { fetch } = updateServer();
    const result = await kiste(["update", "space/anker", "--untag", "schiff", "--quiet"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout + result.stderr).toBe("");
  });

  test("ein Kandidaten-Set: Name, Beschreibung und Tags ändern sich wie bei einem Asset", async () => {
    const set: Asset = {
      ...ASSET,
      id: "s1",
      kind: "candidate_set",
      ref: "space/lauf-1",
      slug: "lauf-1",
      name: "Lauf 1",
      description: "",
      tags: ["sound"],
      url: `${SERVER}/p/space/sets/lauf-1`,
    };
    const { fetch, requests } = updateServer({ asset: set });
    const result = await kiste(
      [
        "update",
        "space/lauf-1",
        "--name",
        "UI Ready Arcade",
        "--description",
        "Bestätigungston im Arcade-Menü",
        "--tag",
        "ui",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      [
        "Updated space/lauf-1",
        "Name: UI Ready Arcade",
        "Description: Bestätigungston im Arcade-Menü",
        "Tags: sound, ui",
        `Web UI: ${SERVER}/p/space/sets/lauf-1`,
        "",
      ].join("\n"),
    );
    expect(calls(requests)).toEqual([
      `GET ${API}/assets/by-ref`,
      `PUT ${API}/assets/s1/tags`,
      `PATCH ${API}/assets/s1`,
    ]);
    expect(bodyOf(requests[1])).toEqual({ tags: ["sound", "ui"] });
    expect(bodyOf(requests[2])).toEqual({
      name: "UI Ready Arcade",
      description: "Bestätigungston im Arcade-Menü",
    });
  });

  test("ein Kandidaten-Set mit --json: das Set danach als ein Dokument, in derselben Form wie bei einem Asset", async () => {
    const set: Asset = { ...ASSET, id: "s1", kind: "candidate_set", ref: "space/lauf-1" };
    const { fetch } = updateServer({ asset: set });
    const result = await kiste(
      ["update", "space/lauf-1", "--description", "Für das Menü", "--json"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({ ...set, description: "Für das Menü" });
  });

  test("ein unbekanntes Asset: Exit 1 mit klarer Meldung", async () => {
    const { fetch, requests } = updateServer();
    const result = await kiste(["update", "space/nix", "--name", "X"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      "kiste: Asset space/nix not found. Check the reference (project/asset) and that your token may use the project.\n",
    );
    expect(calls(requests)).toEqual([`GET ${API}/assets/by-ref`]);
  });

  test("scheitert das Ändern von Name und Beschreibung nach den Tags, sagt die Meldung, dass die Tags schon gelten", async () => {
    const { fetch, requests } = updateServer({ patchStatus: 400 });
    const result = await kiste(["update", "space/anker", "--name", "Neu", "--untag", "schiff"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      `kiste: ${SERVER} answered HTTP 400: Ungültig. The tags were already changed; name and description were not.\n`,
    );
    expect(calls(requests).slice(1)).toEqual([
      `PUT ${API}/assets/a1/tags`,
      `PATCH ${API}/assets/a1`,
    ]);
  });

  test("scheitert schon das Schreiben der Tags, ändert sich nichts und die Meldung bleibt die des Servers", async () => {
    const { fetch, requests } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ANKER),
      [`PUT ${API}/assets/a1/tags`]: () =>
        json({ error: { code: "insufficient_scope", message: "Scope fehlt" } }, 403),
    });
    const result = await kiste(["update", "space/anker", "--name", "Neu", "--tag", "x"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("kiste: Not allowed (HTTP 403): Scope fehlt\n");
    expect(calls(requests)).toEqual([`GET ${API}/assets/by-ref`, `PUT ${API}/assets/a1/tags`]);
  });

  test("--help nennt die Optionen und die Scopes", async () => {
    const help = (await kiste(["update", "--help"])).stdout;
    for (const text of [
      "Usage: kiste [options] update <project/asset|project/set>",
      "--name <name>",
      "--description <text|@file>",
      "--tag <name>",
      "--untag <name>",
      "read and write",
    ]) {
      expect(help).toContain(text);
    }
  });
});

describe("update: Aufruffehler (Exit 2, ohne Anfrage)", () => {
  test.each([
    ["ohne Argument", ["update", "--name", "x"], /update takes one argument/],
    ["zwei Referenzen", ["update", "a/b", "c/d", "--name", "x"], /update takes one argument/],
    ["Referenz ohne Schrägstrich", ["update", "anker", "--name", "x"], /project\/asset/],
    ["ohne Änderung", ["update", "space/anker"], /Say what to change/],
    ["--name leer", ["update", "space/anker", "--name", " "], /--name must not be empty/],
    [
      "--tag ungültig",
      ["update", "space/anker", "--tag", "kaputt?"],
      /--tag: "kaputt\?" is not a valid tag/,
    ],
    [
      "--untag ungültig",
      ["update", "space/anker", "--untag", ""],
      /--untag: "" is not a valid tag/,
    ],
    [
      "derselbe Tag in --tag und --untag (auch in anderer Schreibweise)",
      ["update", "space/anker", "--tag", "Schiff", "--untag", "schiff"],
      /"schiff" is given to both --tag and --untag/,
    ],
    [
      "--description aus unlesbarer Datei",
      ["update", "space/anker", "--description", "@/gibt/es/nicht.txt"],
      /--description: cannot read the file/,
    ],
    ["unbekannte Option", ["update", "space/anker", "--tags", "x"], /Unknown option/],
  ])("%s", async (_, argv, message) => {
    const { fetch, requests } = updateServer();
    const result = await kiste(argv, { env, fetch });
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(message);
    expect(requests).toEqual([]);
  });

  test("ohne Anmeldung: Exit 1, nichts gesendet", async () => {
    const { fetch, requests } = updateServer();
    const result = await kiste(["update", "space/anker", "--name", "x"], { fetch });
    expect(result.code).toBe(1);
    expect(requests).toEqual([]);
  });
});

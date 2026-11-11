import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CandidateSet } from "@kiste/api";
import { describe, expect, test } from "vitest";
import { json, kiste, type Recorded, recordingFetch, SERVER, TOKEN, tempDir } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";
const CREATE = `${API}/projects/space/candidate-sets`;

const jsonBody = (request: Recorded | undefined) => JSON.parse(request?.body.toString() || "null");

const NAMES: Record<string, string> = { "space/lauf-1": "Lauf 1", "space/lauf-0": "Lauf 0" };

/** Ein Vorgänger, wie der Server ihn in `derivedFrom` des neuen Sets liefert. */
const predecessor = (ref: string, number: number): CandidateSet["derivedFrom"][number] => ({
  assetId: `id-${ref}`,
  ref,
  number,
  name: NAMES[ref] ?? ref,
  url: `${SERVER}/p/${ref.replace("/", "/sets/")}?c=${number}`,
});

/**
 * Ein Server, der ein Set anlegt und die Kette zurückgibt, die die Anfrage nennt (`provenance.derivedFrom`): so, wie der
 * echte es nach seiner Prüfung tut. Mit `reject` antwortet er statt dessen mit einem Fehler.
 */
function createServer(reject?: Response) {
  return recordingFetch({
    [`POST ${CREATE}`]: (request) => {
      if (reject) return reject.clone();
      const body = jsonBody(request) as {
        name: string;
        description?: string;
        tags?: string[];
        provenance?: { derivedFrom?: { ref: string; number: number }[] };
      };
      return json(
        {
          id: "s2",
          ref: "space/lauf-2",
          kind: "candidate_set",
          name: body.name,
          description: body.description ?? "",
          tags: [...(body.tags ?? [])].sort(),
          url: `${SERVER}/p/space/sets/lauf-2`,
          provenance: body.provenance ?? {},
          derivedFrom: (body.provenance?.derivedFrom ?? []).map((d) =>
            predecessor(d.ref, d.number),
          ),
        },
        201,
      );
    },
  });
}

const sent = (requests: Recorded[]) => requests.map((r) => jsonBody(r));

describe("set create --description/--tag", () => {
  test("beide gehen mit dem Anlegen in einer Anfrage mit; die Ausgabe nennt sie", async () => {
    const { fetch, requests } = createServer();
    const result = await kiste(
      [
        "set",
        "create",
        "space",
        "UI Ready",
        "--description",
        "Bestätigungston, wenn das Level bereit ist",
        "--tag",
        "Sound/UI",
        "--tag",
        "arcade",
        "--tag",
        "sound/ui",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      [
        "Created candidate set space/lauf-2",
        `Web UI: ${SERVER}/p/space/sets/lauf-2`,
        "Description: Bestätigungston, wenn das Level bereit ist",
        "Tags: arcade, sound/ui",
        "Add candidates with: kiste set add space/lauf-2 <files…>",
        "",
      ].join("\n"),
    );
    // Normalisiert und ohne Doppelte, wie am Server.
    expect(sent(requests)).toEqual([
      {
        name: "UI Ready",
        description: "Bestätigungston, wenn das Level bereit ist",
        tags: ["sound/ui", "arcade"],
      },
    ]);
  });

  test("--description @datei liest die Datei; eine lange Beschreibung steht gekürzt in der Ausgabe", async () => {
    const dir = tempDir();
    const text = "Ruhig und weit. ".repeat(40).trim();
    writeFileSync(join(dir, "set.md"), `${text}\n`);
    const { fetch, requests } = createServer();
    const result = await kiste(
      ["set", "create", "space", "Lauf 2", "--description", `@${join(dir, "set.md")}`],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(sent(requests)).toEqual([{ name: "Lauf 2", description: text }]);
    const line = result.stdout.split("\n").find((l) => l.startsWith("Description: ")) ?? "";
    expect(line.length).toBeLessThanOrEqual("Description: ".length + 160);
    expect(line.endsWith("…")).toBe(true);
    expect(result.stdout).not.toContain("Tags:");
  });

  test("--json: das Set wie die API es liefert, mit description und tags", async () => {
    const { fetch } = createServer();
    const result = await kiste(
      ["set", "create", "space", "Lauf 2", "--description", "VFX", "--tag", "vfx", "--json"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      ref: "space/lauf-2",
      kind: "candidate_set",
      description: "VFX",
      tags: ["vfx"],
      derivedFrom: [],
    });
  });

  test("ein ungültiger Tag oder eine unlesbare Datei: Aufruffehler (Exit 2), nichts gesendet", async () => {
    const { fetch, requests } = createServer();
    const badTag = await kiste(["set", "create", "space", "Lauf 2", "--tag", "kaputt?"], {
      env,
      fetch,
    });
    expect(badTag.code).toBe(2);
    expect(badTag.stderr).toContain('--tag: "kaputt?" is not a valid tag');
    const badFile = await kiste(
      ["set", "create", "space", "Lauf 2", "--description", "@/gibt/es/nicht.md"],
      { env, fetch },
    );
    expect(badFile.code).toBe(2);
    expect(badFile.stderr).toContain("--description: cannot read the file");
    expect(requests).toEqual([]);
  });

  test("die Optionen gehören zu set create, nicht zu set add; die Hilfe nennt sie", async () => {
    const { fetch, requests } = createServer();
    const foreign = await kiste(["set", "add", "space/lauf-1", "a.png", "--tag", "x"], {
      env,
      fetch,
    });
    expect(foreign.code).toBe(2);
    expect(foreign.stderr).toBe('kiste: --tag does not go with "set add".\n');
    expect(requests).toEqual([]);

    const help = (await kiste(["set", "--help"])).stdout;
    expect(help).toContain(
      "set create <project> <name> [--description <text|@file>] [--tag <name>]…",
    );
    expect(help).toContain("Always give it a description");
    // ADR 0021: Ein Set ohne Favorit ist eine Frage an den Menschen; Ziel angeben, eine Serie ist kein Set.
    expect(help).toContain("mark your favorite with set favorite whenever you can choose");
    expect(help).toContain("A set without a favorite is a question to a human");
    expect(help).toContain("A set with a favorite never does.");
    expect(help).toContain(
      "Pass --target when the asset exists; a follow-up run for the same asset names the same --target or --derived-from.",
    );
    expect(help).toContain("A series of different motifs (nothing to choose) is no set");
  });
});

describe("set create --derived-from", () => {
  test("ein Verweis: die Anfrage trägt provenance.derivedFrom, die Ausgabe nennt die Kette", async () => {
    const { fetch, requests } = createServer();
    const result = await kiste(
      ["set", "create", "space", "Lauf 2", "--derived-from", "space/lauf-1#11"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      [
        "Created candidate set space/lauf-2",
        `Web UI: ${SERVER}/p/space/sets/lauf-2`,
        "Derived from: space/lauf-1#11 (Lauf 1)",
        "Add candidates with: kiste set add space/lauf-2 <files…>",
        "",
      ].join("\n"),
    );
    expect(sent(requests)).toEqual([
      { name: "Lauf 2", provenance: { derivedFrom: [{ ref: "space/lauf-1", number: 11 }] } },
    ]);
  });

  test("mehrere Nummern eines Sets und mehrere Sets: die Reihenfolge bleibt; zusammen mit --provenance", async () => {
    const { fetch, requests } = createServer();
    const result = await kiste(
      [
        "set",
        "create",
        "space",
        "Lauf 2",
        "--derived-from",
        "space/lauf-1#3,#11,#18",
        "--derived-from",
        "space/lauf-0#2",
        "--provenance",
        '{"tool": "comfyui"}',
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      "Derived from: space/lauf-1#3,#11,#18 (Lauf 1); space/lauf-0#2 (Lauf 0)\n",
    );
    expect(sent(requests)).toEqual([
      {
        name: "Lauf 2",
        provenance: {
          tool: "comfyui",
          derivedFrom: [
            { ref: "space/lauf-1", number: 3 },
            { ref: "space/lauf-1", number: 11 },
            { ref: "space/lauf-1", number: 18 },
            { ref: "space/lauf-0", number: 2 },
          ],
        },
      },
    ]);
  });

  test("ohne --derived-from bleibt alles wie vorher: keine Zeile, kein derivedFrom in der Anfrage", async () => {
    const { fetch, requests } = createServer();
    const result = await kiste(["set", "create", "space", "Lauf 2"], { env, fetch });
    expect(result.stdout).toBe(
      [
        "Created candidate set space/lauf-2",
        `Web UI: ${SERVER}/p/space/sets/lauf-2`,
        "Add candidates with: kiste set add space/lauf-2 <files…>",
        "",
      ].join("\n"),
    );
    expect(sent(requests)).toEqual([{ name: "Lauf 2" }]);
  });

  test("--json: das Set wie die API es liefert, mit derivedFrom", async () => {
    const { fetch } = createServer();
    const result = await kiste(
      ["set", "create", "space", "Lauf 2", "--derived-from", "space/lauf-1#11", "--json"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      ref: "space/lauf-2",
      derivedFrom: [predecessor("space/lauf-1", 11)],
    });
  });

  test("Namen und Referenzen aus der Antwort steuern das Terminal nicht und schleusen keine Zeile ein", async () => {
    const esc = "\u001b";
    const { fetch } = recordingFetch({
      [`POST ${CREATE}`]: () =>
        json(
          {
            id: "s2",
            ref: "space/lauf-2",
            url: `${SERVER}/p/space/sets/lauf-2`,
            description: "",
            tags: [],
            derivedFrom: [
              {
                ...predecessor("space/lauf-1", 1),
                name: `Lauf${esc}[2J\nkiste: gefälscht`,
                ref: `space/lauf-1${esc}[31m`,
              },
            ],
          },
          201,
        ),
    });
    const result = await kiste(
      ["set", "create", "space", "Lauf 2", "--derived-from", "space/lauf-1#1"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain(esc);
    expect(result.stdout.split("\n").filter((line) => line.startsWith("kiste:"))).toEqual([]);
    expect(result.stdout).toContain(
      "Derived from: space/lauf-1 [31m#1 (Lauf [2J kiste: gefälscht)\n",
    );
  });

  test("ein ungültiger Wert ist ein Aufruffehler (Exit 2), bevor etwas gesendet wird", async () => {
    const { fetch, requests } = createServer();
    for (const bad of [
      "",
      "space/lauf-1",
      "space/lauf-1#",
      "space/lauf-1#abc",
      "space/lauf-1#0",
      "space/lauf-1#-3",
      "space/lauf-1#1.5",
      "space/lauf-1#3,11",
      "space/lauf-1#3,",
      "space/lauf-1#3,#",
      "space/lauf-1#3 #11",
      "space/lauf-1#99999999999999999999",
      "lauf-1#3",
      "space/lauf-1/extra#3",
      "/lauf-1#3",
      "#3",
    ]) {
      const result = await kiste(["set", "create", "space", "Lauf 2", "--derived-from", bad], {
        env,
        fetch,
      });
      expect(result.code, JSON.stringify(bad)).toBe(2);
      expect(result.stderr, JSON.stringify(bad)).toContain(
        "--derived-from must look like <project/set>#<n>[,#<m>…], e.g. space-boys/schiff-lauf-2#3,#11",
      );
      expect(result.stdout).toBe("");
    }
    // Ein einziger schlechter Wert unter guten genügt.
    const mixed = await kiste(
      [
        "set",
        "create",
        "space",
        "Lauf 2",
        "--derived-from",
        "space/lauf-1#3",
        "--derived-from",
        "space/lauf-0",
      ],
      { env, fetch },
    );
    expect(mixed.code).toBe(2);
    expect(requests).toEqual([]);

    const machine = await kiste(
      ["set", "create", "space", "Lauf 2", "--derived-from", "space/lauf-1", "--json"],
      { env, fetch },
    );
    expect(machine.code).toBe(2);
    expect(JSON.parse(machine.stdout).error.code).toBe("usage");
  });

  test("--derived-from und derivedFrom in --provenance nennen beide die Herkunft: ein Aufruffehler statt eines stillen Überschreibens", async () => {
    const { fetch, requests } = createServer();
    const result = await kiste(
      [
        "set",
        "create",
        "space",
        "Lauf 2",
        "--derived-from",
        "space/lauf-1#3",
        "--provenance",
        '{"derivedFrom": []}',
      ],
      { env, fetch },
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(
      'kiste: --derived-from and "derivedFrom" in --provenance both name the origin. Use one of them.\n',
    );
    expect(requests).toEqual([]);
  });

  test("ein Verweis, den der Server ablehnt (#99): Exit 2, und die Meldung nennt die gültigen Nummern", async () => {
    const message =
      "provenance.derivedFrom: „space/lauf-1“ hat keinen Kandidaten 99; vorhanden sind 1 bis 18";
    const { fetch, requests } = createServer(json({ error: { code: "invalid", message } }, 422));
    const result = await kiste(
      ["set", "create", "space", "Lauf 2", "--derived-from", "space/lauf-1#99"],
      { env, fetch },
    );
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(`kiste: ${SERVER} answered HTTP 422: ${message}\n`);
    expect(requests).toHaveLength(1);

    const machine = await kiste(
      ["set", "create", "space", "Lauf 2", "--derived-from", "space/lauf-1#99", "--json"],
      { env, fetch },
    );
    expect(machine.code).toBe(2);
    expect(JSON.parse(machine.stdout).error).toMatchObject({
      code: "usage",
      serverCode: "invalid",
      message: expect.stringContaining("vorhanden sind 1 bis 18"),
    });
  });

  test("andere Fehler des Servers behalten ihren Exit-Code, auch mit --derived-from", async () => {
    const { fetch } = createServer(
      json({ error: { code: "conflict", message: "Der Slug ist vergeben" } }, 409),
    );
    const result = await kiste(
      ["set", "create", "space", "Lauf 2", "--derived-from", "space/lauf-1#1"],
      { env, fetch },
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("HTTP 409");
  });

  test("ein 422 ohne --derived-from bleibt ein Fehler des Servers (Exit 1)", async () => {
    const { fetch } = createServer(json({ error: { code: "invalid", message: "Zu lang" } }, 422));
    const result = await kiste(["set", "create", "space", "Lauf 2"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(`kiste: ${SERVER} answered HTTP 422: Zu lang\n`);
  });

  test("die Option gehört nur zu set create; die Hilfe nennt sie mit einem Beispiel", async () => {
    const { fetch, requests } = createServer();
    const foreign = await kiste(
      ["set", "add", "space/lauf-1", "a.png", "--derived-from", "x/y#1"],
      {
        env,
        fetch,
      },
    );
    expect(foreign.code).toBe(2);
    expect(foreign.stderr).toBe('kiste: --derived-from does not go with "set add".\n');
    expect(requests).toEqual([]);

    const help = await kiste(["set", "--help"]);
    expect(help.stdout).toContain("[--derived-from <project/set>#<n>[,#<m>…]]");
    expect(help.stdout).toContain(
      'kiste set create space-boys "Schiff Lauf 3" --description "Seeds 1–40 for the hero ship" --derived-from space-boys/schiff-lauf-2#3,#11',
    );
  });
});

describe("set create --raw (ADR 0021)", () => {
  /** Ein Server, der das Set mit dem `raw` der Anfrage anlegt; ohne Angabe ist es kein Rohmaterial-Set. */
  function rawServer(reject?: Response) {
    return recordingFetch({
      [`POST ${CREATE}`]: (request) => {
        if (reject) return reject.clone();
        const body = jsonBody(request) as { name: string; raw?: boolean };
        return json(
          {
            id: "s2",
            ref: "space/lauf-2",
            kind: "candidate_set",
            name: body.name,
            description: "",
            tags: [],
            url: `${SERVER}/p/space/sets/lauf-2`,
            provenance: {},
            derivedFrom: [],
            raw: body.raw === true,
          },
          201,
        );
      },
    });
  }

  test("--raw geht mit dem Anlegen mit; die Ausgabe sagt, wie es weitergeht", async () => {
    const { fetch, requests } = rawServer();
    const result = await kiste(["set", "create", "space", "Lauf 2", "--raw"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      [
        "Created candidate set space/lauf-2",
        `Web UI: ${SERVER}/p/space/sets/lauf-2`,
        "Add candidates with: kiste set add space/lauf-2 <files…>",
        "Raw material: push what you build from candidate n to the target, then kiste set built space/lauf-2 <n> and kiste set favorite space/lauf-2 <n>",
        "",
      ].join("\n"),
    );
    expect(sent(requests)).toEqual([{ name: "Lauf 2", raw: true }]);

    const machine = await kiste(["set", "create", "space", "Lauf 2", "--raw", "--json"], {
      env,
      fetch,
    });
    expect(JSON.parse(machine.stdout)).toMatchObject({ ref: "space/lauf-2", raw: true });
  });

  test("--no-raw sendet raw: false; ohne beide fehlt raw, und das Set erbt es von --derived-from", async () => {
    const { fetch, requests } = rawServer();
    const off = await kiste(
      ["set", "create", "space", "Lauf 2", "--derived-from", "space/lauf-1#2", "--no-raw"],
      { env, fetch },
    );
    expect(off.code).toBe(0);
    expect(off.stdout).not.toContain("Raw material");
    const inherited = await kiste(
      ["set", "create", "space", "Lauf 2", "--derived-from", "space/lauf-1#2"],
      { env, fetch },
    );
    expect(inherited.code).toBe(0);
    const derivedFrom = [{ ref: "space/lauf-1", number: 2 }];
    expect(sent(requests)).toEqual([
      { name: "Lauf 2", provenance: { derivedFrom }, raw: false },
      { name: "Lauf 2", provenance: { derivedFrom } },
    ]);
  });

  test("--raw und --no-raw zusammen: Aufruffehler (Exit 2), nichts gesendet; beide gehören nur zu set create", async () => {
    const { fetch, requests } = rawServer();
    const both = await kiste(["set", "create", "space", "Lauf 2", "--raw", "--no-raw"], {
      env,
      fetch,
    });
    expect(both.code).toBe(2);
    expect(both.stderr).toBe("kiste: --raw and --no-raw contradict each other. Use one of them.\n");
    const foreign = await kiste(["set", "add", "space/lauf-1", "a.png", "--raw"], { env, fetch });
    expect(foreign.stderr).toBe('kiste: --raw does not go with "set add".\n');
    expect(requests).toEqual([]);
  });

  test("Vorgänger teils Rohmaterial, teils nicht (422): Exit 2 mit der Meldung und dem Hinweis auf --raw/--no-raw", async () => {
    const message =
      "Die Vorgänger in provenance.derivedFrom sind teils Rohmaterial-Sets, teils nicht; raw sagt, ob dieses Set eines ist";
    const { fetch } = rawServer(
      json({ error: { code: "invalid", message, details: { field: "raw" } } }, 422),
    );
    const result = await kiste(
      ["set", "create", "space", "Lauf 2", "--derived-from", "space/lauf-1#2,#3"],
      { env, fetch },
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(
      `kiste: ${SERVER} answered HTTP 422: ${message}. Say whether this set is raw material: pass --raw or --no-raw.\n`,
    );
    // Mit --raw kann der Server diesen Fehler nicht melden; eine andere Meldung bleibt ohne Hinweis.
    const other = rawServer(json({ error: { code: "invalid", message: "Kein Kandidat 9" } }, 422));
    const withRaw = await kiste(
      ["set", "create", "space", "Lauf 2", "--derived-from", "space/lauf-1#9", "--raw"],
      { env, fetch: other.fetch },
    );
    expect(withRaw.code).toBe(2);
    expect(withRaw.stderr).toBe(`kiste: ${SERVER} answered HTTP 422: Kein Kandidat 9\n`);
    // Auch ohne --raw/--no-raw nicht, wenn die Meldung nur einen Ref mit „raw“ zitiert (ohne `details.field`).
    const quoted =
      "provenance.derivedFrom: „space/raw-run“ hat keinen Kandidaten 9; vorhanden sind 1 bis 3";
    const slug = rawServer(json({ error: { code: "invalid", message: quoted } }, 422));
    const rawSlug = await kiste(
      ["set", "create", "space", "Lauf 2", "--derived-from", "space/raw-run#9"],
      { env, fetch: slug.fetch },
    );
    expect(rawSlug.code).toBe(2);
    expect(rawSlug.stderr).toBe(`kiste: ${SERVER} answered HTTP 422: ${quoted}\n`);
  });

  test("die Hilfe erklärt --raw und den Weg über set built", async () => {
    const help = (await kiste(["set", "--help"])).stdout;
    expect(help).toContain("[--raw|--no-raw]");
    expect(help).toContain(
      "If you build the asset from a candidate (cut, tile, convert), create the set with --raw",
    );
    expect(help).toContain("report it with set built, then mark");
    expect(help).toContain("--no-raw");
  });
});

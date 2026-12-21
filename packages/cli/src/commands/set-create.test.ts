import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CandidateSet } from "@quirkfish/kiste-api";
import { describe, expect, test } from "vitest";
import { json, kiste, type Recorded, recordingFetch, SERVER, TOKEN, tempDir } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";
const CREATE = `${API}/projects/space/candidate-sets`;

const jsonBody = (request: Recorded | undefined) => JSON.parse(request?.body.toString() || "null");

const NAMES: Record<string, string> = { "space/run-1": "Run 1", "space/run-0": "Run 0" };

/** A predecessor as the server returns it in the new set's `derivedFrom`. */
const predecessor = (ref: string, number: number): CandidateSet["derivedFrom"][number] => ({
  assetId: `id-${ref}`,
  ref,
  number,
  name: NAMES[ref] ?? ref,
  url: `${SERVER}/p/${ref.replace("/", "/sets/")}?c=${number}`,
});

/**
 * A server that creates a set and returns the chain the request names (`provenance.derivedFrom`), as the real one does
 * after its check. With `reject` it answers with an error instead.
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
          ref: "space/run-2",
          kind: "candidate_set",
          name: body.name,
          description: body.description ?? "",
          tags: [...(body.tags ?? [])].sort(),
          url: `${SERVER}/p/space/sets/run-2`,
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
  test("both go along with creation in one request; the output names them", async () => {
    const { fetch, requests } = createServer();
    const result = await kiste(
      [
        "set",
        "create",
        "space",
        "UI Ready",
        "--description",
        "Confirmation sound when the level is ready",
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
        "Created candidate set space/run-2",
        `Web UI: ${SERVER}/p/space/sets/run-2`,
        "Description: Confirmation sound when the level is ready",
        "Tags: arcade, sound/ui",
        "Add candidates with: kiste set add space/run-2 <files…>",
        "",
      ].join("\n"),
    );
    // Normalised and without duplicates, as on the server.
    expect(sent(requests)).toEqual([
      {
        name: "UI Ready",
        description: "Confirmation sound when the level is ready",
        tags: ["sound/ui", "arcade"],
      },
    ]);
  });

  test("--description @file reads the file; a long description is shortened in the output", async () => {
    const dir = tempDir();
    const text = "Calm and wide. ".repeat(40).trim();
    writeFileSync(join(dir, "set.md"), `${text}\n`);
    const { fetch, requests } = createServer();
    const result = await kiste(
      ["set", "create", "space", "Run 2", "--description", `@${join(dir, "set.md")}`],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(sent(requests)).toEqual([{ name: "Run 2", description: text }]);
    const line = result.stdout.split("\n").find((l) => l.startsWith("Description: ")) ?? "";
    expect(line.length).toBeLessThanOrEqual("Description: ".length + 160);
    expect(line.endsWith("…")).toBe(true);
    expect(result.stdout).not.toContain("Tags:");
  });

  test("--json: the set as the API returns it, with description and tags", async () => {
    const { fetch } = createServer();
    const result = await kiste(
      ["set", "create", "space", "Run 2", "--description", "VFX", "--tag", "vfx", "--json"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      ref: "space/run-2",
      kind: "candidate_set",
      description: "VFX",
      tags: ["vfx"],
      derivedFrom: [],
    });
  });

  test("an invalid tag or an unreadable file: usage error (exit 2), nothing sent", async () => {
    const { fetch, requests } = createServer();
    const badTag = await kiste(["set", "create", "space", "Run 2", "--tag", "broken?"], {
      env,
      fetch,
    });
    expect(badTag.code).toBe(2);
    expect(badTag.stderr).toContain('--tag: "broken?" is not a valid tag');
    const badFile = await kiste(
      ["set", "create", "space", "Run 2", "--description", "@/does/not/exist.md"],
      { env, fetch },
    );
    expect(badFile.code).toBe(2);
    expect(badFile.stderr).toContain("--description: cannot read the file");
    expect(requests).toEqual([]);
  });

  test("the options belong to set create, not to set add; the help names them", async () => {
    const { fetch, requests } = createServer();
    const foreign = await kiste(["set", "add", "space/run-1", "a.png", "--tag", "x"], {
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
    // ADR 0021: a set without a favorite is a question to the human; give the target, a series is not a set.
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
  test("one reference: the request carries provenance.derivedFrom, the output names the chain", async () => {
    const { fetch, requests } = createServer();
    const result = await kiste(
      ["set", "create", "space", "Run 2", "--derived-from", "space/run-1#11"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      [
        "Created candidate set space/run-2",
        `Web UI: ${SERVER}/p/space/sets/run-2`,
        "Derived from: space/run-1#11 (Run 1)",
        "Add candidates with: kiste set add space/run-2 <files…>",
        "",
      ].join("\n"),
    );
    expect(sent(requests)).toEqual([
      { name: "Run 2", provenance: { derivedFrom: [{ ref: "space/run-1", number: 11 }] } },
    ]);
  });

  test("several numbers of one set and several sets: the order stays; together with --provenance", async () => {
    const { fetch, requests } = createServer();
    const result = await kiste(
      [
        "set",
        "create",
        "space",
        "Run 2",
        "--derived-from",
        "space/run-1#3,#11,#18",
        "--derived-from",
        "space/run-0#2",
        "--provenance",
        '{"tool": "comfyui"}',
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      "Derived from: space/run-1#3,#11,#18 (Run 1); space/run-0#2 (Run 0)\n",
    );
    expect(sent(requests)).toEqual([
      {
        name: "Run 2",
        provenance: {
          tool: "comfyui",
          derivedFrom: [
            { ref: "space/run-1", number: 3 },
            { ref: "space/run-1", number: 11 },
            { ref: "space/run-1", number: 18 },
            { ref: "space/run-0", number: 2 },
          ],
        },
      },
    ]);
  });

  test("without --derived-from everything stays as before: no line, no derivedFrom in the request", async () => {
    const { fetch, requests } = createServer();
    const result = await kiste(["set", "create", "space", "Run 2"], { env, fetch });
    expect(result.stdout).toBe(
      [
        "Created candidate set space/run-2",
        `Web UI: ${SERVER}/p/space/sets/run-2`,
        "Add candidates with: kiste set add space/run-2 <files…>",
        "",
      ].join("\n"),
    );
    expect(sent(requests)).toEqual([{ name: "Run 2" }]);
  });

  test("--json: the set as the API returns it, with derivedFrom", async () => {
    const { fetch } = createServer();
    const result = await kiste(
      ["set", "create", "space", "Run 2", "--derived-from", "space/run-1#11", "--json"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      ref: "space/run-2",
      derivedFrom: [predecessor("space/run-1", 11)],
    });
  });

  test("names and references from the answer do not control the terminal and do not inject a line", async () => {
    const esc = "\u001b";
    const { fetch } = recordingFetch({
      [`POST ${CREATE}`]: () =>
        json(
          {
            id: "s2",
            ref: "space/run-2",
            url: `${SERVER}/p/space/sets/run-2`,
            description: "",
            tags: [],
            derivedFrom: [
              {
                ...predecessor("space/run-1", 1),
                name: `Run${esc}[2J\nkiste: forged`,
                ref: `space/run-1${esc}[31m`,
              },
            ],
          },
          201,
        ),
    });
    const result = await kiste(
      ["set", "create", "space", "Run 2", "--derived-from", "space/run-1#1"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain(esc);
    expect(result.stdout.split("\n").filter((line) => line.startsWith("kiste:"))).toEqual([]);
    expect(result.stdout).toContain("Derived from: space/run-1 [31m#1 (Run [2J kiste: forged)\n");
  });

  test("an invalid value is a usage error (exit 2) before anything is sent", async () => {
    const { fetch, requests } = createServer();
    for (const bad of [
      "",
      "space/run-1",
      "space/run-1#",
      "space/run-1#abc",
      "space/run-1#0",
      "space/run-1#-3",
      "space/run-1#1.5",
      "space/run-1#3,11",
      "space/run-1#3,",
      "space/run-1#3,#",
      "space/run-1#3 #11",
      "space/run-1#99999999999999999999",
      "run-1#3",
      "space/run-1/extra#3",
      "/run-1#3",
      "#3",
    ]) {
      const result = await kiste(["set", "create", "space", "Run 2", "--derived-from", bad], {
        env,
        fetch,
      });
      expect(result.code, JSON.stringify(bad)).toBe(2);
      expect(result.stderr, JSON.stringify(bad)).toContain(
        "--derived-from must look like <project/set>#<n>[,#<m>…], e.g. moonbase/ship-run-2#3,#11",
      );
      expect(result.stdout).toBe("");
    }
    // A single bad value among good ones is enough.
    const mixed = await kiste(
      [
        "set",
        "create",
        "space",
        "Run 2",
        "--derived-from",
        "space/run-1#3",
        "--derived-from",
        "space/run-0",
      ],
      { env, fetch },
    );
    expect(mixed.code).toBe(2);
    expect(requests).toEqual([]);

    const machine = await kiste(
      ["set", "create", "space", "Run 2", "--derived-from", "space/run-1", "--json"],
      { env, fetch },
    );
    expect(machine.code).toBe(2);
    expect(JSON.parse(machine.stdout).error.code).toBe("usage");
  });

  test("--derived-from and derivedFrom in --provenance both name the origin: a usage error instead of a silent overwrite", async () => {
    const { fetch, requests } = createServer();
    const result = await kiste(
      [
        "set",
        "create",
        "space",
        "Run 2",
        "--derived-from",
        "space/run-1#3",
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

  test("a reference the server rejects: exit 2, and the message names the valid numbers", async () => {
    const message =
      "provenance.derivedFrom: 'space/run-1' has no candidate 99; existing are 1 to 18";
    const { fetch, requests } = createServer(json({ error: { code: "invalid", message } }, 422));
    const result = await kiste(
      ["set", "create", "space", "Run 2", "--derived-from", "space/run-1#99"],
      { env, fetch },
    );
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(`kiste: ${SERVER} answered HTTP 422: ${message}\n`);
    expect(requests).toHaveLength(1);

    const machine = await kiste(
      ["set", "create", "space", "Run 2", "--derived-from", "space/run-1#99", "--json"],
      { env, fetch },
    );
    expect(machine.code).toBe(2);
    expect(JSON.parse(machine.stdout).error).toMatchObject({
      code: "usage",
      serverCode: "invalid",
      message: expect.stringContaining("existing are 1 to 18"),
    });
  });

  test("other server errors keep their exit code, also with --derived-from", async () => {
    const { fetch } = createServer(
      json({ error: { code: "conflict", message: "The slug is taken" } }, 409),
    );
    const result = await kiste(
      ["set", "create", "space", "Run 2", "--derived-from", "space/run-1#1"],
      { env, fetch },
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("HTTP 409");
  });

  test("a 422 without --derived-from stays a server error (exit 1)", async () => {
    const { fetch } = createServer(json({ error: { code: "invalid", message: "Too long" } }, 422));
    const result = await kiste(["set", "create", "space", "Run 2"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(`kiste: ${SERVER} answered HTTP 422: Too long\n`);
  });

  test("the option belongs only to set create; the help names it with an example", async () => {
    const { fetch, requests } = createServer();
    const foreign = await kiste(["set", "add", "space/run-1", "a.png", "--derived-from", "x/y#1"], {
      env,
      fetch,
    });
    expect(foreign.code).toBe(2);
    expect(foreign.stderr).toBe('kiste: --derived-from does not go with "set add".\n');
    expect(requests).toEqual([]);

    const help = await kiste(["set", "--help"]);
    expect(help.stdout).toContain("[--derived-from <project/set>#<n>[,#<m>…]]");
    expect(help.stdout).toContain(
      'kiste set create moonbase "Ship Run 3" --description "Seeds 1–40 for the hero ship" --derived-from moonbase/ship-run-2#3,#11',
    );
  });
});

describe("set create --raw (ADR 0021)", () => {
  /** A server that creates the set with the request's `raw`; without it, it is not a raw-material set. */
  function rawServer(reject?: Response) {
    return recordingFetch({
      [`POST ${CREATE}`]: (request) => {
        if (reject) return reject.clone();
        const body = jsonBody(request) as { name: string; raw?: boolean };
        return json(
          {
            id: "s2",
            ref: "space/run-2",
            kind: "candidate_set",
            name: body.name,
            description: "",
            tags: [],
            url: `${SERVER}/p/space/sets/run-2`,
            provenance: {},
            derivedFrom: [],
            raw: body.raw === true,
          },
          201,
        );
      },
    });
  }

  test("--raw goes along with creation; the output says how to continue", async () => {
    const { fetch, requests } = rawServer();
    const result = await kiste(["set", "create", "space", "Run 2", "--raw"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      [
        "Created candidate set space/run-2",
        `Web UI: ${SERVER}/p/space/sets/run-2`,
        "Add candidates with: kiste set add space/run-2 <files…>",
        "Raw material: push what you build from candidate n to the target, then kiste set built space/run-2 <n> and kiste set favorite space/run-2 <n>",
        "",
      ].join("\n"),
    );
    expect(sent(requests)).toEqual([{ name: "Run 2", raw: true }]);

    const machine = await kiste(["set", "create", "space", "Run 2", "--raw", "--json"], {
      env,
      fetch,
    });
    expect(JSON.parse(machine.stdout)).toMatchObject({ ref: "space/run-2", raw: true });
  });

  test("--no-raw sends raw: false; without either raw is missing, and the set inherits it from --derived-from", async () => {
    const { fetch, requests } = rawServer();
    const off = await kiste(
      ["set", "create", "space", "Run 2", "--derived-from", "space/run-1#2", "--no-raw"],
      { env, fetch },
    );
    expect(off.code).toBe(0);
    expect(off.stdout).not.toContain("Raw material");
    const inherited = await kiste(
      ["set", "create", "space", "Run 2", "--derived-from", "space/run-1#2"],
      { env, fetch },
    );
    expect(inherited.code).toBe(0);
    const derivedFrom = [{ ref: "space/run-1", number: 2 }];
    expect(sent(requests)).toEqual([
      { name: "Run 2", provenance: { derivedFrom }, raw: false },
      { name: "Run 2", provenance: { derivedFrom } },
    ]);
  });

  test("--raw and --no-raw together: usage error (exit 2), nothing sent; both belong only to set create", async () => {
    const { fetch, requests } = rawServer();
    const both = await kiste(["set", "create", "space", "Run 2", "--raw", "--no-raw"], {
      env,
      fetch,
    });
    expect(both.code).toBe(2);
    expect(both.stderr).toBe("kiste: --raw and --no-raw contradict each other. Use one of them.\n");
    const foreign = await kiste(["set", "add", "space/run-1", "a.png", "--raw"], { env, fetch });
    expect(foreign.stderr).toBe('kiste: --raw does not go with "set add".\n');
    expect(requests).toEqual([]);
  });

  test("predecessors partly raw material and partly not (422): exit 2 with the message and the hint about --raw/--no-raw", async () => {
    const message =
      "The predecessors in provenance.derivedFrom are partly raw-material sets and partly not; raw says whether this set is one";
    const { fetch } = rawServer(
      json({ error: { code: "invalid", message, details: { field: "raw" } } }, 422),
    );
    const result = await kiste(
      ["set", "create", "space", "Run 2", "--derived-from", "space/run-1#2,#3"],
      { env, fetch },
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(
      `kiste: ${SERVER} answered HTTP 422: ${message}. Say whether this set is raw material: pass --raw or --no-raw.\n`,
    );
    // With --raw the server cannot report this error; another message stays without a hint.
    const other = rawServer(json({ error: { code: "invalid", message: "No candidate 9" } }, 422));
    const withRaw = await kiste(
      ["set", "create", "space", "Run 2", "--derived-from", "space/run-1#9", "--raw"],
      { env, fetch: other.fetch },
    );
    expect(withRaw.code).toBe(2);
    expect(withRaw.stderr).toBe(`kiste: ${SERVER} answered HTTP 422: No candidate 9\n`);
    // Not without --raw/--no-raw either, if the message only quotes a ref with "raw" (without `details.field`).
    const quoted =
      "provenance.derivedFrom: 'space/raw-run' has no candidate 9; existing are 1 to 3";
    const slug = rawServer(json({ error: { code: "invalid", message: quoted } }, 422));
    const rawSlug = await kiste(
      ["set", "create", "space", "Run 2", "--derived-from", "space/raw-run#9"],
      { env, fetch: slug.fetch },
    );
    expect(rawSlug.code).toBe(2);
    expect(rawSlug.stderr).toBe(`kiste: ${SERVER} answered HTTP 422: ${quoted}\n`);
  });

  test("the help explains --raw and the way via set built", async () => {
    const help = (await kiste(["set", "--help"])).stdout;
    expect(help).toContain("[--raw|--no-raw]");
    expect(help).toContain(
      "If you build the asset from a candidate (cut, tile, convert), create the set with --raw",
    );
    expect(help).toContain("report it with set built, then mark");
    expect(help).toContain("--no-raw");
  });
});

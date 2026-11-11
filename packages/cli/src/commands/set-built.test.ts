// `kiste set built` (ADR 0021, #307): eine aus einem Kandidaten gebaute Version eines Rohmaterial-Sets melden.
import { describe, expect, test } from "vitest";
import { ASSET, json, kiste, type Recorded, recordingFetch, SERVER, TOKEN } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";
const BUILT = `${API}/candidate-sets/s1/built`;

const SET = {
  ...ASSET,
  id: "s1",
  ref: "space/durst-lauf-1",
  slug: "durst-lauf-1",
  name: "Durst, Lauf 1",
  kind: "candidate_set",
  status: null,
  currentVersion: 4,
  url: `${SERVER}/p/space/sets/durst-lauf-1`,
};

/** Das Ziel `space/durst`; `version` ist die Version der Wahl dort (`null`: keine Wahl oder nicht gebaut). */
const target = (version: number | null) => ({
  id: "a1",
  ref: "space/durst",
  name: "Durst",
  version,
  currentVersion: 5,
  url: `${SERVER}/p/space/a/durst${version === null ? "" : `?v=${version}`}`,
});

const rainer = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;

const decision = (kind: "picked" | "none", pick: number) => ({
  kind,
  pick: { number: pick, ref: "space/durst", version: null, url: null },
  favorite: 1,
  reasons: [],
  note: "",
  by: rainer,
  at: "2026-11-10T15:00:00.000Z",
});

/** Die Antwort von `PUT …/built`: das Rohmaterial-Set danach, der Kandidat, seine Version im Ziel und `isPick`. */
const answer = (fields: { number?: number; version?: number; isPick?: boolean; set?: object }) => ({
  set: {
    ...SET,
    raw: true,
    favorite: null,
    pick: null,
    target: target(null),
    decision: null,
    ...fields.set,
  },
  number: fields.number ?? 2,
  version: fields.version ?? 5,
  isPick: fields.isPick ?? false,
});

const bodyOf = (request: Recorded | undefined) => JSON.parse(request?.body.toString() || "null");

/** Ein Server mit dem Set `space/durst-lauf-1` (und dem Asset `space/durst`); `built` antwortet auf `PUT …/built`. */
function builtServer(built: (request: Recorded) => Response) {
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: (request) =>
      request.query.get("ref") === "space/durst"
        ? json({ ...ASSET, ref: "space/durst" })
        : json({ ...SET, ref: request.query.get("ref") }),
    [`PUT ${BUILT}`]: built,
  });
}

const run = (argv: string[], built: (request: Recorded) => Response) => {
  const server = builtServer(built);
  return kiste(["set", "built", ...argv], { env, fetch: server.fetch }).then((result) => ({
    ...result,
    requests: server.requests,
  }));
};

describe("set built", () => {
  test("meldet die Version; die Ausgabe nennt Ziel und Version und, ohne Wahl, set favorite als nächsten Schritt", async () => {
    const result = await run(["space/durst-lauf-1", "2"], (request) =>
      json(answer({ number: bodyOf(request).number })),
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      [
        "Built: candidate #2 of space/durst-lauf-1 is space/durst version 5.",
        "Next, mark it as your favorite to make it the pick: kiste set favorite space/durst-lauf-1 2",
        `Web UI: ${SERVER}/p/space/sets/durst-lauf-1`,
        "",
      ].join("\n"),
    );
    const put = result.requests.find((r) => r.method === "PUT");
    // Ohne --asset und --version: nur die Nummer; der Server nimmt das Ziel des Sets und dessen aktuelle Version.
    expect(bodyOf(put)).toEqual({ number: 2 });
    expect(put?.headers.get("idempotency-key")).toMatch(/^[0-9a-f]{32}$/);
  });

  test("--asset, --version und --idempotency-key gehen mit; --json ist die Antwort der API", async () => {
    const body = answer({ number: 1, version: 3, set: { target: target(null) } });
    const result = await run(
      [
        "space/durst-lauf-1",
        "1",
        "--asset",
        "space/durst",
        "--version",
        "3",
        "--idempotency-key",
        "built-1",
        "--json",
      ],
      () => json(body),
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(body);
    const put = result.requests.find((r) => r.method === "PUT");
    expect(bodyOf(put)).toEqual({ number: 1, asset: "space/durst", version: 3 });
    expect(put?.headers.get("idempotency-key")).toBe("built-1");
  });

  test("isPick und die Entscheidung bestimmen den Hinweis: Wahl, anders gewählt, noch der eigene Favorit, keiner passt", async () => {
    const cases: [ReturnType<typeof answer>, string][] = [
      [
        answer({ isPick: true, set: { favorite: 2, pick: 2, target: target(5) } }),
        "It is the pick of the set.\n",
      ],
      [
        answer({
          number: 3,
          isPick: true,
          set: { favorite: 1, pick: 3, target: target(5), decision: decision("picked", 3) },
        }),
        'It is the pick of the set. If kiste feedback shows an open thread "Gewählt: #3 …" on it, resolve it: kiste comment --resolve <id>.\n',
      ],
      [
        answer({ set: { favorite: 1, pick: 3, decision: decision("picked", 3) } }),
        "A human has picked candidate #3 in the meantime, not #2; see kiste feedback.\n",
      ],
      [
        answer({ set: { favorite: 1, pick: 1, target: target(4) } }),
        "The pick of the set is still #1, your favorite. To recommend this one instead: kiste set favorite space/durst-lauf-1 2\n",
      ],
      [
        answer({ set: { favorite: 1, pick: 1, decision: decision("none", 1) } }),
        "A human decided that no candidate of the set fits; see kiste feedback.\n",
      ],
    ];
    for (const [body, line] of cases) {
      const result = await run(["space/durst-lauf-1", String(body.number)], () => json(body));
      expect(result.code, line).toBe(0);
      expect(result.stdout, line).toContain(
        `Built: candidate #${body.number} of space/durst-lauf-1 is space/durst version 5.\n${line}`,
      );
    }
  });

  test("Fehler des Servers: Exit 1 mit Hinweis; ein falsches Argument (target_mismatch, invalid): Exit 2", async () => {
    for (const [code, status, exit, hint] of [
      ["agent_only", 403, 1, "Only agent tokens report built versions"],
      ["set_not_raw", 409, 1, 'create the set with "kiste set create … --raw"'],
      ["version_taken", 409, 1, "belongs to a candidate of another set"],
      ["target_moved", 409, 1, "now lives in another project"],
      ["target_mismatch", 422, 2, "Leave --asset out or name the target"],
      ["invalid", 422, 2, "Kandidat 9 gibt es nicht"],
    ] as const) {
      const result = await run(["space/durst-lauf-1", "9"], () =>
        json({ error: { code, message: "Kandidat 9 gibt es nicht" } }, status),
      );
      expect(result.code, code).toBe(exit);
      expect(result.stderr, code).toContain(hint);
      expect(result.stdout, code).toBe("");
    }
    const machine = await run(["space/durst-lauf-1", "1", "--asset", "space/anker", "--json"], () =>
      json({ error: { code: "target_mismatch", message: "Nicht das Ziel" } }, 422),
    );
    expect(machine.code).toBe(2);
    expect(JSON.parse(machine.stdout).error).toMatchObject({
      code: "usage",
      serverCode: "target_mismatch",
    });
  });

  test("falsche Aufrufe: Aufruffehler (Exit 2), nichts gesendet; ein Asset statt eines Sets: Exit 1", async () => {
    const { fetch, requests } = builtServer(() => json(answer({})));
    for (const argv of [
      ["set", "built", "space/durst-lauf-1"],
      ["set", "built", "space/durst-lauf-1", "0"],
      ["set", "built", "space/durst-lauf-1", "zwei"],
      ["set", "built", "space/durst-lauf-1", "1", "2"],
      ["set", "built", "durst-lauf-1", "1"],
      ["set", "built", "space/durst-lauf-1", "1", "--asset", "durst"],
      ["set", "built", "space/durst-lauf-1", "1", "--version", "0"],
      ["set", "built", "space/durst-lauf-1", "1", "--version", "drei"],
      ["set", "built", "space/durst-lauf-1", "1", "--idempotency-key", "mit leerzeichen"],
    ]) {
      expect((await kiste(argv, { env, fetch })).code, argv.join(" ")).toBe(2);
    }
    expect(requests).toEqual([]);
    const asset = await kiste(["set", "built", "space/durst", "1"], { env, fetch });
    expect(asset.code).toBe(1);
    expect(asset.stderr).toContain("is an asset, not a candidate set");
    expect(requests.filter((r) => r.method === "PUT")).toEqual([]);
  });

  test("die Optionen gehören zu set built, und es nimmt keine anderen an", async () => {
    const { fetch, requests } = builtServer(() => json(answer({})));
    const tag = await kiste(["set", "built", "space/durst-lauf-1", "1", "--tag", "x"], {
      env,
      fetch,
    });
    expect(tag.stderr).toBe('kiste: --tag does not go with "set built".\n');
    const version = await kiste(["set", "favorite", "space/durst-lauf-1", "1", "--version", "2"], {
      env,
      fetch,
    });
    expect(version.stderr).toBe('kiste: --version does not go with "set favorite".\n');
    expect(requests).toEqual([]);
  });

  test("die Hilfe erklärt den Ablauf eines Rohmaterial-Sets und die Fehler", async () => {
    const { stdout } = await kiste(["set", "--help"]);
    for (const text of [
      "set built <project/set> <number> [--asset <project/asset>] [--version <n>] [--idempotency-key <key>]",
      "Report a version you built from a candidate of a raw-material set (set create --raw; agent tokens only).",
      '\'{"sources": ["<project/set>#<n>"]}\'), report it here, then mark the candidate with set favorite.',
      "a favorite only for a built candidate (exit 1, not_built)",
      'kiste feedback shows "Pick: #3 (not built yet)"',
      "kiste comment --resolve <id>",
      "set_not_raw",
      "target_mismatch",
      "version_taken",
    ]) {
      expect(stdout, text).toContain(text);
    }
  });
});

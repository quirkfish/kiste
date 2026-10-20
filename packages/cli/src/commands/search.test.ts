import { describe, expect, test } from "vitest";
import { ASSET, json, kiste, recordingFetch, SERVER, TOKEN } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };

const hits = [
  {
    ...ASSET,
    ref: "space/anker",
    name: "Anker",
    description: "Schwerer Anker\naus Eisen",
    tags: ["stil/lowpoly", "schiff"],
    openComments: 2,
  },
  {
    ...ASSET,
    ref: "space/rumpf",
    name: "Rumpf mit\u001b[31m Farbe\nzweite Zeile",
    type: "image",
    status: null,
    currentVersion: null,
  },
];

function searchServer(result: unknown = { items: hits }) {
  return recordingFetch({ "GET /api/v1/search": () => json(result) });
}

describe("search", () => {
  test("Tabelle mit ausgerichteten Spalten; die Suche geht als Abfrage an den Server", async () => {
    const { fetch, requests } = searchServer();
    const result = await kiste(["search", "anker"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      [
        "REF          TYPE   STATUS  VERSION  COMMENTS  TAGS                 NAME",
        "space/anker  model  draft   v2       2         stil/lowpoly,schiff  Anker",
        // Die Beschreibung steht einzeilig unter ihrer Zeile; ohne Beschreibung entfällt sie.
        "  Schwerer Anker aus Eisen",
        // Steuerzeichen aus Namen werden unschädlich gemacht: kein ESC, kein Zeilenumbruch.
        "space/rumpf  image  -       -        0                              Rumpf mit [31m Farbe zweite Zeile",
        "",
      ].join("\n"),
    );
    expect(result.stdout).not.toContain("\u001b");
    expect(result.stderr).toBe("");
    expect(requests).toHaveLength(1);
    expect(Object.fromEntries(requests[0]?.query ?? [])).toEqual({ q: "anker" });
  });

  test("mehrere Wörter sind eine Suche; alle Filter und das Limit gehen mit", async () => {
    const { fetch, requests } = searchServer();
    await kiste(
      [
        "search",
        "blaues",
        "schiff",
        "--project",
        "space",
        "--type",
        "model",
        "--status",
        "review",
        "--tag",
        "stil",
        "--limit",
        "5",
      ],
      { env, fetch },
    );
    expect(Object.fromEntries(requests[0]?.query ?? [])).toEqual({
      q: "blaues schiff",
      project: "space",
      type: "model",
      status: "review",
      tag: "stil",
      limit: "5",
    });
  });

  test("--any, --sort und --kind gehen als match, sort und kind an den Server; sonst fehlen sie in der Abfrage", async () => {
    const { fetch, requests } = searchServer();
    await kiste(["search", "ruhig", "weltraum", "--type", "audio", "--any", "--sort", "approved"], {
      env,
      fetch,
    });
    expect(Object.fromEntries(requests[0]?.query ?? [])).toEqual({
      q: "ruhig weltraum",
      type: "audio",
      match: "any",
      sort: "approved",
    });
    await kiste(["search", "x", "--kind", "any", "--sort", "name"], { env, fetch });
    expect(Object.fromEntries(requests[1]?.query ?? [])).toEqual({
      q: "x",
      kind: "any",
      sort: "name",
    });
    await kiste(["search", "x", "--kind", "candidate_set"], { env, fetch });
    expect(Object.fromEntries(requests[2]?.query ?? [])).toEqual({
      q: "x",
      kind: "candidate_set",
    });
    // Jede Sortierung der API geht durch.
    for (const sort of ["relevance", "created", "updated", "name", "approved"]) {
      await kiste(["search", "--sort", sort], { env, fetch });
      expect(requests.at(-1)?.query.get("sort")).toBe(sort);
    }
  });

  test("die Beschreibung ist gekürzt und einzeilig; Sets stehen als `set` in der Spalte TYPE (--kind any)", async () => {
    const long = "Ruhige Hintergrundmusik. ".repeat(20);
    const result = await kiste(["search", "--kind", "any"], {
      env,
      fetch: searchServer({
        items: [
          { ...ASSET, ref: "space/weite", name: "Weite", type: "audio", description: long },
          {
            ...ASSET,
            ref: "space/lauf-1",
            kind: "candidate_set",
            type: "other",
            name: "Lauf 1",
            status: null,
            currentVersion: 12,
            description: "Sieben Seeds\u001b[31m rot",
          },
        ],
      }).fetch,
    }).then((r) => r.stdout.split("\n"));
    expect(result[0]).toMatch(/^REF\s+TYPE\s+STATUS\s+VERSION\s+COMMENTS\s+TAGS\s+NAME$/);
    expect(result[1]).toMatch(/^space\/weite\s+audio\s+draft\s+v2\s+0\s+Weite$/);
    const excerpt = result[2] ?? "";
    expect(excerpt.startsWith("  Ruhige Hintergrundmusik. Ruhige")).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(2 + 160);
    expect(excerpt.endsWith("…")).toBe(true);
    expect(result[3]).toMatch(/^space\/lauf-1\s+set\s+-\s+v12\s+0\s+Lauf 1$/);
    // Steuerzeichen aus der Beschreibung werden unschädlich gemacht.
    expect(result[4]).toBe("  Sieben Seeds [31m rot");
    expect(result.join("\n")).not.toContain("\u001b");
  });

  test("--json: Beschreibung und Tags der Treffer stehen im Dokument, genau eins", async () => {
    const result = await kiste(["search", "anker", "--any", "--json"], {
      env,
      fetch: searchServer().fetch,
    });
    // `JSON.parse` des ganzen stdout: gäbe es ein zweites Dokument oder Text dazu, scheiterte es.
    const document = JSON.parse(result.stdout);
    expect(document.items[0]).toMatchObject({
      description: "Schwerer Anker\naus Eisen",
      tags: ["stil/lowpoly", "schiff"],
    });
    expect(result.stderr).toBe("");
  });

  test("--help rät zu Stichwörtern statt Sätzen und nennt --any, --sort und --kind", async () => {
    const help = (await kiste(["search", "--help"])).stdout.replace(/\s+/g, " ");
    for (const text of [
      "not a sentence: filler words count as words, too",
      "--any",
      "--sort <sort>",
      "relevance, created, updated, name, approved",
      "--kind <kind>",
      "asset, candidate_set, any",
      'kiste search "ruhig weltraum" --type audio --any --sort approved',
    ]) {
      expect(help).toContain(text);
    }
    expect(help).not.toContain("Candidate sets are not listed");
  });

  test("ohne Begriff: nur die Filter, ohne `q`", async () => {
    const { fetch, requests } = searchServer();
    const result = await kiste(["search", "--tag", "schiff"], { env, fetch });
    expect(result.code).toBe(0);
    expect(Object.fromEntries(requests[0]?.query ?? [])).toEqual({ tag: "schiff" });
  });

  test("--json: die Antwort der API unverändert, auch mit nextCursor", async () => {
    const body = { items: hits, nextCursor: "abc" };
    const result = await kiste(["search", "x", "--json"], { env, fetch: searchServer(body).fetch });
    expect(JSON.parse(result.stdout)).toEqual(body);
    expect(result.stderr).toBe("");
  });

  test("weitere Treffer: ein Hinweis unter der Tabelle", async () => {
    const result = await kiste(["search", "x"], {
      env,
      fetch: searchServer({ items: hits, nextCursor: "abc" }).fetch,
    });
    expect(result.stdout).toContain(
      "More assets match: narrow the search, or raise --limit (up to 200).",
    );
  });

  test("keine Treffer", async () => {
    const result = await kiste(["search", "nichts"], {
      env,
      fetch: searchServer({ items: [] }).fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("No assets found.\n");
  });

  test.each([
    [
      ["search", "--type", "foto"],
      /--type must be one of image, model, video, audio, text, other, not "foto"/,
    ],
    [["search", "--status", "fertig"], /--status must be one of draft, review, approved, rejected/],
    [["search", "--limit", "0"], /--limit must be a whole number from 1 to 200/],
    [["search", "--limit", "201"], /--limit must be a whole number from 1 to 200/],
    [["search", "--limit", "viele"], /--limit must be a whole number/],
    [
      ["search", "--sort", "beliebt"],
      /--sort must be one of relevance, created, updated, name, approved, not "beliebt"/,
    ],
    [["search", "--kind", "sets"], /--kind must be one of asset, candidate_set, any, not "sets"/],
    [["search", "--any=ja"], /--any/],
    [["search", "--projekt", "x"], /Unknown option/],
  ])("Aufruffehler %j: Exit 2, ohne Anfrage", async (argv, message) => {
    const { fetch, requests } = searchServer();
    const result = await kiste(argv, { env, fetch });
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(message);
    expect(requests).toEqual([]);
  });

  test("Serverfehler: Exit 1, das Token steht nicht in der Ausgabe", async () => {
    const { fetch } = recordingFetch({
      "GET /api/v1/search": () => json({ error: { code: "x", message: `Bearer ${TOKEN}` } }, 500),
    });
    const result = await kiste(["search", "x"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
  });
});

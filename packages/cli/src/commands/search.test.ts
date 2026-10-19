import { describe, expect, test } from "vitest";
import { ASSET, json, kiste, recordingFetch, SERVER, TOKEN } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };

const hits = [
  {
    ...ASSET,
    ref: "space/anker",
    name: "Anker",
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

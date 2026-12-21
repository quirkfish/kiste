import { describe, expect, test } from "vitest";
import { ASSET, json, kiste, recordingFetch, SERVER, TOKEN } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };

const hits = [
  {
    ...ASSET,
    ref: "space/anchor",
    name: "Anchor",
    description: "Heavy anchor\nmade of iron",
    tags: ["style/lowpoly", "ship"],
    openComments: 2,
  },
  {
    ...ASSET,
    ref: "space/hull",
    name: "Hull with\u001b[31m colour\nsecond line",
    type: "image",
    status: null,
    currentVersion: null,
  },
];

function searchServer(result: unknown = { items: hits }) {
  return recordingFetch({ "GET /api/v1/search": () => json(result) });
}

describe("search", () => {
  test("table with aligned columns; the search goes to the server as a query", async () => {
    const { fetch, requests } = searchServer();
    const result = await kiste(["search", "anchor"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      [
        "REF           TYPE   STATUS  VERSION  COMMENTS  TAGS                NAME",
        "space/anchor  model  draft   v2       2         style/lowpoly,ship  Anchor",
        // The description is on one line below its row; without a description it is left out.
        "  Heavy anchor made of iron",
        // Control characters from names are defused: no ESC, no line break.
        "space/hull    image  -       -        0                             Hull with [31m colour second line",
        "",
      ].join("\n"),
    );
    expect(result.stdout).not.toContain("\u001b");
    expect(result.stderr).toBe("");
    expect(requests).toHaveLength(1);
    expect(Object.fromEntries(requests[0]?.query ?? [])).toEqual({ q: "anchor" });
  });

  test("several words are one search; all filters and the limit go along", async () => {
    const { fetch, requests } = searchServer();
    await kiste(
      [
        "search",
        "blue",
        "ship",
        "--project",
        "space",
        "--type",
        "model",
        "--status",
        "review",
        "--tag",
        "style",
        "--limit",
        "5",
      ],
      { env, fetch },
    );
    expect(Object.fromEntries(requests[0]?.query ?? [])).toEqual({
      q: "blue ship",
      project: "space",
      type: "model",
      status: "review",
      tag: "style",
      limit: "5",
    });
  });

  test("--any, --sort and --kind go to the server as match, sort and kind; otherwise they are missing from the query", async () => {
    const { fetch, requests } = searchServer();
    await kiste(["search", "calm", "space", "--type", "audio", "--any", "--sort", "approved"], {
      env,
      fetch,
    });
    expect(Object.fromEntries(requests[0]?.query ?? [])).toEqual({
      q: "calm space",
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
    // Every sort order of the API goes through.
    for (const sort of ["relevance", "created", "version", "updated", "name", "approved"]) {
      await kiste(["search", "--sort", sort], { env, fetch });
      expect(requests.at(-1)?.query.get("sort")).toBe(sort);
    }
  });

  test("the description is shortened and on one line; sets appear as `set` in the TYPE column (--kind any)", async () => {
    const long = "Calm background music. ".repeat(20);
    const result = await kiste(["search", "--kind", "any"], {
      env,
      fetch: searchServer({
        items: [
          { ...ASSET, ref: "space/expanse", name: "Expanse", type: "audio", description: long },
          {
            ...ASSET,
            ref: "space/run-1",
            kind: "candidate_set",
            type: "other",
            name: "Run 1",
            status: null,
            currentVersion: 12,
            description: "Seven seeds\u001b[31m red",
          },
        ],
      }).fetch,
    }).then((r) => r.stdout.split("\n"));
    expect(result[0]).toMatch(/^REF\s+TYPE\s+STATUS\s+VERSION\s+COMMENTS\s+TAGS\s+NAME$/);
    expect(result[1]).toMatch(/^space\/expanse\s+audio\s+draft\s+v2\s+0\s+Expanse$/);
    const excerpt = result[2] ?? "";
    expect(excerpt.startsWith("  Calm background music. Calm")).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(2 + 160);
    expect(excerpt.endsWith("…")).toBe(true);
    expect(result[3]).toMatch(/^space\/run-1\s+set\s+-\s+v12\s+0\s+Run 1$/);
    // Control characters from the description are defused.
    expect(result[4]).toBe("  Seven seeds [31m red");
    expect(result.join("\n")).not.toContain("\u001b");
  });

  test("--json: description and tags of the hits are in the document, exactly one", async () => {
    const result = await kiste(["search", "anchor", "--any", "--json"], {
      env,
      fetch: searchServer().fetch,
    });
    // `JSON.parse` of the whole stdout: if there were a second document or text besides, it would fail.
    const document = JSON.parse(result.stdout);
    expect(document.items[0]).toMatchObject({
      description: "Heavy anchor\nmade of iron",
      tags: ["style/lowpoly", "ship"],
    });
    expect(result.stderr).toBe("");
  });

  test("--help advises keywords instead of sentences and names --any, --sort and --kind", async () => {
    const help = (await kiste(["search", "--help"])).stdout.replace(/\s+/g, " ");
    for (const text of [
      "not a sentence: filler words count as words, too",
      "--any",
      "--sort <sort>",
      "relevance, created, version, updated, name, approved",
      "--kind <kind>",
      "asset, candidate_set, any",
      'kiste search "calm space" --type audio --any --sort approved',
    ]) {
      expect(help).toContain(text);
    }
    expect(help).not.toContain("Candidate sets are not listed");
  });

  test("without a term: only the filters, without `q`", async () => {
    const { fetch, requests } = searchServer();
    const result = await kiste(["search", "--tag", "ship"], { env, fetch });
    expect(result.code).toBe(0);
    expect(Object.fromEntries(requests[0]?.query ?? [])).toEqual({ tag: "ship" });
  });

  test("--json: the API's answer unchanged, also with nextCursor", async () => {
    const body = { items: hits, nextCursor: "abc" };
    const result = await kiste(["search", "x", "--json"], { env, fetch: searchServer(body).fetch });
    expect(JSON.parse(result.stdout)).toEqual(body);
    expect(result.stderr).toBe("");
  });

  test("more hits: a hint below the table", async () => {
    const result = await kiste(["search", "x"], {
      env,
      fetch: searchServer({ items: hits, nextCursor: "abc" }).fetch,
    });
    expect(result.stdout).toContain(
      "More assets match: narrow the search, or raise --limit (up to 200).",
    );
  });

  test("no hits", async () => {
    const result = await kiste(["search", "nothing"], {
      env,
      fetch: searchServer({ items: [] }).fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("No assets found.\n");
  });

  test.each([
    [
      ["search", "--type", "photo"],
      /--type must be one of image, model, video, audio, text, other, not "photo"/,
    ],
    [["search", "--status", "done"], /--status must be one of draft, review, approved, rejected/],
    [["search", "--limit", "0"], /--limit must be a whole number from 1 to 200/],
    [["search", "--limit", "201"], /--limit must be a whole number from 1 to 200/],
    [["search", "--limit", "many"], /--limit must be a whole number/],
    [
      ["search", "--sort", "popular"],
      /--sort must be one of relevance, created, version, updated, name, approved, not "popular"/,
    ],
    [["search", "--kind", "sets"], /--kind must be one of asset, candidate_set, any, not "sets"/],
    [["search", "--any=yes"], /--any/],
    [["search", "--projects", "x"], /Unknown option/],
  ])("usage error %j: exit 2, without a request", async (argv, message) => {
    const { fetch, requests } = searchServer();
    const result = await kiste(argv, { env, fetch });
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(message);
    expect(requests).toEqual([]);
  });

  test("server error: exit 1, the token does not appear in the output", async () => {
    const { fetch } = recordingFetch({
      "GET /api/v1/search": () => json({ error: { code: "x", message: `Bearer ${TOKEN}` } }, 500),
    });
    const result = await kiste(["search", "x"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
  });
});

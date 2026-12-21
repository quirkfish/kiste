import { COMMENTS_MAX_PAGE_SIZE } from "@kiste/core";
import type { Comment } from "@quirkfish/kiste-api";
import { describe, expect, test } from "vitest";
import { ASSET, json, kiste, recordingFetch, SERVER, TOKEN, VERSION } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

const alex = { id: "u1", handle: "alex", name: "Alex", kind: "human" } as const;
const bot = { id: "u2", handle: "bot", name: "Bot", kind: "agent" } as const;

const v1 = {
  ...VERSION,
  id: "v1",
  number: 1,
  note: "first draft",
  creator: bot,
  createdAt: "2026-10-19T10:00:00.000Z",
  status: "approved",
};
const v2 = { ...VERSION, note: "bigger\nand bluer", creator: alex };

const comment = (overrides: Partial<Comment>): Comment => ({
  id: "c1",
  assetId: "a1",
  versionId: "v2",
  version: 2,
  parentId: null,
  author: alex,
  authorRole: "project_admin",
  system: null,
  body: "Please make it bigger",
  anchor: null,
  anchorPx: null,
  state: "open",
  mentions: [],
  resolvedBy: null,
  resolvedAt: null,
  resolvedInVersion: null,
  createdAt: "2026-10-19T12:00:00.000Z",
  editedAt: null,
  editedBy: null,
  ...overrides,
});

const comments = [
  comment({}),
  comment({
    id: "c2",
    parentId: "c1",
    state: null,
    author: bot,
    authorRole: "editor",
    body: "Will do.\n\u001b[2Jtomorrow",
    createdAt: "2026-10-19T12:05:00.000Z",
  }),
  comment({ id: "c3", version: 1, body: "One more point" }),
];

/** A predecessor as the server returns it in a set's `derivedFrom`. */
const predecessor = (ref: string, number: number, name: string) => ({
  assetId: `id-${ref}`,
  ref,
  number,
  name,
  url: `${SERVER}/p/${ref.replace("/", "/sets/")}?c=${number}`,
});

function showServer(
  options: {
    asset?: unknown;
    versions?: unknown[];
    comments?: unknown[];
    /** The set's chain (`GET /candidate-sets/a1`, only for a set). */
    derivedFrom?: unknown[];
    /** Favorite, pick, target and decision of the set (ADR 0020). */
    choice?: Record<string, unknown>;
  } = {},
) {
  return recordingFetch({
    [`GET ${API}/candidate-sets/a1`]: () =>
      json({
        ...ASSET,
        kind: "candidate_set",
        derivedFrom: options.derivedFrom ?? [],
        favorite: null,
        pick: null,
        target: null,
        decision: null,
        ...options.choice,
        candidates: [],
      }),
    [`GET ${API}/assets/by-ref`]: () =>
      json(
        options.asset ?? {
          ...ASSET,
          tags: ["ship", "style/lowpoly"],
          description: "The anchor\nof the fleet",
        },
      ),
    [`GET ${API}/assets/a1/versions`]: () => json({ items: options.versions ?? [v1, v2] }),
    [`GET ${API}/assets/a1/comments`]: () => json({ items: options.comments ?? comments }),
  });
}

describe("show", () => {
  test("asset, versions with the current one marked, open comments with replies", async () => {
    const { fetch, requests } = showServer();
    const result = await kiste(["show", "space/anchor"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      [
        "space/anchor  Anchor",
        "Kind:      asset, model",
        "Status:    draft (version 2)",
        "Tags:      ship, style/lowpoly",
        "Created:   2026-10-19 10:00 UTC",
        "Updated:   2026-10-19 11:30 UTC",
        "About:     The anchor of the fleet",
        "",
        "Versions (2):",
        "VERSION  STATUS    FILE        SIZE  BY     CREATED (UTC)     NOTE",
        "v1       approved  anchor.glb  5 B   @bot   2026-10-19 10:00  first draft",
        "v2*      draft     anchor.glb  5 B   @alex  2026-10-19 11:30  bigger and bluer",
        "",
        "Open comments (2):",
        "  v2  @alex (human, project_admin), 2026-10-19 12:00: Please make it bigger",
        "        @bot (agent, editor), 2026-10-19 12:05: Will do. [2Jtomorrow",
        "  v1  @alex (human, project_admin), 2026-10-19 12:00: One more point",
        "",
      ].join("\n"),
    );
    expect(result.stdout).not.toContain("\u001b");
    expect(result.stderr).toBe("");
    // The comments are limited to open ones, by the server, in large pages.
    const commentRequest = requests.find((r) => r.path.endsWith("/comments"));
    expect(Object.fromEntries(commentRequest?.query ?? [])).toEqual({
      state: "open",
      limit: String(COMMENTS_MAX_PAGE_SIZE),
    });
  });

  test("self-check: CHECKS column with passed/total, only if a version has checks", async () => {
    const checks = [
      { name: "triangles", pass: true, value: 1840 },
      { name: "scale", pass: false },
      { name: "uv", pass: true },
    ];
    const { fetch } = showServer({
      versions: [v1, { ...v2, metadata: { checks } }],
      comments: [],
    });
    const result = await kiste(["show", "space/anchor"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      [
        "VERSION  STATUS    CHECKS  FILE        SIZE  BY     CREATED (UTC)     NOTE",
        "v1       approved  -       anchor.glb  5 B   @bot   2026-10-19 10:00  first draft",
        "v2*      draft     2/3     anchor.glb  5 B   @alex  2026-10-19 11:30  bigger and bluer",
      ].join("\n"),
    );
  });

  test("open threads name their location (`@ x 0.61 · y 0.56`), threads without one nothing; the replies stay aligned", async () => {
    const { fetch } = showServer({
      comments: [
        comment({
          anchor: { kind: "point", x: 0.61, y: 0.56 },
          anchorPx: { x: 624, y: 573 },
        }),
        comment({
          id: "c2",
          parentId: "c1",
          state: null,
          author: bot,
          authorRole: "editor",
          body: "Will do.",
          createdAt: "2026-10-19T12:05:00.000Z",
        }),
        comment({ id: "c3", version: 1, body: "One more point" }),
        comment({
          id: "c4",
          body: "Check the line",
          anchor: { kind: "lines", from: 12, to: 14, quote: "const x = 1;" },
        }),
        comment({ id: "c5", body: "Transition", anchor: { kind: "time", from: 42, to: 48 } }),
      ],
    });
    const result = await kiste(["show", "space/anchor"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      [
        "Open comments (4):",
        "  v2  @alex (human, project_admin), 2026-10-19 12:00 @ x 0.61 · y 0.56: Please make it bigger",
        "        @bot (agent, editor), 2026-10-19 12:05: Will do.",
        "  v1  @alex (human, project_admin), 2026-10-19 12:00: One more point",
        "  v2  @alex (human, project_admin), 2026-10-19 12:00 @ lines 12-14: Check the line",
        "  v2  @alex (human, project_admin), 2026-10-19 12:00 @ 0:42-0:48: Transition",
        "",
      ].join("\n"),
    );
    // `--json` is unchanged: the threads as the API returns them, with anchor and pixels.
    const machine = await kiste(["show", "space/anchor", "--json"], { env, fetch });
    const [first] = JSON.parse(machine.stdout).comments;
    expect(first).toMatchObject({
      anchor: { kind: "point", x: 0.61, y: 0.56 },
      anchorPx: { x: 624, y: 573 },
    });
  });

  test("--help says how a location appears in the list and where to find pixels and quote", async () => {
    const help = (await kiste(["show", "--help"])).stdout.replace(/\s+/g, " ");
    expect(help).toContain("@ x 0.61 · y 0.56");
    expect(help).toContain("kiste feedback");
  });

  test("pages through all pages of open comments, nothing gets lost", async () => {
    // Three pages: thread c1 with reply c2 across the page boundary, then c3.
    const pages: Record<string, { items: Comment[]; nextCursor?: string }> = {
      "": { items: comments.slice(0, 1), nextCursor: "p2" },
      p2: { items: comments.slice(1, 2), nextCursor: "p3" },
      p3: { items: comments.slice(2) },
    };
    const { fetch, requests } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ASSET),
      [`GET ${API}/assets/a1/versions`]: () => json({ items: [v1, v2] }),
      [`GET ${API}/assets/a1/comments`]: (r) => json(pages[r.query.get("cursor") ?? ""]),
    });
    const result = await kiste(["show", "space/anchor"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      [
        "Open comments (2):",
        "  v2  @alex (human, project_admin), 2026-10-19 12:00: Please make it bigger",
        "        @bot (agent, editor), 2026-10-19 12:05: Will do. [2Jtomorrow",
        "  v1  @alex (human, project_admin), 2026-10-19 12:00: One more point",
      ].join("\n"),
    );
    const cursors = requests
      .filter((r) => r.path.endsWith("/comments"))
      .map((r) => [r.query.get("cursor"), r.query.get("state")]);
    expect(cursors).toEqual([
      [null, "open"],
      ["p2", "open"],
      ["p3", "open"],
    ]);
    const machine = await kiste(["show", "space/anchor", "--json"], { env, fetch });
    expect(JSON.parse(machine.stdout).comments.map((c: { id: string }) => c.id)).toEqual([
      "c1",
      "c2",
      "c3",
    ]);
  });

  test("--json: asset, versions and open comments as the API returns them", async () => {
    const result = await kiste(["show", "space/anchor", "--json"], {
      env,
      fetch: showServer().fetch,
    });
    const parsed = JSON.parse(result.stdout);
    expect(Object.keys(parsed)).toEqual(["asset", "versions", "comments"]);
    expect(parsed.asset.ref).toBe("space/anchor");
    expect(parsed.versions.map((v: { number: number }) => v.number)).toEqual([1, 2]);
    expect(parsed.comments.map((c: { id: string }) => c.id)).toEqual(["c1", "c2", "c3"]);
    expect(result.stderr).toBe("");
  });

  test("more versions than one page: follows nextCursor and lists all (S-05)", async () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ ...v1, id: `v${i + 1}`, number: i + 1 }));
    const { fetch, requests } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ASSET),
      [`GET ${API}/assets/a1/versions`]: ({ query }) => {
        const after = Number(query.get("cursor") ?? 0);
        const limit = Number(query.get("limit") ?? 50);
        const items = many.filter((v) => v.number > after).slice(0, limit);
        const last = items.at(-1);
        return json({
          items,
          ...(last && last.number < many.length ? { nextCursor: String(last.number) } : {}),
        });
      },
      [`GET ${API}/assets/a1/comments`]: () => json({ items: [] }),
    });
    const result = await kiste(["show", "space/anchor", "--json"], { env, fetch });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.versions.map((v: { number: number }) => v.number)).toEqual(
      many.map((v) => v.number),
    );
    const pages = requests.filter((r) => r.path === `${API}/assets/a1/versions`);
    expect(pages.map((r) => r.query.get("cursor"))).toEqual([null, "200"]);
  });

  test("without versions and without comments", async () => {
    const { fetch } = showServer({
      asset: { ...ASSET, status: null, currentVersion: null, description: "" },
      versions: [],
      comments: [],
    });
    const result = await kiste(["show", "space/anchor"], { env, fetch });
    expect(result.stdout).toContain("Status:    -");
    expect(result.stdout).toContain("Tags:      -");
    expect(result.stdout).toContain("Versions (0):\nNo versions.");
    expect(result.stdout).toContain("Open comments (0):\nNo open comments.");
  });

  test("a candidate set is readable; its versions are the candidates", async () => {
    const { fetch } = showServer({
      asset: { ...ASSET, kind: "candidate_set", status: null, currentVersion: null },
      comments: [],
    });
    const result = await kiste(["show", "space/anchor"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Kind:      candidate set (its versions are the candidates)");
    expect(result.stdout).toContain("v1 ");
    expect(result.stdout).not.toContain("v1*");
  });

  test("a set derived from others shows its chain; the chain comes from GET /candidate-sets/{id}, without all candidates", async () => {
    const chain = [
      predecessor("space/run-1", 3, "Run 1"),
      predecessor("space/run-1", 11, "Run 1"),
      predecessor("space/run-0", 2, "Run 0"),
    ];
    const { fetch, requests } = showServer({
      asset: { ...ASSET, kind: "candidate_set", status: null, currentVersion: null },
      comments: [],
      derivedFrom: chain,
    });
    const result = await kiste(["show", "space/anchor"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      [
        "Updated:   2026-10-19 11:30 UTC",
        "Derived from: space/run-1#3,#11 (Run 1); space/run-0#2 (Run 0)",
        "",
        "Versions (2):",
      ].join("\n"),
    );
    const setRequest = requests.find((r) => r.path === `${API}/candidate-sets/a1`);
    expect(Object.fromEntries(setRequest?.query ?? [])).toEqual({ limit: "1" });

    // --json: the chain is in the document as well, as the API returns it.
    const machine = await kiste(["show", "space/anchor", "--json"], { env, fetch });
    const parsed = JSON.parse(machine.stdout);
    expect(Object.keys(parsed)).toEqual(["asset", "versions", "comments", "derivedFrom"]);
    expect(parsed.derivedFrom).toEqual(chain);
  });

  test("a set without predecessors and an asset show no line and no derivedFrom; an asset does not call the set route", async () => {
    const set = showServer({
      asset: { ...ASSET, kind: "candidate_set", status: null, currentVersion: null },
      comments: [],
    });
    const fromSet = await kiste(["show", "space/anchor"], { env, fetch: set.fetch });
    expect(fromSet.stdout).not.toContain("Derived from");
    const setJson = await kiste(["show", "space/anchor", "--json"], { env, fetch: set.fetch });
    expect(Object.keys(JSON.parse(setJson.stdout))).toEqual(["asset", "versions", "comments"]);

    const asset = showServer();
    const fromAsset = await kiste(["show", "space/anchor"], { env, fetch: asset.fetch });
    expect(fromAsset.stdout).not.toContain("Derived from");
    expect(asset.requests.map((r) => r.path)).not.toContain(`${API}/candidate-sets/a1`);
  });

  test("a set with target, favorite, pick and decision shows them; --json has them as the API returns them", async () => {
    const choice = {
      favorite: 2,
      pick: 3,
      target: {
        id: "a9",
        ref: "space/anchor",
        name: "Anchor",
        version: 4,
        url: `${SERVER}/p/space/a/anchor?v=4`,
      },
      decision: {
        kind: "picked",
        pick: { number: 3, ref: "space/anchor", version: 4, url: `${SERVER}/p/space/a/anchor?v=4` },
        favorite: 2,
        reasons: [],
        note: "",
        by: alex,
        at: "2026-10-19T15:00:00.000Z",
      },
    };
    const { fetch } = showServer({
      asset: { ...ASSET, kind: "candidate_set", status: null, currentVersion: null },
      comments: [],
      choice,
    });
    const result = await kiste(["show", "space/anchor"], { env, fetch });
    expect(result.stdout).toContain(
      [
        "Updated:   2026-10-19 11:30 UTC",
        "Target:    space/anchor, version 4 is the pick",
        "Favorite:  #2 (the agent's)",
        "Pick:      #3",
        "Decision:  picked, by @alex, 2026-10-19 15:00 UTC",
        "",
      ].join("\n"),
    );
    const parsed = JSON.parse(
      (await kiste(["show", "space/anchor", "--json"], { env, fetch })).stdout,
    );
    expect(Object.keys(parsed)).toEqual([
      "asset",
      "versions",
      "comments",
      "favorite",
      "pick",
      "target",
      "decision",
    ]);
    expect(parsed).toMatchObject(choice);

    // Only a target, without a pick: a line without a version.
    const only = showServer({
      asset: { ...ASSET, kind: "candidate_set", status: null, currentVersion: null },
      comments: [],
      choice: { target: { ...choice.target, version: null } },
    });
    const plainTarget = (await kiste(["show", "space/anchor"], { env, fetch: only.fetch })).stdout;
    expect(plainTarget).toContain("Target:    space/anchor\n");
    expect(plainTarget).not.toContain("Favorite:");
  });

  test("a raw-material set (ADR 0021): line Raw:, an unbuilt pick is (not built yet); --json has raw", async () => {
    const setAsset = { ...ASSET, kind: "candidate_set", status: null, currentVersion: null };
    const target = {
      id: "a9",
      ref: "space/anchor",
      name: "Anchor",
      version: null,
      currentVersion: 2,
      url: `${SERVER}/p/space/a/anchor`,
    };
    const unbuilt = showServer({
      asset: setAsset,
      comments: [],
      choice: {
        raw: true,
        favorite: 1,
        pick: 3,
        target,
        decision: {
          kind: "picked",
          pick: { number: 3, ref: "space/anchor", version: null, url: null },
          favorite: 1,
          reasons: [],
          note: "",
          by: alex,
          at: "2026-10-19T15:00:00.000Z",
        },
      },
    });
    const result = await kiste(["show", "space/anchor"], { env, fetch: unbuilt.fetch });
    expect(result.stdout).toContain(
      [
        "Updated:   2026-10-19 11:30 UTC",
        "Raw:       yes, the agent builds the target's versions from the candidates (kiste set built)",
        "Target:    space/anchor",
        "Favorite:  #1 (the agent's)",
        "Pick:      #3 (not built yet)",
        "Decision:  picked, by @alex, 2026-10-19 15:00 UTC",
        "",
      ].join("\n"),
    );
    const parsed = JSON.parse(
      (await kiste(["show", "space/anchor", "--json"], { env, fetch: unbuilt.fetch })).stdout,
    );
    expect(parsed.raw).toBe(true);
    expect(parsed.decision.pick).toEqual({
      number: 3,
      ref: "space/anchor",
      version: null,
      url: null,
    });

    // Built: the pick's version in the target, without an addition.
    const built = showServer({
      asset: setAsset,
      comments: [],
      choice: { raw: true, favorite: 3, pick: 3, target: { ...target, version: 2 } },
    });
    const builtOut = (await kiste(["show", "space/anchor"], { env, fetch: built.fetch })).stdout;
    expect(builtOut).toContain("Target:    space/anchor, version 2 is the pick\n");
    expect(builtOut).toContain("Pick:      #3\n");
    // Without a decision, the pick's version went to another candidate via set built: not built.
    const moved = showServer({
      asset: setAsset,
      comments: [],
      choice: { raw: true, favorite: 3, pick: 3, target },
    });
    expect((await kiste(["show", "space/anchor"], { env, fetch: moved.fetch })).stdout).toContain(
      "Pick:      #3 (not built yet)\n",
    );
    // Taken without a target ("Take" creates none): the decision says that the pick is not built.
    const decided = (pick: unknown) => ({
      kind: "picked",
      pick,
      favorite: null,
      reasons: [],
      note: "",
      by: alex,
      at: "2026-10-19T15:00:00.000Z",
    });
    const noTarget = showServer({
      asset: setAsset,
      comments: [],
      choice: {
        raw: true,
        pick: 2,
        decision: decided({ number: 2, ref: null, version: null, url: null }),
      },
    });
    expect(
      (await kiste(["show", "space/anchor"], { env, fetch: noTarget.fetch })).stdout,
    ).toContain("Pick:      #2 (not built yet)\n");
    // Target in another project: the API hides `target` and `decision.pick`; the pick stays without an addition, as in
    // MCP. Without a decision it is built, because only a built candidate can become the favorite in a raw-material set.
    for (const choice of [
      { raw: true, favorite: 2, pick: 2 },
      { raw: true, favorite: 2, pick: 2, decision: decided(null) },
    ]) {
      const hidden = showServer({ asset: setAsset, comments: [], choice });
      const hiddenOut = (await kiste(["show", "space/anchor"], { env, fetch: hidden.fetch }))
        .stdout;
      expect(hiddenOut).toContain("Pick:      #2\n");
      expect(hiddenOut).not.toContain("not built yet");
    }

    // A normal set without a version of the pick (target hidden) stays without an addition, without Raw: and without raw in --json.
    const normal = showServer({ asset: setAsset, comments: [], choice: { raw: false, pick: 2 } });
    const normalOut = (await kiste(["show", "space/anchor"], { env, fetch: normal.fetch })).stdout;
    expect(normalOut).toContain("Pick:      #2\n");
    expect(normalOut).not.toContain("Raw:");
    const normalJson = JSON.parse(
      (await kiste(["show", "space/anchor", "--json"], { env, fetch: normal.fetch })).stdout,
    );
    expect(normalJson).not.toHaveProperty("raw");
  });

  test("--help explains the Raw: line and an unbuilt pick", async () => {
    const { stdout } = await kiste(["show", "--help"]);
    expect(stdout).toContain("A raw-material set (kiste set create --raw) has a line Raw: yes");
    expect(stdout).toContain("a pick shows (not built yet) until the agent reports a version");
  });

  test("names and references of the chain do not control the terminal and do not inject a line", async () => {
    const { fetch } = showServer({
      asset: { ...ASSET, kind: "candidate_set", status: null, currentVersion: null },
      comments: [],
      derivedFrom: [
        {
          ...predecessor("space/run-1", 3, "Run\u001b[2J\nkiste: forged"),
          ref: "space/\u001b[31mx",
        },
      ],
    });
    const result = await kiste(["show", "space/anchor"], { env, fetch });
    expect(result.stdout).not.toContain("\u001b");
    expect(result.stdout.split("\n").filter((line) => line.startsWith("kiste:"))).toEqual([]);
    expect(result.stdout).toContain("Derived from: space/ [31mx#3 (Run [2J kiste: forged)\n");
  });

  test("--help explains the Derived from line", async () => {
    const result = await kiste(["show", "--help"]);
    expect(result.stdout).toContain("Derived from:");
    expect(result.stdout).toContain("--derived-from");
  });

  test("unknown asset: exit 1; usage error: exit 2", async () => {
    const { fetch, requests } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () =>
        json({ error: { code: "not_found", message: "gone" } }, 404),
    });
    const unknown = await kiste(["show", "space/does-not-exist"], { env, fetch });
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("Asset space/does-not-exist not found");
    expect(requests).toHaveLength(1);
    for (const argv of [["show"], ["show", "a/b", "c/d"], ["show", "anchor"]]) {
      expect((await kiste(argv, { env, fetch })).code).toBe(2);
    }
  });
});

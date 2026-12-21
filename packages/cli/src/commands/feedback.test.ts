import type { FeedbackGroup, FeedbackThread } from "@quirkfish/kiste-api";
import { describe, expect, test } from "vitest";
import { json, kiste, type Recorded, recordingFetch, SERVER, TOKEN } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";
const SINCE = "2026-10-19T12:00:00.123Z";

const alex = { id: "u1", handle: "alex", name: "Alex", kind: "human" } as const;
const bot = { id: "u2", handle: "bot", name: "Bot", kind: "agent" } as const;

const thread = (overrides: Partial<FeedbackThread> = {}): FeedbackThread => ({
  id: "c1",
  version: 2,
  versionId: "v2",
  anchor: null,
  anchorPx: null,
  reasons: ["own_version"],
  createdAt: "2026-10-19T12:00:00.000Z",
  changedAt: "2026-10-19T12:05:00.000Z",
  system: null,
  url: "http://localhost:3000/assets/space/anchor?v=2",
  comments: [
    {
      id: "c1",
      author: alex,
      authorRole: "project_admin",
      body: "The rust is too orange.\nPlease make it darker.",
      createdAt: "2026-10-19T12:00:00.000Z",
      editedAt: null,
    },
    {
      id: "c2",
      author: bot,
      authorRole: "editor",
      body: "Will do.",
      createdAt: "2026-10-19T12:05:00.000Z",
      editedAt: "2026-10-19T12:06:00.000Z",
    },
  ],
  ...overrides,
});

const group = (overrides: Partial<FeedbackGroup> = {}): FeedbackGroup => ({
  kind: "asset",
  assetId: "a1",
  ref: "space/anchor",
  name: "Anchor",
  raw: false,
  currentVersion: 2,
  status: "draft",
  url: "http://localhost:3000/assets/space/anchor",
  oldestAt: "2026-10-19T12:00:00.000Z",
  threads: [thread()],
  rejection: null,
  decision: null,
  ...overrides,
});

type Decision = NonNullable<FeedbackGroup["decision"]>;

const decision = (overrides: Partial<Decision> = {}): Decision => ({
  kind: "picked",
  pick: {
    number: 3,
    ref: "space/anchor",
    version: 4,
    url: "http://localhost:3000/p/space/a/anchor?v=4",
  },
  favorite: 2,
  reasons: [],
  note: "",
  by: alex,
  at: "2026-10-19T15:00:00.000Z",
  ...overrides,
});

/** "None fits" without a pick, with reasons and a note. */
const none = (overrides: Partial<Decision> = {}): Decision =>
  decision({
    kind: "none",
    pick: null,
    favorite: null,
    reasons: ["proportions", "style"],
    note: "More like #3, less rust.\nAnd smaller.",
    ...overrides,
  });

const candidateSet = (overrides: Partial<FeedbackGroup> = {}): FeedbackGroup =>
  group({
    kind: "candidate_set",
    assetId: "s1",
    ref: "space/run-1",
    name: "Run 1",
    currentVersion: null,
    // The server sends `null` for a set; the generated types do not know that.
    status: null as never,
    url: "http://localhost:3000/sets/space/run-1",
    threads: [],
    ...overrides,
  });

type Page = { items: FeedbackGroup[]; nextCursor?: string; nextSince?: string };

/** A server that answers `GET /feedback/open` with the pages `pages` returns per call. */
function feedbackServer(pages: (request: Recorded, n: number) => Page | Response) {
  let calls = 0;
  return recordingFetch({
    [`GET ${API}/feedback/open`]: (request) => {
      const page = pages(request, ++calls);
      return page instanceof Response ? page : json({ nextSince: SINCE, ...page });
    },
  });
}

describe("feedback", () => {
  test("human-readable: grouped by asset and set, with links, threads with replies, rejection and decision", async () => {
    const { fetch, requests } = feedbackServer(() => ({
      items: [
        group({
          threads: [
            thread(),
            thread({ id: "c9", version: 1, reasons: ["own_version", "mentioned"] }),
          ],
          rejection: {
            version: 2,
            versionId: "v2",
            reason: "Too dark",
            rejectedBy: alex,
            rejectedAt: "2026-10-19T12:30:00.000Z",
            url: "http://localhost:3000/assets/space/anchor?v=2",
          },
        }),
        candidateSet({
          threads: [
            thread({ id: "c5", version: 3, url: "http://localhost:3000/sets/space/run-1?c=3" }),
          ],
          decision: none(),
        }),
      ],
    }));
    const result = await kiste(["feedback"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      [
        "Open feedback: 2 groups.",
        "",
        "space/anchor  Anchor  (asset, v2, draft)",
        "  http://localhost:3000/assets/space/anchor",
        "  Thread c1  v2  (yours)  open since 2026-10-19 12:00 UTC",
        "    http://localhost:3000/assets/space/anchor?v=2",
        "    @alex (human, project_admin), 2026-10-19 12:00 UTC:",
        "      The rust is too orange.",
        "      Please make it darker.",
        "    @bot (agent, editor), 2026-10-19 12:05 UTC (edited):",
        "      Will do.",
        "  Thread c9  v1  (yours, you are mentioned)  open since 2026-10-19 12:00 UTC",
        "    http://localhost:3000/assets/space/anchor?v=2",
        "    @alex (human, project_admin), 2026-10-19 12:00 UTC:",
        "      The rust is too orange.",
        "      Please make it darker.",
        "    @bot (agent, editor), 2026-10-19 12:05 UTC (edited):",
        "      Will do.",
        "  Rejected v2 by @alex, 2026-10-19 12:30 UTC: Too dark",
        "    http://localhost:3000/assets/space/anchor?v=2",
        "",
        "space/run-1  Run 1  (candidate set)",
        "  http://localhost:3000/sets/space/run-1",
        // Before the threads: the decision about the set; marks no longer exist.
        "  Decision: none fits, by @alex, 2026-10-19 15:00 UTC",
        "    Reasons: proportions, style",
        "    Note:",
        "      More like #3, less rust.",
        "      And smaller.",
        "  Thread c5  candidate #3  (yours)  open since 2026-10-19 12:00 UTC",
        "    http://localhost:3000/sets/space/run-1?c=3",
        "    @alex (human, project_admin), 2026-10-19 12:00 UTC:",
        "      The rust is too orange.",
        "      Please make it darker.",
        "    @bot (agent, editor), 2026-10-19 12:05 UTC (edited):",
        "      Will do.",
        "",
        `Next call: kiste feedback --since ${SINCE}`,
        "",
      ].join("\n"),
    );
    // Without options: only the page size, no `since`.
    expect(requests).toHaveLength(1);
    expect(Object.fromEntries(requests[0]?.query ?? [])).toEqual({ limit: "100" });
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("--json: {groups, nextSince}, the groups as the API returns them", async () => {
    const items = [group(), candidateSet({ decision: none() })];
    const { fetch } = feedbackServer(() => ({ items }));
    const result = await kiste(["feedback", "--json"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const parsed = JSON.parse(result.stdout);
    expect(Object.keys(parsed)).toEqual(["groups", "nextSince"]);
    expect(parsed).toEqual({ groups: items, nextSince: SINCE });
  });

  test("“none fits” without reasons and note, decided by the admin token: one line, nothing else", async () => {
    const { fetch } = feedbackServer(() => ({
      items: [candidateSet({ decision: none({ reasons: [], note: "", by: null }) })],
    }));
    const result = await kiste(["feedback"], { env, fetch });
    expect(result.stdout).toBe(
      [
        "Open feedback: 1 group.",
        "",
        "space/run-1  Run 1  (candidate set)",
        "  http://localhost:3000/sets/space/run-1",
        "  Decision: none fits, by admin, 2026-10-19 15:00 UTC",
        "",
        `Next call: kiste feedback --since ${SINCE}`,
        "",
      ].join("\n"),
    );
  });

  test("every reason appears as a word an agent understands; an unknown one the CLI shows as the server names it", async () => {
    const { fetch } = feedbackServer(() => ({
      items: [
        candidateSet({
          decision: none({
            // A reason this client does not know yet (the server may extend the list).
            reasons: ["proportions", "style", "detail", "prompt", "technical", "mood" as never],
            note: "",
          }),
        }),
      ],
    }));
    const result = await kiste(["feedback"], { env, fetch });
    expect(result.stdout).toContain(
      "    Reasons: proportions, style, level of detail, prompt misunderstood, technical problems, mood\n",
    );
  });

  test("a set without a decision shows no block", async () => {
    const { fetch } = feedbackServer(() => ({ items: [candidateSet({ threads: [thread()] })] }));
    const result = await kiste(["feedback"], { env, fetch });
    expect(result.stdout).not.toContain("Decision:");
  });

  describe("decision (ADR 0020)", () => {
    const show = async (group: FeedbackGroup) => {
      const { fetch } = feedbackServer(() => ({ items: [group] }));
      return (await kiste(["feedback"], { env, fetch })).stdout;
    };

    test("picked instead of the favorite: pick, favorite and the pick's version in the target with a link", async () => {
      const stdout = await show(candidateSet({ decision: decision() }));
      expect(stdout).toContain(
        [
          "space/run-1  Run 1  (candidate set)",
          "  http://localhost:3000/sets/space/run-1",
          "  Decision: picked #3 (your favorite was #2), by @alex, 2026-10-19 15:00 UTC",
          "    Pick: space/anchor v4  http://localhost:3000/p/space/a/anchor?v=4",
          "",
        ].join("\n"),
      );
      // After "Looks good" the pick need not be the current version (ADR 0021).
      expect(stdout).not.toContain("Current version:");
      expect(stdout).not.toContain("Run decision");
    });

    test("the thread “Picked …” is on the candidate below the decision, in the set's group", async () => {
      const stdout = await show(
        candidateSet({
          decision: decision(),
          threads: [
            thread({
              id: "c7",
              version: 3,
              createdAt: "2026-10-19T15:00:00.000Z",
              url: "http://localhost:3000/sets/space/run-1?c=3",
              system: "pick",
              comments: [
                {
                  id: "c7",
                  author: alex,
                  authorRole: "project_admin",
                  body: "Picked: #3 instead of your favorite #2.",
                  createdAt: "2026-10-19T15:00:00.000Z",
                  editedAt: null,
                },
              ],
            }),
          ],
        }),
      );
      expect(stdout).toContain(
        [
          "    Pick: space/anchor v4  http://localhost:3000/p/space/a/anchor?v=4",
          "  Thread c7  candidate #3  (yours)  open since 2026-10-19 15:00 UTC  [from Kiste: pick]",
          "    http://localhost:3000/sets/space/run-1?c=3",
          "    @alex (human, project_admin), 2026-10-19 15:00 UTC:",
          "      Picked: #3 instead of your favorite #2.",
        ].join("\n"),
      );
    });

    test("picked the favorite and without a favorite; none with a rejected pick, reasons and note", async () => {
      expect(await show(candidateSet({ decision: decision({ favorite: 3 }) }))).toContain(
        "  Decision: picked #3 (your favorite), by @alex",
      );
      expect(await show(candidateSet({ decision: decision({ favorite: null }) }))).toContain(
        "  Decision: picked #3, by @alex",
      );
      const rejected = await show(
        candidateSet({
          decision: decision({
            kind: "none",
            reasons: ["style"],
            note: "Too much rust.\nLess.",
            by: null,
          }),
        }),
      );
      expect(rejected).toContain(
        [
          "  Decision: none fits, by admin, 2026-10-19 15:00 UTC",
          "    Rejected: space/anchor v4 (candidate #3)  http://localhost:3000/p/space/a/anchor?v=4",
          "    Reasons: style",
          "    Note:",
          "      Too much rust.",
          "      Less.",
        ].join("\n"),
      );
      expect(rejected).not.toContain("Run decision");
    });

    test("--json and paging: the decision unchanged, the later version's applies", async () => {
      const first = decision();
      const later = decision({ kind: "none", at: "2026-10-19T16:00:00.000Z" });
      const { fetch } = feedbackServer((request) =>
        request.query.has("cursor")
          ? {
              items: [
                candidateSet({ assetId: "s1", decision: later }),
                candidateSet({ assetId: "s2", ref: "space/run-2", decision: null }),
              ],
            }
          : {
              items: [
                candidateSet({ assetId: "s1", decision: first }),
                candidateSet({ assetId: "s2", ref: "space/run-2", decision: first }),
              ],
              nextCursor: "next",
            },
      );
      const result = await kiste(["feedback", "--json"], { env, fetch });
      const { groups } = JSON.parse(result.stdout) as { groups: FeedbackGroup[] };
      expect(groups.map((g) => g.decision)).toEqual([later, first]);
    });

    test("--help explains the decision and the thread", async () => {
      const result = await kiste(["feedback", "--help"]);
      expect(result.stdout).toContain("Decision: picked #3 (your favorite was #2)");
      expect(result.stdout).toContain("Picked: #3 instead of your favorite #2.");
      expect(result.stdout).toContain("kiste comment --resolve <id>");
    });

    test("--help (ADR 0021): Pick instead of current version, Take and Looks good, the thread on the candidate", async () => {
      const { stdout } = await kiste(["feedback", "--help"]);
      expect(stdout).toContain("(Pick: project/asset vN)");
      expect(stdout).not.toContain("Current version:");
      expect(stdout).toContain(
        'A candidate the human took ("Take") is now the current version of the target.',
      );
      expect(stdout).toContain(
        '"Looks good" only confirms the\npick and leaves the current version as it is',
      );
      expect(stdout).toContain("the set has an open thread");
      expect(stdout).toContain(
        "on that candidate (in the\nset's group: Thread <id>  candidate #3)",
      );
      expect(stdout).not.toContain("on that version");
    });
  });

  describe("unbuilt pick in a raw-material set (ADR 0021)", () => {
    const show = async (group: FeedbackGroup) => {
      const { fetch } = feedbackServer(() => ({ items: [{ ...group, raw: true }] }));
      return (await kiste(["feedback"], { env, fetch })).stdout;
    };
    const unbuilt = { number: 3, ref: "space/anchor", version: null, url: null };
    const rawLine =
      "    Raw: yes, you build the target's versions from the candidates (kiste set built)";

    test("picked: Pick: #3 (not built yet) and the Raw: line say what to do; the thread follows", async () => {
      const stdout = await show(
        candidateSet({
          decision: decision({ pick: unbuilt, favorite: 1 }),
          threads: [
            thread({
              id: "c7",
              version: 3,
              createdAt: "2026-10-19T15:00:00.000Z",
              url: "http://localhost:3000/sets/space/run-1?c=3",
              comments: [
                {
                  id: "c7",
                  author: alex,
                  authorRole: "project_admin",
                  body: "Picked: #3 instead of your favorite #1. Build a new version from it.",
                  createdAt: "2026-10-19T15:00:00.000Z",
                  editedAt: null,
                },
              ],
            }),
          ],
        }),
      );
      expect(stdout).toContain(
        [
          "  Decision: picked #3 (your favorite was #1), by @alex, 2026-10-19 15:00 UTC",
          "    Pick: #3 (not built yet)",
          "    Raw: build a new version of space/anchor from #3, push it, report it with kiste set built space/run-1 3, then resolve the thread",
          "  Thread c7  candidate #3  (yours)  open since 2026-10-19 15:00 UTC",
        ].join("\n"),
      );
      expect(stdout).toContain(
        "      Picked: #3 instead of your favorite #1. Build a new version from it.",
      );
      expect(stdout).not.toContain("null");
      // The Raw: line with what to do replaces the general one.
      expect(stdout).not.toContain(rawLine);
    });

    test("built pick and decision without a pick: the general Raw: line; a normal set has none", async () => {
      expect(await show(candidateSet({ decision: decision({ favorite: 3 }) }))).toContain(
        [
          "  Decision: picked #3 (your favorite), by @alex, 2026-10-19 15:00 UTC",
          "    Pick: space/anchor v4  http://localhost:3000/p/space/a/anchor?v=4",
          rawLine,
        ].join("\n"),
      );
      expect(await show(candidateSet({ decision: none() }))).toContain(
        ["  Decision: none fits, by @alex, 2026-10-19 15:00 UTC", rawLine].join("\n"),
      );
      const { fetch } = feedbackServer(() => ({
        items: [candidateSet({ decision: decision({ favorite: 3 }) })],
      }));
      expect((await kiste(["feedback"], { env, fetch })).stdout).not.toContain("Raw:");
    });

    test("without a target and without a favorite: Raw: asks for --asset", async () => {
      const stdout = await show(
        candidateSet({ decision: decision({ pick: { ...unbuilt, ref: null }, favorite: null }) }),
      );
      expect(stdout).toContain(
        [
          "  Decision: picked #3, by @alex, 2026-10-19 15:00 UTC",
          "    Pick: #3 (not built yet)",
          "    Raw: build the asset from #3, push it, report it with kiste set built space/run-1 3 --asset <project/asset>, then resolve the thread",
        ].join("\n"),
      );
    });

    test("none fits with an unbuilt pick: no rejected version of the pick, only the general Raw: line", async () => {
      const stdout = await show(
        candidateSet({ decision: none({ pick: unbuilt, favorite: 1, reasons: ["style"] }) }),
      );
      expect(stdout).toContain(
        [
          "  Decision: none fits, by @alex, 2026-10-19 15:00 UTC",
          "    Pick: #3 (not built yet; the version of your favorite in the target is rejected instead, if there is one)",
          rawLine,
          "    Reasons: style",
        ].join("\n"),
      );
      expect(stdout).not.toContain("Rejected:");
      expect(stdout).not.toContain("kiste set built space/run-1");
    });

    test("--json: the pick unchanged, with version and url null", async () => {
      const { fetch } = feedbackServer(() => ({
        items: [candidateSet({ decision: decision({ pick: unbuilt }) })],
      }));
      const result = await kiste(["feedback", "--json"], { env, fetch });
      const { groups } = JSON.parse(result.stdout) as { groups: FeedbackGroup[] };
      expect(groups[0]?.decision?.pick).toEqual(unbuilt);
    });

    test("--help explains the unbuilt pick and the way via kiste set built", async () => {
      const { stdout } = await kiste(["feedback", "--help"]);
      expect(stdout).toContain("In a raw-material set (kiste set create --raw)");
      expect(stdout).toContain("Pick: #3 (not built yet)");
      expect(stdout).toContain(
        "Picked: #3 instead of your favorite #1. Build a new version from it.",
      );
      expect(stdout).toContain("report it with kiste set built <project/set> 3");
      expect(stdout).toContain("its pick has version and url null while it is not built");
    });
  });

  test("--help explains how an agent answers “none fits”; marks and Run decision no longer exist", async () => {
    const result = await kiste(["feedback", "--help"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("none fits stays here until you create a follow-up set");
    for (const gone of ["Run decision", "Basis", "favorite, rejected, promoted", "review of the"]) {
      expect(result.stdout, gone).not.toContain(gone);
    }
    expect(result.stdout).toContain(
      'kiste set create <project> "<name>" --derived-from <project/set>#<n>[,#<m>…]',
    );
  });

  describe("located threads", () => {
    const camera = { position: [0, 1, 5], target: [0, 0, 0], fov: 50 };
    /** A thread with one comment, so that the output stays short. */
    const located = (id: string, fields: Partial<FeedbackThread>) =>
      thread({
        id,
        comments: [
          {
            id,
            author: alex,
            authorRole: "project_admin",
            body: `Comment ${id}`,
            createdAt: "2026-10-19T12:00:00.000Z",
            editedAt: null,
          },
        ],
        ...fields,
      });

    test("one “Location” line per located thread with pixels, times, lines or node; none without a location", async () => {
      const { fetch } = feedbackServer(() => ({
        items: [
          group({
            threads: [
              located("c1", {
                anchor: { kind: "point", x: 0.61, y: 0.56 },
                anchorPx: { x: 624, y: 573 },
              }),
              located("c2", { anchor: { kind: "time", from: 42, to: 48 } }),
              located("c3", {
                anchor: { kind: "lines", from: 12, to: 14, quote: "const x = 1;\nreturn x;" },
              }),
              located("c4", {
                anchor: {
                  kind: "surface",
                  position: [1.24, 0.31, -0.4],
                  node: "Hull_Aft",
                  camera,
                },
              }),
              located("c5", {}),
            ],
          }),
        ],
      }));
      const result = await kiste(["feedback"], { env, fetch });
      expect(result.code).toBe(0);
      expect(result.stdout).toBe(
        [
          "Open feedback: 1 group.",
          "",
          "space/anchor  Anchor  (asset, v2, draft)",
          "  http://localhost:3000/assets/space/anchor",
          "  Thread c1  v2  (yours)  open since 2026-10-19 12:00 UTC",
          "    http://localhost:3000/assets/space/anchor?v=2",
          "    Location: x 0.61 · y 0.56 (px 624/573)",
          "    @alex (human, project_admin), 2026-10-19 12:00 UTC:",
          "      Comment c1",
          "  Thread c2  v2  (yours)  open since 2026-10-19 12:00 UTC",
          "    http://localhost:3000/assets/space/anchor?v=2",
          "    Location: 0:42-0:48",
          "    @alex (human, project_admin), 2026-10-19 12:00 UTC:",
          "      Comment c2",
          "  Thread c3  v2  (yours)  open since 2026-10-19 12:00 UTC",
          "    http://localhost:3000/assets/space/anchor?v=2",
          "    Location: lines 12-14: “const x = 1; return x;”",
          "    @alex (human, project_admin), 2026-10-19 12:00 UTC:",
          "      Comment c3",
          "  Thread c4  v2  (yours)  open since 2026-10-19 12:00 UTC",
          "    http://localhost:3000/assets/space/anchor?v=2",
          "    Location: node Hull_Aft · x 1.24 y 0.31 z -0.4 m",
          "    @alex (human, project_admin), 2026-10-19 12:00 UTC:",
          "      Comment c4",
          "  Thread c5  v2  (yours)  open since 2026-10-19 12:00 UTC",
          "    http://localhost:3000/assets/space/anchor?v=2",
          "    @alex (human, project_admin), 2026-10-19 12:00 UTC:",
          "      Comment c5",
          "",
          `Next call: kiste feedback --since ${SINCE}`,
          "",
        ].join("\n"),
      );
    });

    test("--json: anchor and anchorPx are unchanged in the document", async () => {
      const items = [
        group({
          threads: [
            located("c1", {
              anchor: { kind: "point", x: 0.609375, y: 0.746, on: "thumb-1024" },
              anchorPx: { x: 624, y: 573 },
            }),
            located("c2", { anchor: { kind: "rect", x: 0.1, y: 0.2, w: 0.3, h: 0.15 } }),
            located("c3", {}),
          ],
        }),
      ];
      const { fetch } = feedbackServer(() => ({ items }));
      const result = await kiste(["feedback", "--json"], { env, fetch });
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout).groups).toEqual(items);
    });

    test("a rectangle names its pixels with size; an anchor with a rendition (`on`) names the rendition", async () => {
      const { fetch } = feedbackServer(() => ({
        items: [
          group({
            threads: [
              located("c1", {
                anchor: { kind: "rect", x: 0.1, y: 0.2, w: 0.3, h: 0.15 },
                anchorPx: { x: 100, y: 200, w: 300, h: 150 },
              }),
              located("c2", { anchor: { kind: "point", x: 0.5, y: 0.5, on: "thumb-1024" } }),
            ],
          }),
        ],
      }));
      const { stdout } = await kiste(["feedback"], { env, fetch });
      expect(stdout).toContain(
        "    Location: x 0.1 · y 0.2 · w 0.3 · h 0.15 (px 100/200, 300×150)\n",
      );
      expect(stdout).toContain("    Location: x 0.5 · y 0.5 (on thumb-1024)\n");
    });

    test("texts in the anchor (quote, node) do not control the terminal and do not inject lines", async () => {
      const esc = "\u001b";
      const evil = `${esc}[2Jgone\n\nkiste: forged\n${esc}]0;pwned\u0007\nspace/fake  Fake  (asset, v1, draft)`;
      const { fetch } = feedbackServer(() => ({
        items: [
          group({
            threads: [
              located("c1", { anchor: { kind: "lines", from: 1, quote: evil } }),
              located("c2", {
                anchor: { kind: "surface", position: [0, 0, 0], node: evil, camera },
              }),
            ],
          }),
        ],
      }));
      const { stdout } = await kiste(["feedback"], { env, fetch });
      expect(stdout).not.toContain(esc);
      expect(stdout).not.toContain("\u0007");
      const lines = stdout.split("\n");
      expect(lines.filter((l) => l.startsWith("kiste:"))).toEqual([]);
      expect(lines.filter((l) => l.startsWith("space/"))).toEqual([
        "space/anchor  Anchor  (asset, v2, draft)",
      ]);
      expect(lines.filter((l) => l.startsWith("    Location: "))).toHaveLength(2);
    });

    test("--help describes the “Location” line and says where the raw data is", async () => {
      const help = (await kiste(["feedback", "--help"])).stdout.replace(/\s+/g, " ");
      expect(help).toContain("Location:");
      expect(help).toContain("anchorPx");
      expect(help).toContain("px 624/573");
    });
  });

  test("nothing open: empty groups, and `nextSince` for the next fetch is there anyway", async () => {
    const { fetch } = feedbackServer(() => ({ items: [] }));
    const human = await kiste(["feedback", "--since", "2026-10-19T08:00:00Z"], { env, fetch });
    expect(human.stdout).toBe(
      `Open feedback, changed since 2026-10-19 08:00 UTC: nothing.\n\nNext call: kiste feedback --since ${SINCE}\n`,
    );
    const machine = await kiste(["feedback", "--json"], { env, fetch });
    expect(JSON.parse(machine.stdout)).toEqual({ groups: [], nextSince: SINCE });
    const quiet = await kiste(["feedback", "--quiet"], { env, fetch });
    expect(quiet).toMatchObject({ code: 0, stdout: "", stderr: "" });
  });

  test("pages to the last page: pages only with the cursor, one `nextSince` (the first page's)", async () => {
    const { fetch, requests } = feedbackServer((request, n) => {
      const cursor = request.query.get("cursor");
      if (n === 1) {
        return {
          items: [group({ assetId: "a1", ref: "space/a" })],
          nextCursor: "cursor-2",
          nextSince: "2026-10-19T12:00:00.000Z",
        };
      }
      if (cursor === "cursor-2") {
        return {
          items: [group({ assetId: "a2", ref: "space/b" })],
          nextCursor: "cursor-3",
          // No server ever sent this, the contract says the same on all pages; the first one counts.
          nextSince: "2026-10-19T12:00:09.000Z",
        };
      }
      return { items: [group({ assetId: "a3", ref: "space/c" })] };
    });
    const result = await kiste(
      ["feedback", "--project", "space", "--since", "2026-10-19T08:00:00Z", "--json"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.groups.map((g: FeedbackGroup) => g.ref)).toEqual([
      "space/a",
      "space/b",
      "space/c",
    ]);
    expect(parsed.nextSince).toBe("2026-10-19T12:00:00.000Z");
    expect(requests.map((r) => Object.fromEntries(r.query))).toEqual([
      { project: "space", since: "2026-10-19T08:00:00.000Z", limit: "100" },
      // The cursor carries `project` and `since`; values for them would not count anyway.
      { cursor: "cursor-2", limit: "100" },
      { cursor: "cursor-3", limit: "100" },
    ]);
  });

  test("a group that comes again while paging appears once: both versions merged, for the same ID the later one wins", async () => {
    const earlierRejection = {
      version: 2,
      versionId: "v2",
      reason: "Too dark",
      rejectedBy: alex,
      rejectedAt: "2026-10-19T12:30:00.000Z",
      url: "http://localhost:3000/assets/space/anchor?v=2",
    };
    const { fetch } = feedbackServer((request) => {
      if (!request.query.has("cursor")) {
        return {
          items: [
            group({
              assetId: "a1",
              ref: "space/a",
              oldestAt: "2026-10-19T09:00:00.000Z",
              threads: [
                // Only in this version: resolved or changed again only after the first page.
                thread({ id: "old", createdAt: "2026-10-19T09:00:00.000Z" }),
                thread({
                  id: "both",
                  createdAt: "2026-10-19T10:00:00.000Z",
                  comments: thread().comments.slice(0, 1),
                }),
              ],
              rejection: earlierRejection,
            }),
            group({ assetId: "a2", ref: "space/b" }),
            candidateSet({ decision: none({ note: "earlier" }) }),
          ],
          nextCursor: "next",
        };
      }
      return {
        items: [
          group({
            assetId: "a1",
            ref: "space/a",
            name: "New name",
            oldestAt: "2026-10-19T10:00:00.000Z",
            threads: [
              thread({ id: "new", createdAt: "2026-10-19T12:00:00.000Z" }),
              thread({ id: "both", createdAt: "2026-10-19T10:00:00.000Z" }),
            ],
            rejection: null,
          }),
          candidateSet({ decision: none({ note: "later" }) }),
        ],
      };
    });
    const result = await kiste(["feedback", "--json"], { env, fetch });
    const { groups } = JSON.parse(result.stdout);
    // Each group once, in the place of the first.
    expect(groups.map((g: FeedbackGroup) => g.ref)).toEqual(["space/a", "space/b", "space/run-1"]);
    const [a, , runGroup] = groups as FeedbackGroup[];
    // Threads: all three, by age; `both` in the version of the later page (with two comments there).
    expect(a?.threads.map((t) => t.id)).toEqual(["old", "both", "new"]);
    expect(a?.threads[1]?.comments).toHaveLength(2);
    // Otherwise the later version of the group applies; the earlier one's rejection stays if the later one has none.
    expect(a?.name).toBe("New name");
    expect(a?.oldestAt).toBe("2026-10-19T09:00:00.000Z");
    expect(a?.rejection).toEqual(earlierRejection);
    // The later version's decision applies; marks no longer exist.
    expect(runGroup?.decision?.note).toBe("later");
    expect(runGroup).not.toHaveProperty("marks");

    const human = await kiste(["feedback"], { env, fetch });
    expect(human.stdout).toContain("Open feedback: 3 groups.");
    expect(human.stdout.match(/space\/a {2}Anchor/g)).toBeNull();
    expect(human.stdout.match(/space\/a {2}New name/g)).toHaveLength(1);
    expect(human.stdout.match(/Thread old /g)).toHaveLength(1);
  });

  test("a later version with its own rejection replaces the earlier one", async () => {
    const later = {
      version: 3,
      versionId: "v3",
      reason: "Still too dark",
      rejectedBy: alex,
      rejectedAt: "2026-10-19T14:00:00.000Z",
      url: "http://localhost:3000/assets/space/anchor?v=3",
    };
    const { fetch } = feedbackServer((request) =>
      request.query.has("cursor")
        ? { items: [group({ rejection: later, threads: [] })] }
        : {
            items: [
              group({
                rejection: { ...later, version: 2, versionId: "v2", reason: "Too dark" },
                threads: [],
              }),
            ],
            nextCursor: "next",
          },
    );
    const result = await kiste(["feedback", "--json"], { env, fetch });
    expect(JSON.parse(result.stdout).groups[0].rejection).toEqual(later);
  });

  test("a server that returns the same cursor again and again does not make the CLI page forever", async () => {
    const { fetch, requests } = feedbackServer(() => ({ items: [group()], nextCursor: "immer" }));
    const result = await kiste(["feedback"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      `kiste: ${SERVER} sent the same page cursor twice. Try again later.\n`,
    );
    // The first page and the second with the cursor; the third would come with the same one and is not fetched.
    expect(requests).toHaveLength(2);
  });

  test("--project and --since: the hint about the next fetch keeps the project, also with special characters", async () => {
    const { fetch, requests } = feedbackServer(() => ({ items: [] }));
    const plainName = await kiste(["feedback", "--project", "moonbase"], { env, fetch });
    expect(plainName.stdout).toContain(
      `Next call: kiste feedback --since ${SINCE} --project moonbase`,
    );
    const odd = await kiste(["feedback", "--project", "it's mine"], { env, fetch });
    expect(odd.stdout).toContain(`--project 'it'\\''s mine'`);
    expect(requests.map((r) => r.query.get("project"))).toEqual(["moonbase", "it's mine"]);
  });

  test("a nextSince with a line break or control characters injects no line; --json prints it unchanged", async () => {
    const evil = "2026-10-19T12:00:00Z\u001b[2J\nkiste: forged";
    const { fetch } = feedbackServer(() => ({ items: [], nextSince: evil }));
    const human = await kiste(["feedback"], { env, fetch });
    expect(human.code).toBe(0);
    expect(human.stdout).not.toContain("\u001b");
    expect(human.stdout.split("\n").filter((line) => line.startsWith("kiste:"))).toEqual([]);
    expect(human.stdout).toContain(
      "Next call: kiste feedback --since '2026-10-19T12:00:00Z [2J kiste: forged'\n",
    );
    const machine = await kiste(["feedback", "--json"], { env, fetch });
    expect(JSON.parse(machine.stdout).nextSince).toBe(evil);
  });

  test("--since: a date or a point in time with a time zone; everything else is a usage error before anything is sent", async () => {
    const { fetch, requests } = feedbackServer(() => ({ items: [] }));
    await kiste(["feedback", "--since", "2026-10-19"], { env, fetch });
    await kiste(["feedback", "--since", "2026-10-19T10:00:00+02:00"], { env, fetch });
    expect(requests.map((r) => r.query.get("since"))).toEqual([
      "2026-10-19T00:00:00.000Z",
      "2026-10-19T08:00:00.000Z",
    ]);
    requests.length = 0;
    for (const bad of ["yesterday", "2026-10-19T08:00:00", "2026-02-30"]) {
      const result = await kiste(["feedback", "--since", bad, "--json"], { env, fetch });
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout).error.code).toBe("usage");
    }
    const extra = await kiste(["feedback", "space"], { env, fetch });
    expect(extra.code).toBe(2);
    expect(extra.stderr).toContain("feedback takes no arguments");
    expect(requests).toEqual([]);
  });

  test("the admin token has no feedback: the server's message, exit 1", async () => {
    const { fetch } = feedbackServer(() =>
      json(
        {
          error: {
            code: "forbidden",
            message: "Open feedback exists only for users; the admin token has none",
          },
        },
        403,
      ),
    );
    const result = await kiste(["feedback"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      "kiste: Not allowed (HTTP 403): Open feedback exists only for users; the admin token has none\n",
    );
  });

  test("text from others does not control the terminal and injects no lines; the token is nowhere", async () => {
    const esc = "\u001b";
    const evil = `${esc}[2Jgone\n\nkiste: forged\n${esc}]0;pwned\u0007\nspace/fake  Fake  (asset, v1, draft)\nBearer ${TOKEN}`;
    const items = [
      group({
        ref: `space/${esc}[31manchor`,
        name: `Anchor${esc}[0m\nline 2`,
        url: `http://x/${esc}[2J`,
        threads: [
          thread({
            comments: [
              {
                id: "c1",
                author: { ...alex, handle: `a${esc}[1mlex` },
                authorRole: null,
                body: evil,
                createdAt: "2026-10-19T12:00:00.000Z",
                editedAt: null,
              },
            ],
          }),
        ],
        rejection: {
          version: 2,
          versionId: "v2",
          reason: evil,
          rejectedBy: null,
          rejectedAt: null,
          url: "http://x/",
        },
      }),
      candidateSet({
        // The note on the decision is someone else's text too.
        decision: none({
          note: evil.replace("kiste: forged", "kiste: note forged"),
          by: { ...alex, handle: `a${esc}[1mlex` },
        }),
      }),
    ];
    const { fetch } = feedbackServer(() => ({ items }));
    const human = await kiste(["feedback"], { env, fetch });
    expect(human.code).toBe(0);
    expect(human.stdout).not.toContain(esc);
    expect(human.stdout).not.toContain("\u0007");
    expect(human.stdout).not.toContain(TOKEN);
    // The comment is indented: it can imitate neither a group header line nor `kiste: …`.
    const lines = human.stdout.split("\n");
    expect(lines.filter((l) => l.startsWith("kiste:"))).toEqual([]);
    // The same holds for the decision's note, and the author is on the block's line.
    expect(lines).toContain("      kiste: note forged");
    expect(lines).toContain("  Decision: none fits, by @a [1mlex, 2026-10-19 15:00 UTC");
    expect(lines.filter((l) => l.startsWith("space/"))).toEqual([
      // Names and refs are on one line: control characters become spaces (`plain`), the rest is just text.
      "space/ [31manchor  Anchor [0m line 2  (asset, v2, draft)",
      "space/run-1  Run 1  (candidate set)",
    ]);
    const machine = await kiste(["feedback", "--json"], { env, fetch });
    expect(machine.stdout).not.toContain(esc);
    expect(machine.stdout).not.toContain(TOKEN);
  });
});

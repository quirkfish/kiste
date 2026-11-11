import type { FeedbackGroup, FeedbackThread } from "@kiste/api";
import { describe, expect, test } from "vitest";
import { json, kiste, type Recorded, recordingFetch, SERVER, TOKEN } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";
const SINCE = "2026-10-19T12:00:00.123Z";

const rainer = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;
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
  url: "http://localhost:3000/assets/space/anker?v=2",
  comments: [
    {
      id: "c1",
      author: rainer,
      body: "Der Rost ist zu orange.\nBitte dunkler.",
      createdAt: "2026-10-19T12:00:00.000Z",
      editedAt: null,
    },
    {
      id: "c2",
      author: bot,
      body: "Mache ich.",
      createdAt: "2026-10-19T12:05:00.000Z",
      editedAt: "2026-10-19T12:06:00.000Z",
    },
  ],
  ...overrides,
});

const group = (overrides: Partial<FeedbackGroup> = {}): FeedbackGroup => ({
  kind: "asset",
  assetId: "a1",
  ref: "space/anker",
  name: "Anker",
  raw: false,
  currentVersion: 2,
  status: "draft",
  url: "http://localhost:3000/assets/space/anker",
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
    ref: "space/anker",
    version: 4,
    url: "http://localhost:3000/p/space/a/anker?v=4",
  },
  favorite: 2,
  reasons: [],
  note: "",
  by: rainer,
  at: "2026-10-19T15:00:00.000Z",
  ...overrides,
});

/** „Keiner passt“ ohne Wahl, mit Gründen und Notiz. */
const none = (overrides: Partial<Decision> = {}): Decision =>
  decision({
    kind: "none",
    pick: null,
    favorite: null,
    reasons: ["proportions", "style"],
    note: "Mehr wie #3, weniger Rost.\nUnd kleiner.",
    ...overrides,
  });

const candidateSet = (overrides: Partial<FeedbackGroup> = {}): FeedbackGroup =>
  group({
    kind: "candidate_set",
    assetId: "s1",
    ref: "space/lauf-1",
    name: "Lauf 1",
    currentVersion: null,
    // Der Server liefert für ein Set `null`; die erzeugten Typen kennen das nicht.
    status: null as never,
    url: "http://localhost:3000/sets/space/lauf-1",
    threads: [],
    ...overrides,
  });

type Page = { items: FeedbackGroup[]; nextCursor?: string; nextSince?: string };

/** Ein Server, der `GET /feedback/open` mit den Seiten beantwortet, die `pages` je Aufruf liefert. */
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
  test("menschenlesbar: nach Asset und Set gruppiert, mit Links, Threads samt Antworten, Verwerfung und Entscheidung", async () => {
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
            reason: "Zu dunkel",
            rejectedBy: rainer,
            rejectedAt: "2026-10-19T12:30:00.000Z",
            url: "http://localhost:3000/assets/space/anker?v=2",
          },
        }),
        candidateSet({
          threads: [
            thread({ id: "c5", version: 3, url: "http://localhost:3000/sets/space/lauf-1?c=3" }),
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
        "space/anker  Anker  (asset, v2, draft)",
        "  http://localhost:3000/assets/space/anker",
        "  Thread c1  v2  (yours)  open since 2026-10-19 12:00 UTC",
        "    http://localhost:3000/assets/space/anker?v=2",
        "    @rainer, 2026-10-19 12:00 UTC:",
        "      Der Rost ist zu orange.",
        "      Bitte dunkler.",
        "    @bot, 2026-10-19 12:05 UTC (edited):",
        "      Mache ich.",
        "  Thread c9  v1  (yours, you are mentioned)  open since 2026-10-19 12:00 UTC",
        "    http://localhost:3000/assets/space/anker?v=2",
        "    @rainer, 2026-10-19 12:00 UTC:",
        "      Der Rost ist zu orange.",
        "      Bitte dunkler.",
        "    @bot, 2026-10-19 12:05 UTC (edited):",
        "      Mache ich.",
        "  Rejected v2 by @rainer, 2026-10-19 12:30 UTC: Zu dunkel",
        "    http://localhost:3000/assets/space/anker?v=2",
        "",
        "space/lauf-1  Lauf 1  (candidate set)",
        "  http://localhost:3000/sets/space/lauf-1",
        // Vor den Threads: die Entscheidung über das Set; Markierungen gibt es nicht mehr (#295).
        "  Decision: none fits, by @rainer, 2026-10-19 15:00 UTC",
        "    Reasons: proportions, style",
        "    Note:",
        "      Mehr wie #3, weniger Rost.",
        "      Und kleiner.",
        "  Thread c5  candidate #3  (yours)  open since 2026-10-19 12:00 UTC",
        "    http://localhost:3000/sets/space/lauf-1?c=3",
        "    @rainer, 2026-10-19 12:00 UTC:",
        "      Der Rost ist zu orange.",
        "      Bitte dunkler.",
        "    @bot, 2026-10-19 12:05 UTC (edited):",
        "      Mache ich.",
        "",
        `Next call: kiste feedback --since ${SINCE}`,
        "",
      ].join("\n"),
    );
    // Ohne Angaben: nur Seitengröße, kein `since`.
    expect(requests).toHaveLength(1);
    expect(Object.fromEntries(requests[0]?.query ?? [])).toEqual({ limit: "100" });
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("--json: {groups, nextSince}, die Gruppen wie die API sie liefert", async () => {
    const items = [group(), candidateSet({ decision: none() })];
    const { fetch } = feedbackServer(() => ({ items }));
    const result = await kiste(["feedback", "--json"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const parsed = JSON.parse(result.stdout);
    expect(Object.keys(parsed)).toEqual(["groups", "nextSince"]);
    expect(parsed).toEqual({ groups: items, nextSince: SINCE });
  });

  test("„Keiner passt“ ohne Gründe und Notiz, vom Admin-Token entschieden: eine Zeile, sonst nichts", async () => {
    const { fetch } = feedbackServer(() => ({
      items: [candidateSet({ decision: none({ reasons: [], note: "", by: null }) })],
    }));
    const result = await kiste(["feedback"], { env, fetch });
    expect(result.stdout).toBe(
      [
        "Open feedback: 1 group.",
        "",
        "space/lauf-1  Lauf 1  (candidate set)",
        "  http://localhost:3000/sets/space/lauf-1",
        "  Decision: none fits, by admin, 2026-10-19 15:00 UTC",
        "",
        `Next call: kiste feedback --since ${SINCE}`,
        "",
      ].join("\n"),
    );
  });

  test("jeder Grund steht mit einem Wort da, das ein Agent versteht; einen unbekannten zeigt die CLI, wie der Server ihn nennt", async () => {
    const { fetch } = feedbackServer(() => ({
      items: [
        candidateSet({
          decision: none({
            // Ein Grund, den dieser Client noch nicht kennt (der Server darf die Liste erweitern).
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

  test("ein Set ohne Entscheidung zeigt keinen Block", async () => {
    const { fetch } = feedbackServer(() => ({ items: [candidateSet({ threads: [thread()] })] }));
    const result = await kiste(["feedback"], { env, fetch });
    expect(result.stdout).not.toContain("Decision:");
  });

  describe("Entscheidung (ADR 0020)", () => {
    const show = async (group: FeedbackGroup) => {
      const { fetch } = feedbackServer(() => ({ items: [group] }));
      return (await kiste(["feedback"], { env, fetch })).stdout;
    };

    test("picked statt des Favoriten: Wahl, Favorit und die Version der Wahl im Ziel mit Link", async () => {
      const stdout = await show(candidateSet({ decision: decision() }));
      expect(stdout).toContain(
        [
          "space/lauf-1  Lauf 1  (candidate set)",
          "  http://localhost:3000/sets/space/lauf-1",
          "  Decision: picked #3 (your favorite was #2), by @rainer, 2026-10-19 15:00 UTC",
          "    Pick: space/anker v4  http://localhost:3000/p/space/a/anker?v=4",
          "",
        ].join("\n"),
      );
      // Nach „Passt“ muss die Wahl nicht die aktuelle Version sein (ADR 0021).
      expect(stdout).not.toContain("Current version:");
      expect(stdout).not.toContain("Run decision");
    });

    test("der Thread „Gewählt …“ steht am Kandidaten unter der Entscheidung, in der Gruppe des Sets", async () => {
      const stdout = await show(
        candidateSet({
          decision: decision(),
          threads: [
            thread({
              id: "c7",
              version: 3,
              createdAt: "2026-10-19T15:00:00.000Z",
              url: "http://localhost:3000/sets/space/lauf-1?c=3",
              comments: [
                {
                  id: "c7",
                  author: rainer,
                  body: "Gewählt: #3 statt deines Favoriten #2.",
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
          "    Pick: space/anker v4  http://localhost:3000/p/space/a/anker?v=4",
          "  Thread c7  candidate #3  (yours)  open since 2026-10-19 15:00 UTC",
          "    http://localhost:3000/sets/space/lauf-1?c=3",
          "    @rainer, 2026-10-19 15:00 UTC:",
          "      Gewählt: #3 statt deines Favoriten #2.",
        ].join("\n"),
      );
    });

    test("picked des Favoriten und ohne Favorit; none mit verworfener Wahl, Gründen und Notiz", async () => {
      expect(await show(candidateSet({ decision: decision({ favorite: 3 }) }))).toContain(
        "  Decision: picked #3 (your favorite), by @rainer",
      );
      expect(await show(candidateSet({ decision: decision({ favorite: null }) }))).toContain(
        "  Decision: picked #3, by @rainer",
      );
      const rejected = await show(
        candidateSet({
          decision: decision({
            kind: "none",
            reasons: ["style"],
            note: "Zu viel Rost.\nWeniger.",
            by: null,
          }),
        }),
      );
      expect(rejected).toContain(
        [
          "  Decision: none fits, by admin, 2026-10-19 15:00 UTC",
          "    Rejected: space/anker v4 (candidate #3)  http://localhost:3000/p/space/a/anker?v=4",
          "    Reasons: style",
          "    Note:",
          "      Zu viel Rost.",
          "      Weniger.",
        ].join("\n"),
      );
      expect(rejected).not.toContain("Run decision");
    });

    test("--json und Blättern: die Entscheidung unverändert, die der späteren Fassung gilt", async () => {
      const first = decision();
      const later = decision({ kind: "none", at: "2026-10-19T16:00:00.000Z" });
      const { fetch } = feedbackServer((request) =>
        request.query.has("cursor")
          ? {
              items: [
                candidateSet({ assetId: "s1", decision: later }),
                candidateSet({ assetId: "s2", ref: "space/lauf-2", decision: null }),
              ],
            }
          : {
              items: [
                candidateSet({ assetId: "s1", decision: first }),
                candidateSet({ assetId: "s2", ref: "space/lauf-2", decision: first }),
              ],
              nextCursor: "next",
            },
      );
      const result = await kiste(["feedback", "--json"], { env, fetch });
      const { groups } = JSON.parse(result.stdout) as { groups: FeedbackGroup[] };
      expect(groups.map((g) => g.decision)).toEqual([later, first]);
    });

    test("--help erklärt die Entscheidung und den Thread", async () => {
      const result = await kiste(["feedback", "--help"]);
      expect(result.stdout).toContain("Decision: picked #3 (your favorite was #2)");
      expect(result.stdout).toContain("Gewählt: #3 statt deines Favoriten #2.");
      expect(result.stdout).toContain("kiste comment --resolve <id>");
    });

    test("--help (ADR 0021): Pick statt aktueller Version, Take und Looks good, der Thread am Kandidaten", async () => {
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

  describe("nicht gebaute Wahl in einem Rohmaterial-Set (ADR 0021)", () => {
    const show = async (group: FeedbackGroup) => {
      const { fetch } = feedbackServer(() => ({ items: [{ ...group, raw: true }] }));
      return (await kiste(["feedback"], { env, fetch })).stdout;
    };
    const unbuilt = { number: 3, ref: "space/anker", version: null, url: null };
    const rawLine =
      "    Raw: yes, you build the target's versions from the candidates (kiste set built)";

    test("picked: Pick: #3 (not built yet) und die Zeile Raw: sagen, was zu tun ist; der Thread folgt", async () => {
      const stdout = await show(
        candidateSet({
          decision: decision({ pick: unbuilt, favorite: 1 }),
          threads: [
            thread({
              id: "c7",
              version: 3,
              createdAt: "2026-10-19T15:00:00.000Z",
              url: "http://localhost:3000/sets/space/lauf-1?c=3",
              comments: [
                {
                  id: "c7",
                  author: rainer,
                  body: "Gewählt: #3 statt deines Favoriten #1. Bau daraus eine neue Version.",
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
          "  Decision: picked #3 (your favorite was #1), by @rainer, 2026-10-19 15:00 UTC",
          "    Pick: #3 (not built yet)",
          "    Raw: build a new version of space/anker from #3, push it, report it with kiste set built space/lauf-1 3, then resolve the thread",
          "  Thread c7  candidate #3  (yours)  open since 2026-10-19 15:00 UTC",
        ].join("\n"),
      );
      expect(stdout).toContain(
        "      Gewählt: #3 statt deines Favoriten #1. Bau daraus eine neue Version.",
      );
      expect(stdout).not.toContain("null");
      // Die Zeile Raw: mit dem, was zu tun ist, ersetzt die allgemeine.
      expect(stdout).not.toContain(rawLine);
    });

    test("gebaute Wahl und Entscheidung ohne Wahl: die allgemeine Zeile Raw:; ein normales Set hat keine", async () => {
      expect(await show(candidateSet({ decision: decision({ favorite: 3 }) }))).toContain(
        [
          "  Decision: picked #3 (your favorite), by @rainer, 2026-10-19 15:00 UTC",
          "    Pick: space/anker v4  http://localhost:3000/p/space/a/anker?v=4",
          rawLine,
        ].join("\n"),
      );
      expect(await show(candidateSet({ decision: none() }))).toContain(
        ["  Decision: none fits, by @rainer, 2026-10-19 15:00 UTC", rawLine].join("\n"),
      );
      const { fetch } = feedbackServer(() => ({
        items: [candidateSet({ decision: decision({ favorite: 3 }) })],
      }));
      expect((await kiste(["feedback"], { env, fetch })).stdout).not.toContain("Raw:");
    });

    test("ohne Ziel und ohne Favorit: Raw: verlangt --asset", async () => {
      const stdout = await show(
        candidateSet({ decision: decision({ pick: { ...unbuilt, ref: null }, favorite: null }) }),
      );
      expect(stdout).toContain(
        [
          "  Decision: picked #3, by @rainer, 2026-10-19 15:00 UTC",
          "    Pick: #3 (not built yet)",
          "    Raw: build the asset from #3, push it, report it with kiste set built space/lauf-1 3 --asset <project/asset>, then resolve the thread",
        ].join("\n"),
      );
    });

    test("none fits mit nicht gebauter Wahl: keine verworfene Version der Wahl, nur die allgemeine Zeile Raw:", async () => {
      const stdout = await show(
        candidateSet({ decision: none({ pick: unbuilt, favorite: 1, reasons: ["style"] }) }),
      );
      expect(stdout).toContain(
        [
          "  Decision: none fits, by @rainer, 2026-10-19 15:00 UTC",
          "    Pick: #3 (not built yet; the version of your favorite in the target is rejected instead, if there is one)",
          rawLine,
          "    Reasons: style",
        ].join("\n"),
      );
      expect(stdout).not.toContain("Rejected:");
      expect(stdout).not.toContain("kiste set built space/lauf-1");
    });

    test("--json: die Wahl unverändert, mit version und url null", async () => {
      const { fetch } = feedbackServer(() => ({
        items: [candidateSet({ decision: decision({ pick: unbuilt }) })],
      }));
      const result = await kiste(["feedback", "--json"], { env, fetch });
      const { groups } = JSON.parse(result.stdout) as { groups: FeedbackGroup[] };
      expect(groups[0]?.decision?.pick).toEqual(unbuilt);
    });

    test("--help erklärt die nicht gebaute Wahl und den Weg über kiste set built", async () => {
      const { stdout } = await kiste(["feedback", "--help"]);
      expect(stdout).toContain("In a raw-material set (kiste set create --raw)");
      expect(stdout).toContain("Pick: #3 (not built yet)");
      expect(stdout).toContain(
        "Gewählt: #3 statt deines Favoriten #1. Bau daraus eine neue Version.",
      );
      expect(stdout).toContain("report it with kiste set built <project/set> 3");
      expect(stdout).toContain("its pick has version and url null while it is not built");
    });
  });

  test("--help erklärt, wie ein Agent „none fits“ beantwortet; Markierungen und Run decision gibt es nicht mehr", async () => {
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

  describe("verortete Threads", () => {
    const camera = { position: [0, 1, 5], target: [0, 0, 0], fov: 50 };
    /** Ein Thread mit einem Kommentar, damit die Ausgabe kurz bleibt. */
    const located = (id: string, fields: Partial<FeedbackThread>) =>
      thread({
        id,
        comments: [
          {
            id,
            author: rainer,
            body: `Kommentar ${id}`,
            createdAt: "2026-10-19T12:00:00.000Z",
            editedAt: null,
          },
        ],
        ...fields,
      });

    test("je verortetem Thread eine Zeile „Location“ mit Pixeln, Zeiten, Zeilen oder Knoten; ohne Ort keine", async () => {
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
          "space/anker  Anker  (asset, v2, draft)",
          "  http://localhost:3000/assets/space/anker",
          "  Thread c1  v2  (yours)  open since 2026-10-19 12:00 UTC",
          "    http://localhost:3000/assets/space/anker?v=2",
          "    Location: x 0.61 · y 0.56 (px 624/573)",
          "    @rainer, 2026-10-19 12:00 UTC:",
          "      Kommentar c1",
          "  Thread c2  v2  (yours)  open since 2026-10-19 12:00 UTC",
          "    http://localhost:3000/assets/space/anker?v=2",
          "    Location: 0:42-0:48",
          "    @rainer, 2026-10-19 12:00 UTC:",
          "      Kommentar c2",
          "  Thread c3  v2  (yours)  open since 2026-10-19 12:00 UTC",
          "    http://localhost:3000/assets/space/anker?v=2",
          "    Location: lines 12-14: “const x = 1; return x;”",
          "    @rainer, 2026-10-19 12:00 UTC:",
          "      Kommentar c3",
          "  Thread c4  v2  (yours)  open since 2026-10-19 12:00 UTC",
          "    http://localhost:3000/assets/space/anker?v=2",
          "    Location: node Hull_Aft · x 1.24 y 0.31 z -0.4 m",
          "    @rainer, 2026-10-19 12:00 UTC:",
          "      Kommentar c4",
          "  Thread c5  v2  (yours)  open since 2026-10-19 12:00 UTC",
          "    http://localhost:3000/assets/space/anker?v=2",
          "    @rainer, 2026-10-19 12:00 UTC:",
          "      Kommentar c5",
          "",
          `Next call: kiste feedback --since ${SINCE}`,
          "",
        ].join("\n"),
      );
    });

    test("--json: anchor und anchorPx stehen unverändert im Dokument", async () => {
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

    test("ein Rechteck nennt seine Pixel samt Größe; ein Anker mit Rendition (`on`) die Rendition", async () => {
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

    test("Texte im Anker (Zitat, Knoten) steuern das Terminal nicht und schleusen keine Zeilen ein", async () => {
      const esc = "\u001b";
      const evil = `${esc}[2Jweg\n\nkiste: gefälscht\n${esc}]0;pwned\u0007\nspace/falsch  Falsch  (asset, v1, draft)`;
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
        "space/anker  Anker  (asset, v2, draft)",
      ]);
      expect(lines.filter((l) => l.startsWith("    Location: "))).toHaveLength(2);
    });

    test("--help beschreibt die Zeile „Location“ und sagt, wo die Rohdaten stehen", async () => {
      const help = (await kiste(["feedback", "--help"])).stdout.replace(/\s+/g, " ");
      expect(help).toContain("Location:");
      expect(help).toContain("anchorPx");
      expect(help).toContain("px 624/573");
    });
  });

  test("nichts offen: leere Gruppen, und `nextSince` für den nächsten Abruf steht trotzdem da", async () => {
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

  test("blättert bis zur letzten Seite: Seiten nur mit dem Cursor, ein `nextSince` (das der ersten Seite)", async () => {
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
          // Das lieferte ein Server nie, der Vertrag sagt dasselbe auf allen Seiten; es zählt die erste.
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
      // Der Cursor trägt `project` und `since`; Angaben dazu zählten ohnehin nicht.
      { cursor: "cursor-2", limit: "100" },
      { cursor: "cursor-3", limit: "100" },
    ]);
  });

  test("eine Gruppe, die beim Blättern noch einmal kommt, steht einmal da: beide Fassungen vereinigt, bei gleicher ID gilt die spätere", async () => {
    const earlierRejection = {
      version: 2,
      versionId: "v2",
      reason: "Zu dunkel",
      rejectedBy: rainer,
      rejectedAt: "2026-10-19T12:30:00.000Z",
      url: "http://localhost:3000/assets/space/anker?v=2",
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
                // Nur in dieser Fassung: erst nach der ersten Seite erledigt oder erneut geändert.
                thread({ id: "alt", createdAt: "2026-10-19T09:00:00.000Z" }),
                thread({
                  id: "beide",
                  createdAt: "2026-10-19T10:00:00.000Z",
                  comments: thread().comments.slice(0, 1),
                }),
              ],
              rejection: earlierRejection,
            }),
            group({ assetId: "a2", ref: "space/b" }),
            candidateSet({ decision: none({ note: "früher" }) }),
          ],
          nextCursor: "next",
        };
      }
      return {
        items: [
          group({
            assetId: "a1",
            ref: "space/a",
            name: "Neuer Name",
            oldestAt: "2026-10-19T10:00:00.000Z",
            threads: [
              thread({ id: "neu", createdAt: "2026-10-19T12:00:00.000Z" }),
              thread({ id: "beide", createdAt: "2026-10-19T10:00:00.000Z" }),
            ],
            rejection: null,
          }),
          candidateSet({ decision: none({ note: "später" }) }),
        ],
      };
    });
    const result = await kiste(["feedback", "--json"], { env, fetch });
    const { groups } = JSON.parse(result.stdout);
    // Je Gruppe einmal, an der Stelle der ersten.
    expect(groups.map((g: FeedbackGroup) => g.ref)).toEqual(["space/a", "space/b", "space/lauf-1"]);
    const [a, , lauf] = groups as FeedbackGroup[];
    // Threads: alle drei, nach Alter; `beide` in der Fassung der späteren Seite (dort mit zwei Kommentaren).
    expect(a?.threads.map((t) => t.id)).toEqual(["alt", "beide", "neu"]);
    expect(a?.threads[1]?.comments).toHaveLength(2);
    // Sonst gilt die spätere Fassung der Gruppe; die Verwerfung der früheren bleibt, wenn die spätere keine hat.
    expect(a?.name).toBe("Neuer Name");
    expect(a?.oldestAt).toBe("2026-10-19T09:00:00.000Z");
    expect(a?.rejection).toEqual(earlierRejection);
    // Die Entscheidung der späteren Fassung gilt; Markierungen gibt es nicht mehr (#295).
    expect(lauf?.decision?.note).toBe("später");
    expect(lauf).not.toHaveProperty("marks");

    const human = await kiste(["feedback"], { env, fetch });
    expect(human.stdout).toContain("Open feedback: 3 groups.");
    expect(human.stdout.match(/space\/a {2}Anker/g)).toBeNull();
    expect(human.stdout.match(/space\/a {2}Neuer Name/g)).toHaveLength(1);
    expect(human.stdout.match(/Thread alt /g)).toHaveLength(1);
  });

  test("eine spätere Fassung mit eigener Verwerfung ersetzt die frühere", async () => {
    const later = {
      version: 3,
      versionId: "v3",
      reason: "Immer noch zu dunkel",
      rejectedBy: rainer,
      rejectedAt: "2026-10-19T14:00:00.000Z",
      url: "http://localhost:3000/assets/space/anker?v=3",
    };
    const { fetch } = feedbackServer((request) =>
      request.query.has("cursor")
        ? { items: [group({ rejection: later, threads: [] })] }
        : {
            items: [
              group({
                rejection: { ...later, version: 2, versionId: "v2", reason: "Zu dunkel" },
                threads: [],
              }),
            ],
            nextCursor: "next",
          },
    );
    const result = await kiste(["feedback", "--json"], { env, fetch });
    expect(JSON.parse(result.stdout).groups[0].rejection).toEqual(later);
  });

  test("ein Server, der denselben Cursor immer wieder nennt, lässt die CLI nicht endlos blättern", async () => {
    const { fetch, requests } = feedbackServer(() => ({ items: [group()], nextCursor: "immer" }));
    const result = await kiste(["feedback"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      `kiste: ${SERVER} sent the same page cursor twice. Try again later.\n`,
    );
    // Die erste Seite und die zweite mit dem Cursor; die dritte käme mit demselben und wird nicht geholt.
    expect(requests).toHaveLength(2);
  });

  test("--project und --since: Der Hinweis auf den nächsten Abruf behält das Projekt, auch mit Sonderzeichen", async () => {
    const { fetch, requests } = feedbackServer(() => ({ items: [] }));
    const plainName = await kiste(["feedback", "--project", "space-boys"], { env, fetch });
    expect(plainName.stdout).toContain(
      `Next call: kiste feedback --since ${SINCE} --project space-boys`,
    );
    const odd = await kiste(["feedback", "--project", "it's mine"], { env, fetch });
    expect(odd.stdout).toContain(`--project 'it'\\''s mine'`);
    expect(requests.map((r) => r.query.get("project"))).toEqual(["space-boys", "it's mine"]);
  });

  test("ein nextSince mit Zeilenumbruch oder Steuerzeichen schleust keine Zeile ein; --json gibt es unverändert aus", async () => {
    const evil = "2026-10-19T12:00:00Z\u001b[2J\nkiste: gefälscht";
    const { fetch } = feedbackServer(() => ({ items: [], nextSince: evil }));
    const human = await kiste(["feedback"], { env, fetch });
    expect(human.code).toBe(0);
    expect(human.stdout).not.toContain("\u001b");
    expect(human.stdout.split("\n").filter((line) => line.startsWith("kiste:"))).toEqual([]);
    expect(human.stdout).toContain(
      "Next call: kiste feedback --since '2026-10-19T12:00:00Z [2J kiste: gefälscht'\n",
    );
    const machine = await kiste(["feedback", "--json"], { env, fetch });
    expect(JSON.parse(machine.stdout).nextSince).toBe(evil);
  });

  test("--since: Datum oder Zeitpunkt mit Zeitzone; alles andere ist ein Aufruffehler, bevor etwas gesendet wird", async () => {
    const { fetch, requests } = feedbackServer(() => ({ items: [] }));
    await kiste(["feedback", "--since", "2026-10-19"], { env, fetch });
    await kiste(["feedback", "--since", "2026-10-19T10:00:00+02:00"], { env, fetch });
    expect(requests.map((r) => r.query.get("since"))).toEqual([
      "2026-10-19T00:00:00.000Z",
      "2026-10-19T08:00:00.000Z",
    ]);
    requests.length = 0;
    for (const bad of ["gestern", "2026-10-19T08:00:00", "2026-02-30"]) {
      const result = await kiste(["feedback", "--since", bad, "--json"], { env, fetch });
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout).error.code).toBe("usage");
    }
    const extra = await kiste(["feedback", "space"], { env, fetch });
    expect(extra.code).toBe(2);
    expect(extra.stderr).toContain("feedback takes no arguments");
    expect(requests).toEqual([]);
  });

  test("das Admin-Token hat kein Feedback: die Meldung des Servers, Exit 1", async () => {
    const { fetch } = feedbackServer(() =>
      json(
        {
          error: {
            code: "forbidden",
            message: "Offenes Feedback gibt es nur für Benutzer; das Admin-Token hat keinen",
          },
        },
        403,
      ),
    );
    const result = await kiste(["feedback"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      "kiste: Not allowed (HTTP 403): Offenes Feedback gibt es nur für Benutzer; das Admin-Token hat keinen\n",
    );
  });

  test("Text von anderen steuert das Terminal nicht und schleust keine Zeilen ein; das Token steht nirgends", async () => {
    const esc = "\u001b";
    const evil = `${esc}[2Jweg\n\nkiste: gefälscht\n${esc}]0;pwned\u0007\nspace/falsch  Falsch  (asset, v1, draft)\nBearer ${TOKEN}`;
    const items = [
      group({
        ref: `space/${esc}[31manker`,
        name: `Anker${esc}[0m\nZeile 2`,
        url: `http://x/${esc}[2J`,
        threads: [
          thread({
            comments: [
              {
                id: "c1",
                author: { ...rainer, handle: `r${esc}[1mainer` },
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
        // Auch die Notiz zur Entscheidung ist Text eines anderen.
        decision: none({
          note: evil.replace("kiste: gefälscht", "kiste: Notiz gefälscht"),
          by: { ...rainer, handle: `r${esc}[1mainer` },
        }),
      }),
    ];
    const { fetch } = feedbackServer(() => ({ items }));
    const human = await kiste(["feedback"], { env, fetch });
    expect(human.code).toBe(0);
    expect(human.stdout).not.toContain(esc);
    expect(human.stdout).not.toContain("\u0007");
    expect(human.stdout).not.toContain(TOKEN);
    // Der Kommentar steht eingerückt: Er kann weder eine Kopfzeile der Gruppe noch `kiste: …` nachahmen.
    const lines = human.stdout.split("\n");
    expect(lines.filter((l) => l.startsWith("kiste:"))).toEqual([]);
    // Dasselbe gilt für die Notiz der Entscheidung, und der Urheber steht in der Zeile des Blocks.
    expect(lines).toContain("      kiste: Notiz gefälscht");
    expect(lines).toContain("  Decision: none fits, by @r [1mainer, 2026-10-19 15:00 UTC");
    expect(lines.filter((l) => l.startsWith("space/"))).toEqual([
      // Namen und Refs stehen in einer Zeile: Steuerzeichen werden zu Leerzeichen (`plain`), der Rest ist nur Text.
      "space/ [31manker  Anker [0m Zeile 2  (asset, v2, draft)",
      "space/lauf-1  Lauf 1  (candidate set)",
    ]);
    const machine = await kiste(["feedback", "--json"], { env, fetch });
    expect(machine.stdout).not.toContain(esc);
    expect(machine.stdout).not.toContain(TOKEN);
  });
});

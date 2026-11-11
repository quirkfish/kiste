import type { Comment } from "@kiste/api";
import { COMMENTS_MAX_PAGE_SIZE } from "@kiste/core";
import { describe, expect, test } from "vitest";
import { ASSET, json, kiste, recordingFetch, SERVER, TOKEN, VERSION } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

const rainer = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;
const bot = { id: "u2", handle: "bot", name: "Bot", kind: "agent" } as const;

const v1 = {
  ...VERSION,
  id: "v1",
  number: 1,
  note: "erste Fassung",
  creator: bot,
  createdAt: "2026-10-19T10:00:00.000Z",
  status: "approved",
};
const v2 = { ...VERSION, note: "größer\nund blauer", creator: rainer };

const comment = (overrides: Partial<Comment>): Comment => ({
  id: "c1",
  assetId: "a1",
  versionId: "v2",
  version: 2,
  parentId: null,
  author: rainer,
  body: "Bitte größer",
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
    body: "Mache ich.\n\u001b[2Jmorgen",
    createdAt: "2026-10-19T12:05:00.000Z",
  }),
  comment({ id: "c3", version: 1, body: "Noch ein Punkt" }),
];

/** Ein Vorgänger, wie der Server ihn in `derivedFrom` eines Sets liefert. */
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
    /** Die Kette des Sets (`GET /candidate-sets/a1`, nur bei einem Set). */
    derivedFrom?: unknown[];
    /** Favorit, Wahl, Ziel und Entscheidung des Sets (ADR 0020). */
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
          tags: ["schiff", "stil/lowpoly"],
          description: "Der Anker\nder Flotte",
        },
      ),
    [`GET ${API}/assets/a1/versions`]: () => json({ items: options.versions ?? [v1, v2] }),
    [`GET ${API}/assets/a1/comments`]: () => json({ items: options.comments ?? comments }),
  });
}

describe("show", () => {
  test("Asset, Versionen mit Markierung der aktuellen, offene Kommentare mit Antworten", async () => {
    const { fetch, requests } = showServer();
    const result = await kiste(["show", "space/anker"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      [
        "space/anker  Anker",
        "Kind:      asset, model",
        "Status:    draft (version 2)",
        "Tags:      schiff, stil/lowpoly",
        "Created:   2026-10-19 10:00 UTC",
        "Updated:   2026-10-19 11:30 UTC",
        "About:     Der Anker der Flotte",
        "",
        "Versions (2):",
        "VERSION  STATUS    FILE       SIZE  BY       CREATED (UTC)     NOTE",
        "v1       approved  anker.glb  5 B   @bot     2026-10-19 10:00  erste Fassung",
        "v2*      draft     anker.glb  5 B   @rainer  2026-10-19 11:30  größer und blauer",
        "",
        "Open comments (2):",
        "  v2  @rainer, 2026-10-19 12:00: Bitte größer",
        "        @bot, 2026-10-19 12:05: Mache ich. [2Jmorgen",
        "  v1  @rainer, 2026-10-19 12:00: Noch ein Punkt",
        "",
      ].join("\n"),
    );
    expect(result.stdout).not.toContain("\u001b");
    expect(result.stderr).toBe("");
    // Die Kommentare werden auf offene beschränkt, vom Server, in großen Seiten.
    const commentRequest = requests.find((r) => r.path.endsWith("/comments"));
    expect(Object.fromEntries(commentRequest?.query ?? [])).toEqual({
      state: "open",
      limit: String(COMMENTS_MAX_PAGE_SIZE),
    });
  });

  test("Selbstprüfung: Spalte CHECKS mit bestanden/gesamt, nur wenn eine Version Checks hat", async () => {
    const checks = [
      { name: "triangles", pass: true, value: 1840 },
      { name: "scale", pass: false },
      { name: "uv", pass: true },
    ];
    const { fetch } = showServer({
      versions: [v1, { ...v2, metadata: { checks } }],
      comments: [],
    });
    const result = await kiste(["show", "space/anker"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      [
        "VERSION  STATUS    CHECKS  FILE       SIZE  BY       CREATED (UTC)     NOTE",
        "v1       approved  -       anker.glb  5 B   @bot     2026-10-19 10:00  erste Fassung",
        "v2*      draft     2/3     anker.glb  5 B   @rainer  2026-10-19 11:30  größer und blauer",
      ].join("\n"),
    );
  });

  test("offene Threads nennen ihren Ort (`@ x 0.61 · y 0.56`), Threads ohne Ort nichts; die Antworten bleiben ausgerichtet", async () => {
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
          body: "Mache ich.",
          createdAt: "2026-10-19T12:05:00.000Z",
        }),
        comment({ id: "c3", version: 1, body: "Noch ein Punkt" }),
        comment({
          id: "c4",
          body: "Zeile prüfen",
          anchor: { kind: "lines", from: 12, to: 14, quote: "const x = 1;" },
        }),
        comment({ id: "c5", body: "Übergang", anchor: { kind: "time", from: 42, to: 48 } }),
      ],
    });
    const result = await kiste(["show", "space/anker"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      [
        "Open comments (4):",
        "  v2  @rainer, 2026-10-19 12:00 @ x 0.61 · y 0.56: Bitte größer",
        "        @bot, 2026-10-19 12:05: Mache ich.",
        "  v1  @rainer, 2026-10-19 12:00: Noch ein Punkt",
        "  v2  @rainer, 2026-10-19 12:00 @ lines 12-14: Zeile prüfen",
        "  v2  @rainer, 2026-10-19 12:00 @ 0:42-0:48: Übergang",
        "",
      ].join("\n"),
    );
    // `--json` ist unverändert: Die Threads, wie die API sie liefert, mit Anker und Pixeln.
    const machine = await kiste(["show", "space/anker", "--json"], { env, fetch });
    const [first] = JSON.parse(machine.stdout).comments;
    expect(first).toMatchObject({
      anchor: { kind: "point", x: 0.61, y: 0.56 },
      anchorPx: { x: 624, y: 573 },
    });
  });

  test("--help sagt, wie ein Ort in der Liste steht und wo Pixel und Zitat zu finden sind", async () => {
    const help = (await kiste(["show", "--help"])).stdout.replace(/\s+/g, " ");
    expect(help).toContain("@ x 0.61 · y 0.56");
    expect(help).toContain("kiste feedback");
  });

  test("blättert durch alle Seiten der offenen Kommentare, nichts geht verloren", async () => {
    // Drei Seiten: Thread c1 mit Antwort c2 über die Seitengrenze, dann c3.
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
    const result = await kiste(["show", "space/anker"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      [
        "Open comments (2):",
        "  v2  @rainer, 2026-10-19 12:00: Bitte größer",
        "        @bot, 2026-10-19 12:05: Mache ich. [2Jmorgen",
        "  v1  @rainer, 2026-10-19 12:00: Noch ein Punkt",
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
    const machine = await kiste(["show", "space/anker", "--json"], { env, fetch });
    expect(JSON.parse(machine.stdout).comments.map((c: { id: string }) => c.id)).toEqual([
      "c1",
      "c2",
      "c3",
    ]);
  });

  test("--json: Asset, Versionen und offene Kommentare, wie die API sie liefert", async () => {
    const result = await kiste(["show", "space/anker", "--json"], {
      env,
      fetch: showServer().fetch,
    });
    const parsed = JSON.parse(result.stdout);
    expect(Object.keys(parsed)).toEqual(["asset", "versions", "comments"]);
    expect(parsed.asset.ref).toBe("space/anker");
    expect(parsed.versions.map((v: { number: number }) => v.number)).toEqual([1, 2]);
    expect(parsed.comments.map((c: { id: string }) => c.id)).toEqual(["c1", "c2", "c3"]);
    expect(result.stderr).toBe("");
  });

  test("ohne Versionen und ohne Kommentare", async () => {
    const { fetch } = showServer({
      asset: { ...ASSET, status: null, currentVersion: null, description: "" },
      versions: [],
      comments: [],
    });
    const result = await kiste(["show", "space/anker"], { env, fetch });
    expect(result.stdout).toContain("Status:    -");
    expect(result.stdout).toContain("Tags:      -");
    expect(result.stdout).toContain("Versions (0):\nNo versions.");
    expect(result.stdout).toContain("Open comments (0):\nNo open comments.");
  });

  test("ein Kandidaten-Set ist lesbar; seine Versionen sind die Kandidaten", async () => {
    const { fetch } = showServer({
      asset: { ...ASSET, kind: "candidate_set", status: null, currentVersion: null },
      comments: [],
    });
    const result = await kiste(["show", "space/anker"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Kind:      candidate set (its versions are the candidates)");
    expect(result.stdout).toContain("v1 ");
    expect(result.stdout).not.toContain("v1*");
  });

  test("ein Set, das aus anderen hervorging, zeigt seine Kette; die Kette kommt von GET /candidate-sets/{id}, ohne alle Kandidaten", async () => {
    const chain = [
      predecessor("space/lauf-1", 3, "Lauf 1"),
      predecessor("space/lauf-1", 11, "Lauf 1"),
      predecessor("space/lauf-0", 2, "Lauf 0"),
    ];
    const { fetch, requests } = showServer({
      asset: { ...ASSET, kind: "candidate_set", status: null, currentVersion: null },
      comments: [],
      derivedFrom: chain,
    });
    const result = await kiste(["show", "space/anker"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      [
        "Updated:   2026-10-19 11:30 UTC",
        "Derived from: space/lauf-1#3,#11 (Lauf 1); space/lauf-0#2 (Lauf 0)",
        "",
        "Versions (2):",
      ].join("\n"),
    );
    const setRequest = requests.find((r) => r.path === `${API}/candidate-sets/a1`);
    expect(Object.fromEntries(setRequest?.query ?? [])).toEqual({ limit: "1" });

    // --json: die Kette steht zusätzlich im Dokument, so wie die API sie liefert.
    const machine = await kiste(["show", "space/anker", "--json"], { env, fetch });
    const parsed = JSON.parse(machine.stdout);
    expect(Object.keys(parsed)).toEqual(["asset", "versions", "comments", "derivedFrom"]);
    expect(parsed.derivedFrom).toEqual(chain);
  });

  test("ein Set ohne Vorgänger und ein Asset zeigen keine Zeile und kein derivedFrom; ein Asset ruft die Set-Route nicht", async () => {
    const set = showServer({
      asset: { ...ASSET, kind: "candidate_set", status: null, currentVersion: null },
      comments: [],
    });
    const fromSet = await kiste(["show", "space/anker"], { env, fetch: set.fetch });
    expect(fromSet.stdout).not.toContain("Derived from");
    const setJson = await kiste(["show", "space/anker", "--json"], { env, fetch: set.fetch });
    expect(Object.keys(JSON.parse(setJson.stdout))).toEqual(["asset", "versions", "comments"]);

    const asset = showServer();
    const fromAsset = await kiste(["show", "space/anker"], { env, fetch: asset.fetch });
    expect(fromAsset.stdout).not.toContain("Derived from");
    expect(asset.requests.map((r) => r.path)).not.toContain(`${API}/candidate-sets/a1`);
  });

  test("ein Set mit Ziel, Favorit, Wahl und Entscheidung zeigt sie; --json hat sie, wie die API sie liefert", async () => {
    const choice = {
      favorite: 2,
      pick: 3,
      target: {
        id: "a9",
        ref: "space/anker",
        name: "Anker",
        version: 4,
        url: `${SERVER}/p/space/a/anker?v=4`,
      },
      decision: {
        kind: "picked",
        pick: { number: 3, ref: "space/anker", version: 4, url: `${SERVER}/p/space/a/anker?v=4` },
        favorite: 2,
        reasons: [],
        note: "",
        by: rainer,
        at: "2026-10-19T15:00:00.000Z",
      },
    };
    const { fetch } = showServer({
      asset: { ...ASSET, kind: "candidate_set", status: null, currentVersion: null },
      comments: [],
      choice,
    });
    const result = await kiste(["show", "space/anker"], { env, fetch });
    expect(result.stdout).toContain(
      [
        "Updated:   2026-10-19 11:30 UTC",
        "Target:    space/anker, version 4 is the pick",
        "Favorite:  #2 (the agent's)",
        "Pick:      #3",
        "Decision:  picked, by @rainer, 2026-10-19 15:00 UTC",
        "",
      ].join("\n"),
    );
    const parsed = JSON.parse(
      (await kiste(["show", "space/anker", "--json"], { env, fetch })).stdout,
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

    // Nur ein Ziel, ohne Wahl: eine Zeile ohne Version.
    const only = showServer({
      asset: { ...ASSET, kind: "candidate_set", status: null, currentVersion: null },
      comments: [],
      choice: { target: { ...choice.target, version: null } },
    });
    const plainTarget = (await kiste(["show", "space/anker"], { env, fetch: only.fetch })).stdout;
    expect(plainTarget).toContain("Target:    space/anker\n");
    expect(plainTarget).not.toContain("Favorite:");
  });

  test("ein Rohmaterial-Set (ADR 0021): Zeile Raw:, eine nicht gebaute Wahl ist (not built yet); --json hat raw", async () => {
    const setAsset = { ...ASSET, kind: "candidate_set", status: null, currentVersion: null };
    const target = {
      id: "a9",
      ref: "space/anker",
      name: "Anker",
      version: null,
      currentVersion: 2,
      url: `${SERVER}/p/space/a/anker`,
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
          pick: { number: 3, ref: "space/anker", version: null, url: null },
          favorite: 1,
          reasons: [],
          note: "",
          by: rainer,
          at: "2026-10-19T15:00:00.000Z",
        },
      },
    });
    const result = await kiste(["show", "space/anker"], { env, fetch: unbuilt.fetch });
    expect(result.stdout).toContain(
      [
        "Updated:   2026-10-19 11:30 UTC",
        "Raw:       yes, the agent builds the target's versions from the candidates (kiste set built)",
        "Target:    space/anker",
        "Favorite:  #1 (the agent's)",
        "Pick:      #3 (not built yet)",
        "Decision:  picked, by @rainer, 2026-10-19 15:00 UTC",
        "",
      ].join("\n"),
    );
    const parsed = JSON.parse(
      (await kiste(["show", "space/anker", "--json"], { env, fetch: unbuilt.fetch })).stdout,
    );
    expect(parsed.raw).toBe(true);
    expect(parsed.decision.pick).toEqual({
      number: 3,
      ref: "space/anker",
      version: null,
      url: null,
    });

    // Gebaut: die Version der Wahl im Ziel, ohne Zusatz.
    const built = showServer({
      asset: setAsset,
      comments: [],
      choice: { raw: true, favorite: 3, pick: 3, target: { ...target, version: 2 } },
    });
    const builtOut = (await kiste(["show", "space/anker"], { env, fetch: built.fetch })).stdout;
    expect(builtOut).toContain("Target:    space/anker, version 2 is the pick\n");
    expect(builtOut).toContain("Pick:      #3\n");
    // Ohne Entscheidung, die Version der Wahl ging per set built an einen anderen Kandidaten: nicht gebaut.
    const moved = showServer({
      asset: setAsset,
      comments: [],
      choice: { raw: true, favorite: 3, pick: 3, target },
    });
    expect((await kiste(["show", "space/anker"], { env, fetch: moved.fetch })).stdout).toContain(
      "Pick:      #3 (not built yet)\n",
    );
    // Genommen ohne Ziel (Nehmen legt keins an): Die Entscheidung sagt, dass die Wahl nicht gebaut ist.
    const decided = (pick: unknown) => ({
      kind: "picked",
      pick,
      favorite: null,
      reasons: [],
      note: "",
      by: rainer,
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
    expect((await kiste(["show", "space/anker"], { env, fetch: noTarget.fetch })).stdout).toContain(
      "Pick:      #2 (not built yet)\n",
    );
    // Ziel in einem anderen Projekt: Die API verbirgt `target` und `decision.pick`; die Wahl bleibt ohne Zusatz, wie
    // bei MCP. Ohne Entscheidung ist sie gebaut, denn Favorit wird in einem Rohmaterial-Set nur ein gebauter Kandidat.
    for (const choice of [
      { raw: true, favorite: 2, pick: 2 },
      { raw: true, favorite: 2, pick: 2, decision: decided(null) },
    ]) {
      const hidden = showServer({ asset: setAsset, comments: [], choice });
      const hiddenOut = (await kiste(["show", "space/anker"], { env, fetch: hidden.fetch })).stdout;
      expect(hiddenOut).toContain("Pick:      #2\n");
      expect(hiddenOut).not.toContain("not built yet");
    }

    // Ein normales Set ohne Version der Wahl (Ziel verborgen) bleibt ohne Zusatz, ohne Raw: und ohne raw in --json.
    const normal = showServer({ asset: setAsset, comments: [], choice: { raw: false, pick: 2 } });
    const normalOut = (await kiste(["show", "space/anker"], { env, fetch: normal.fetch })).stdout;
    expect(normalOut).toContain("Pick:      #2\n");
    expect(normalOut).not.toContain("Raw:");
    const normalJson = JSON.parse(
      (await kiste(["show", "space/anker", "--json"], { env, fetch: normal.fetch })).stdout,
    );
    expect(normalJson).not.toHaveProperty("raw");
  });

  test("--help erklärt die Zeile Raw: und eine nicht gebaute Wahl", async () => {
    const { stdout } = await kiste(["show", "--help"]);
    expect(stdout).toContain("A raw-material set (kiste set create --raw) has a line Raw: yes");
    expect(stdout).toContain("a pick shows (not built yet) until the agent reports a version");
  });

  test("Namen und Referenzen der Kette steuern das Terminal nicht und schleusen keine Zeile ein", async () => {
    const { fetch } = showServer({
      asset: { ...ASSET, kind: "candidate_set", status: null, currentVersion: null },
      comments: [],
      derivedFrom: [
        {
          ...predecessor("space/lauf-1", 3, "Lauf\u001b[2J\nkiste: gefälscht"),
          ref: "space/\u001b[31mx",
        },
      ],
    });
    const result = await kiste(["show", "space/anker"], { env, fetch });
    expect(result.stdout).not.toContain("\u001b");
    expect(result.stdout.split("\n").filter((line) => line.startsWith("kiste:"))).toEqual([]);
    expect(result.stdout).toContain("Derived from: space/ [31mx#3 (Lauf [2J kiste: gefälscht)\n");
  });

  test("--help erklärt die Zeile Derived from", async () => {
    const result = await kiste(["show", "--help"]);
    expect(result.stdout).toContain("Derived from:");
    expect(result.stdout).toContain("--derived-from");
  });

  test("unbekanntes Asset: Exit 1; Aufruffehler: Exit 2", async () => {
    const { fetch, requests } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () =>
        json({ error: { code: "not_found", message: "weg" } }, 404),
    });
    const unknown = await kiste(["show", "space/gibtsnicht"], { env, fetch });
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("Asset space/gibtsnicht not found");
    expect(requests).toHaveLength(1);
    for (const argv of [["show"], ["show", "a/b", "c/d"], ["show", "anker"]]) {
      expect((await kiste(argv, { env, fetch })).code).toBe(2);
    }
  });
});

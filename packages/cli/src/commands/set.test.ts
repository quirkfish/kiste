import { existsSync, mkdirSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Asset } from "@kiste/api";
import { DIRECT_UPLOAD_LIMIT } from "@kiste/api";
import { describe, expect, test } from "vitest";
import {
  ASSET,
  json,
  kiste,
  type Recorded,
  recordingFetch,
  SERVER,
  sha256Of,
  TOKEN,
  TUS_BLOB_SHA,
  tempDir,
  tusRoutes,
  VERSION,
  withFakeTime,
} from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

// Ein Set hat Felder, die `Asset` nicht kennt (Zähler, Herkunft); die Tests brauchen nur `kind` und die IDs.
const SET = {
  ...ASSET,
  id: "s1",
  kind: "candidate_set",
  ref: "space/lauf-1",
  slug: "lauf-1",
  name: "Lauf 1",
  url: `${SERVER}/p/space/sets/lauf-1`,
  currentVersion: null,
  status: null,
  provenance: {},
  counts: { none: 0, favorite: 0, rejected: 0, total: 0, promoted: 0 },
  creator: null,
  previewSha256s: [],
  outcome: null,
  derivedFrom: [],
} as unknown as Asset;

const jsonBody = (request: Recorded | undefined) => JSON.parse(request?.body.toString() || "null");
const only = (requests: Recorded[], method: string, path: string) =>
  requests.filter((r) => r.method === method && r.path === path);
const CANDIDATES = `${API}/candidate-sets/s1/candidates`;

type Reply = Response | Promise<Response>;

type ServerOptions = {
  /** Wie viele Kandidaten das Set schon hat (Nummern 1 bis n), für `GET /candidate-sets/s1` und `promote`. */
  existing?: number;
  /** Antwortet statt des Servers (n-ter Versuch der Route, auch Wiederholungen); `undefined` lässt die Anfrage durch. */
  onCreate?: (request: Recorded, attempt: number) => Reply | undefined;
  onCandidates?: (request: Recorded, attempt: number) => Reply | undefined;
  onPromote?: (request: Recorded, attempt: number) => Reply | undefined;
  /** Der Server verarbeitet die Anfrage, die Antwort geht unterwegs verloren (n-ter Versuch der Route). */
  loseResponse?: (route: "create" | "candidates" | "promote", attempt: number) => boolean;
  /** Zusätzliche Routen, etwa die eines tus-Servers. */
  routes?: Record<string, (request: Recorded) => Response | Promise<Response>>;
};

/**
 * Ein Server mit dem Set `space/lauf-1` und dem Asset `space/anker`. Er verhält sich beim Anlegen der Kandidaten und beim
 * Übernehmen wie der echte (ADR 0011): Derselbe `Idempotency-Key` mit derselben Anfrage ergibt die erste Antwort, mit
 * einer anderen 422 (Fehler werden nicht gespeichert); ein schon übernommener Kandidat ergibt 409. So zeigt `candidates`
 * am Ende, ob etwas doppelt entstand.
 */
function setServer(options: ServerOptions = {}) {
  const { existing = 0, onCreate, onCandidates, onPromote, loseResponse } = options;
  const sizes = new Map<string, number>();
  /** Die angelegten Kandidaten nach Nummer: so viele, wie wirklich entstanden sind. */
  const candidates = new Map<number, Record<string, unknown>>();
  for (let n = 1; n <= existing; n++) candidates.set(n, candidate(n, `old-${n}.png`));
  const promoted = new Set<string>();
  const stored = new Map<string, { body: string; response: unknown; status: number }>();
  /** Die Slugs der angelegten Sets: so viele, wie wirklich entstanden sind. */
  const sets: string[] = [];
  const attempts = { create: 0, candidates: 0, promote: 0 };

  /** Wie die Idempotenz-Middleware: gespeicherte Antwort, 422 bei anderem Inhalt, sonst `create`. */
  function idempotent(request: Recorded, create: () => { status: number; body: unknown }) {
    const id = `${request.path}:${request.headers.get("idempotency-key")}`;
    const body = request.body.toString();
    const earlier = stored.get(id);
    if (earlier) {
      return earlier.body === body
        ? json(earlier.response, earlier.status)
        : json({ error: { code: "idempotency_key_reused", message: "anderer Inhalt" } }, 422);
    }
    const created = create();
    if (created.status < 300)
      stored.set(id, { body, response: created.body, status: created.status });
    return json(created.body, created.status);
  }

  /** Antwortet wie `respond`; geht die Antwort verloren, hat der Server trotzdem verarbeitet. */
  function route(name: keyof typeof attempts, respond: () => Reply) {
    const attempt = ++attempts[name];
    const response = respond();
    if (loseResponse?.(name, attempt)) throw new TypeError("fetch failed");
    return response;
  }

  const server = recordingFetch({
    [`GET ${API}/assets/by-ref`]: (r) => {
      const ref = r.query.get("ref");
      if (ref === SET.ref) return json(SET);
      if (ref === ASSET.ref) return json(ASSET);
      if (ref === "other/anker") return json({ ...ASSET, ref, projectId: "p2" });
      return json({ error: { code: "not_found", message: "Asset nicht gefunden" } }, 404);
    },
    [`POST ${API}/projects/space/candidate-sets`]: (r) =>
      route("create", () => {
        const early = onCreate?.(r, attempts.create);
        if (early) return early;
        return idempotent(r, () => {
          sets.push(`lauf-${sets.length + 1}`);
          return {
            status: 201,
            body: { ...SET, ...jsonBody(r), ref: `space/${sets.at(-1)}` },
          };
        });
      }),
    [`PUT ${API}/blobs`]: (r) => {
      const sha256 = sha256Of(r.body);
      sizes.set(sha256, r.body.length);
      return json({ sha256, size: r.body.length, mime: r.headers.get("content-type") }, 201);
    },
    [`POST ${CANDIDATES}`]: (r) =>
      route("candidates", () => {
        const early = onCandidates?.(r, attempts.candidates);
        if (early) return early;
        return idempotent(r, () => {
          const created = (jsonBody(r).candidates as Record<string, unknown>[]).map((spec) => {
            const number = candidates.size + 1;
            const file = (spec.files as { path: string; sha256: string }[])[0];
            const made = candidate(number, file?.path ?? "", sizes.get(file?.sha256 ?? ""), spec);
            candidates.set(number, made);
            return made;
          });
          return { status: 201, body: { items: created } };
        });
      }),
    [`GET ${API}/candidate-sets/s1`]: (r) => {
      const limit = Number(r.query.get("limit") ?? 100);
      const after = Number(r.query.get("cursor") ?? 0);
      const all = [...candidates.values()].filter((c) => (c.number as number) > after);
      const page = all.slice(0, limit);
      return json({
        ...SET,
        candidates: page,
        nextCursor: all.length > limit ? String(page.at(-1)?.number) : undefined,
      });
    },
    [`POST ${API}/candidate-sets/s1/promote`]: (r) =>
      route("promote", () => {
        const early = onPromote?.(r, attempts.promote);
        if (early) return early;
        return idempotent(r, () => {
          const body = jsonBody(r);
          if (body.ids.some((id: string) => promoted.has(id))) {
            return {
              status: 409,
              body: { error: { code: "conflict", message: "Bereits übernommen" } },
            };
          }
          for (const id of body.ids) promoted.add(id);
          return {
            status: 201,
            body: {
              asset: { ...ASSET, ref: body.target.kind === "new-asset" ? "space/neu" : ASSET.ref },
              versions: body.ids.map((_: string, i: number) => ({ ...VERSION, number: i + 1 })),
            },
          };
        });
      }),
    ...options.routes,
  });
  return { ...server, candidates, promoted, sets };
}

/** Ein Kandidat, wie der Server ihn liefert (die Felder, die die CLI liest, dazu das Nötigste). */
function candidate(number: number, path: string, size = 1, spec: Record<string, unknown> = {}) {
  return {
    ...VERSION,
    ...spec,
    id: `k${number}`,
    assetId: "s1",
    number,
    files: [{ path, sha256: sha256Of(path), role: "main", size, mime: "image/png" }],
    mark: "none",
    markedBy: null,
    markedAt: null,
    promoted: null,
    targetVersion: null,
    thumbnailSha256: null,
  };
}

/** Dateien in einem Temp-Verzeichnis, das nach dem Test verschwindet. */
function files(contents: Record<string, string | Uint8Array>) {
  const dir = tempDir();
  const paths: Record<string, string> = {};
  for (const [name, data] of Object.entries(contents)) {
    const path = join(dir, name);
    writeFileSync(path, data);
    paths[name] = path;
  }
  return { dir, paths };
}

/** `n` kleine Dateien mit verschiedenem Inhalt: `img-001.png`, … */
function manyFiles(n: number) {
  const contents: Record<string, string> = {};
  for (let i = 1; i <= n; i++) contents[`img-${String(i).padStart(3, "0")}.png`] = `bild ${i}`;
  const made = files(contents);
  return { ...made, list: Object.values(made.paths) };
}

describe("set", () => {
  test("ohne oder mit unbekanntem Unterbefehl, und mit Optionen eines anderen: Aufruffehler (Exit 2), nichts gesendet", async () => {
    const { fetch, requests } = setServer();
    const none = await kiste(["set"], { env, fetch });
    expect(none.code).toBe(2);
    expect(none.stderr).toContain("set needs a subcommand: create, add, favorite, promote.");
    const unknown = await kiste(["set", "delete", "space/lauf-1"], { env, fetch });
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain(
      'set needs a subcommand: create, add, favorite, promote, not "delete".',
    );
    const foreign = await kiste(["set", "add", "space/lauf-1", "a.png", "--new", "x"], {
      env,
      fetch,
    });
    expect(foreign.code).toBe(2);
    expect(foreign.stderr).toBe('kiste: --new does not go with "set add".\n');
    const foreign2 = await kiste(["set", "create", "space", "x", "--provenance-from", "x.jsonl"], {
      env,
      fetch,
    });
    expect(foreign2.stderr).toBe('kiste: --provenance-from does not go with "set create".\n');
    expect(requests).toEqual([]);
  });

  test("die Hilfe nennt alle vier Unterbefehle", async () => {
    const result = await kiste(["set", "--help"]);
    expect(result.code).toBe(0);
    for (const line of [
      "set create <project> <name>",
      "set add <project/set> <file…>",
      "set favorite <project/set> <number>",
      "set promote <project/set> <number…>",
    ]) {
      expect(result.stdout).toContain(line);
    }
    expect((await kiste(["--help"])).stdout).toContain("set <create|add|favorite|promote> …");
  });
});

describe("set create", () => {
  test("legt ein leeres Set an und gibt seine Referenz aus; --provenance gilt für alle Kandidaten", async () => {
    const { fetch, requests } = setServer();
    const result = await kiste(
      ["set", "create", "space", "Lauf 1", "--provenance", '{"tool": "comfyui"}'],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Created candidate set space/lauf-1\nWeb UI: http://kiste.test:3000/p/space/sets/lauf-1\nAdd candidates with: kiste set add space/lauf-1 <files…>\n",
    );
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `POST ${API}/projects/space/candidate-sets`,
    ]);
    expect(jsonBody(requests[0])).toEqual({ name: "Lauf 1", provenance: { tool: "comfyui" } });

    const machine = await kiste(["set", "create", "space", "Lauf 1", "--json"], { env, fetch });
    // Ein zweiter Lauf ohne gleichen Schlüssel ist ein zweites Set (die Attrappe zählt wie der Server).
    expect(JSON.parse(machine.stdout)).toMatchObject({
      ref: "space/lauf-2",
      kind: "candidate_set",
    });
    expect(jsonBody(requests[1])).toEqual({ name: "Lauf 1" });
    expect(machine.stderr).toBe("");
  });

  test("ein unbekanntes Projekt: Exit 1 mit klarer Meldung; Aufruffehler: Exit 2", async () => {
    const { fetch } = setServer();
    const missing = await kiste(["set", "create", "gibtsnicht", "Lauf"], { env, fetch });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("Project gibtsnicht not found");
    for (const argv of [
      ["set", "create"],
      ["set", "create", "space"],
      ["set", "create", "space", "a", "b"],
      ["set", "create", " ", "a"],
      ["set", "create", "space", " "],
      ["set", "create", "space", "a", "--provenance", "[1]"],
    ]) {
      expect((await kiste(argv, { env, fetch })).code).toBe(2);
    }
  });

  test("das Token steht in keiner Ausgabe, auch wenn der Server es zitiert", async () => {
    const { fetch } = setServer({
      routes: {
        [`POST ${API}/projects/space/candidate-sets`]: () =>
          json({ error: { code: "boom", message: `kaputt: Bearer ${TOKEN}` } }, 500),
      },
    });
    for (const extra of [[], ["--json"]]) {
      const result = await kiste(["set", "create", "space", "Lauf", ...extra], { env, fetch });
      expect(result.code).toBe(1);
      expect(result.stdout + result.stderr).toContain("HTTP 500");
      expect(result.stdout + result.stderr).not.toContain(TOKEN);
    }
  });

  test("jeder Aufruf trägt einen Idempotency-Key; --idempotency-key bestimmt ihn, ein ungültiger ist ein Aufruffehler", async () => {
    const server = setServer();
    await kiste(["set", "create", "space", "Lauf"], { env, fetch: server.fetch });
    await kiste(["set", "create", "space", "Lauf"], { env, fetch: server.fetch });
    await kiste(["set", "create", "space", "Lauf", "--idempotency-key", "lauf-0815"], {
      env,
      fetch: server.fetch,
    });
    const keys = server.requests.map((r) => r.headers.get("idempotency-key"));
    expect(keys[0]).toMatch(/^[0-9a-f]{32}$/);
    // Ohne Angabe ist jeder Lauf ein neuer Vorgang.
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe("lauf-0815");

    const bad = await kiste(
      ["set", "create", "space", "Lauf", "--idempotency-key", "mit Leerzeichen"],
      {
        env,
        fetch: server.fetch,
      },
    );
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("--idempotency-key must be");
    expect(server.requests).toHaveLength(3);
  });

  test("derselbe Befehl mit demselben --idempotency-key in einem neuen Lauf legt kein zweites Set an", async () => {
    const server = setServer();
    const argv = ["set", "create", "space", "Lauf", "--idempotency-key", "lauf-7", "--json"];
    const first = await kiste(argv, { env, fetch: server.fetch });
    const second = await kiste(argv, { env, fetch: server.fetch });
    expect(first.code).toBe(0);
    expect(second.stdout).toBe(first.stdout);
    expect(server.sets).toEqual(["lauf-1"]);
    // Ohne Schlüssel (hier: mit einem neuen) ist es ein zweites Set.
    await kiste(["set", "create", "space", "Lauf", "--idempotency-key", "lauf-8"], {
      env,
      fetch: server.fetch,
    });
    expect(server.sets).toEqual(["lauf-1", "lauf-2"]);
  });

  test("Antwort geht verloren: derselbe Aufruf mit demselben Schlüssel, es entsteht kein zweites Set", async () => {
    // Der Server legt an, die Antwort kommt nie an.
    const server = setServer({
      loseResponse: (route, attempt) => route === "create" && attempt === 1,
    });
    const result = await withFakeTime(() =>
      kiste(["set", "create", "space", "Lauf"], { env, fetch: server.fetch }),
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Created candidate set space/lauf-1");
    expect(server.requests).toHaveLength(2);
    expect(server.requests[1]?.headers.get("idempotency-key")).toBe(
      server.requests[0]?.headers.get("idempotency-key"),
    );
    expect(server.sets).toEqual(["lauf-1"]);
  });

  test("der Server ist dauerhaft weg: der Hinweis nennt den Schlüssel; mit eigenem Schlüssel nicht; derselbe Schlüssel gilt für alle Versuche", async () => {
    const server = setServer({
      onCreate: () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      },
    });
    const result = await withFakeTime(() =>
      kiste(["set", "create", "space", "Lauf", "--json"], { env, fetch: server.fetch }),
    );
    expect(result.code).toBe(1);
    const keys = new Set(server.requests.map((r) => r.headers.get("idempotency-key")));
    expect(keys.size).toBe(1);
    expect(server.requests).toHaveLength(7);
    expect(JSON.parse(result.stdout).error.message).toBe(
      `Cannot connect to ${SERVER} (ECONNRESET). Run the same command again with --idempotency-key ${[...keys][0]} to be sure nothing is created twice.`,
    );
    const given = await withFakeTime(() =>
      kiste(["set", "create", "space", "Lauf", "--idempotency-key", "mein-lauf"], {
        env,
        fetch: server.fetch,
      }),
    );
    expect(given.stderr).toBe(`kiste: Cannot connect to ${SERVER} (ECONNRESET)\n`);
  });

  test("nach Strg+C oder einer Zeitüberschreitung steht der Hinweis auch: Die Anfrage kann angekommen sein", async () => {
    const controller = new AbortController();
    const hanging = setServer({
      onCreate: () => {
        controller.abort();
        return new Promise<Response>(() => {});
      },
    });
    const cancelled = await kiste(["set", "create", "space", "Lauf"], {
      env,
      fetch: hanging.fetch,
      signal: controller.signal,
    });
    expect(cancelled.code).toBe(1);
    expect(cancelled.stderr).toMatch(
      /^kiste: Cancelled\. Run the same command again with --idempotency-key [0-9a-f]{32} to be sure nothing is created twice\.\n$/,
    );

    // Die Frist eines Aufrufs (30 s) lässt sich im Test nicht abwarten; der Fehler, den `fetch` bei ihr wirft, genügt.
    const timedOut = setServer({
      onCreate: () => {
        throw new DOMException("The operation timed out", "TimeoutError");
      },
    });
    const late = await kiste(["set", "create", "space", "Lauf"], { env, fetch: timedOut.fetch });
    expect(late.code).toBe(1);
    expect(late.stderr).toMatch(
      /^kiste: .* did not answer in time\. Run the same command again with --idempotency-key [0-9a-f]{32} to be sure/,
    );
  });

  test("ein endgültiger Fehler (hier 409, Slug vergeben) bekommt keinen Hinweis auf einen neuen Lauf", async () => {
    const { fetch } = setServer({
      onCreate: () => json({ error: { code: "conflict", message: "Slug vergeben" } }, 409),
    });
    const result = await kiste(["set", "create", "space", "Lauf"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(`kiste: ${SERVER} answered HTTP 409: Slug vergeben\n`);
  });

  test("Steuerzeichen in der Referenz des Sets erreichen die Ausgabe nicht", async () => {
    const { fetch } = setServer({
      onCreate: () =>
        json(
          {
            ...SET,
            ref: "space/ein\u001b[2J\nzwei",
            url: `${SERVER}/p/space/sets/ein\u001b[2J\nzwei`,
          },
          201,
        ),
    });
    const result = await kiste(["set", "create", "space", "Lauf"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain("\u001b");
    expect(result.stdout.split("\n")).toEqual([
      "Created candidate set space/ein [2J zwei",
      "Web UI: http://kiste.test:3000/p/space/sets/ein [2J zwei",
      "Add candidates with: kiste set add space/ein [2J zwei <files…>",
      "",
    ]);
  });
});

describe("set add", () => {
  test("lädt die Dateien hoch und legt je eine als Kandidat an: Herkunft nur für Dateien mit Zeile, Schlüssel je Stapel", async () => {
    const { dir, paths } = files({
      "a.png": "bild a",
      "b.png": "bild b",
      "c.png": "bild c",
      // BOM, CRLF, eine leere Zeile; die Pfade dürfen anders geschrieben sein als auf der Kommandozeile.
      "prov.jsonl": "",
    });
    writeFileSync(
      join(dir, "prov.jsonl"),
      `\uFEFF${JSON.stringify({ file: join(dir, ".", "a.png"), seed: 7, prompt: "ein Anker" })}\r\n\r\n${JSON.stringify({ file: join(dir, "x", "..", "c.png"), seed: "123456789012345678901", extra: { a: [1] } })}\r\n`,
    );
    const { fetch, requests } = setServer();
    const result = await kiste(
      [
        "set",
        "add",
        "space/lauf-1",
        paths["a.png"] ?? "",
        paths["b.png"] ?? "",
        paths["c.png"] ?? "",
        "--provenance-from",
        join(dir, "prov.jsonl"),
        "--idempotency-key",
        "lauf-7",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("Adding 3 files to space/lauf-1…\n");
    expect(result.stdout).toBe(
      [
        "Added 3 candidates to space/lauf-1.",
        "Web UI: http://kiste.test:3000/p/space/sets/lauf-1",
        "CANDIDATE  FILE   SIZE",
        "#1         a.png  6 B",
        "#2         b.png  6 B",
        "#3         c.png  6 B",
        "",
      ].join("\n"),
    );

    // Das Set über die Referenz, drei Blobs (MIME-Typ aus der Endung), dann ein Aufruf mit allen drei Kandidaten.
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET ${API}/assets/by-ref`,
      `PUT ${API}/blobs`,
      `PUT ${API}/blobs`,
      `PUT ${API}/blobs`,
      `POST ${CANDIDATES}`,
    ]);
    expect(requests[0]?.query.get("ref")).toBe("space/lauf-1");
    expect(requests[1]?.headers.get("content-type")).toBe("image/png");
    const post = requests.at(-1);
    expect(post?.headers.get("idempotency-key")).toBe("lauf-7-1");
    // Die Herkunft nur dort, wo eine Zeile ist; die Datei ohne Zeile hat keinen Schlüssel `provenance`.
    expect(jsonBody(post)).toEqual({
      candidates: [
        {
          files: [{ path: "a.png", sha256: sha256Of("bild a"), role: "main" }],
          provenance: { seed: 7, prompt: "ein Anker" },
        },
        { files: [{ path: "b.png", sha256: sha256Of("bild b"), role: "main" }] },
        {
          files: [{ path: "c.png", sha256: sha256Of("bild c"), role: "main" }],
          provenance: { seed: "123456789012345678901", extra: { a: [1] } },
        },
      ],
    });
  });

  test("--json: {items, url}, die Kandidaten wie die API sie liefert, in der Reihenfolge der Dateien; stderr bleibt leer", async () => {
    const { paths } = files({ "a.png": "a", "b.png": "bb" });
    const { fetch } = setServer({ existing: 4 });
    const result = await kiste(
      ["set", "add", "space/lauf-1", paths["b.png"] ?? "", paths["a.png"] ?? "", "--json"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const parsed = JSON.parse(result.stdout);
    expect(Object.keys(parsed)).toEqual(["items", "url"]);
    expect(parsed.url).toBe("http://kiste.test:3000/p/space/sets/lauf-1");
    expect(
      parsed.items.map((c: { number: number; files: { path: string }[] }) => [
        c.number,
        c.files[0]?.path,
      ]),
    ).toEqual([
      [5, "b.png"],
      [6, "a.png"],
    ]);
    const quiet = await kiste(["set", "add", "space/lauf-1", paths["a.png"] ?? "", "--quiet"], {
      env,
      fetch,
    });
    expect(quiet).toMatchObject({ code: 0, stdout: "", stderr: "" });
  });

  // 250 Dateien und mehrere Läufe durch die Attrappe; 30 s statt der 5 s von Vitest, weil der CI-Runner (NAS) langsam ist.
  test("Stapel zu je 100: 250 Dateien sind drei Aufrufe mit eigenen Schlüsseln, aus dem des Laufs abgeleitet", {
    timeout: 30_000,
  }, async () => {
    const { list } = manyFiles(250);
    const server = setServer();
    const result = await kiste(
      ["set", "add", "space/lauf-1", ...list, "--idempotency-key", "lauf-9", "--json"],
      {
        env,
        fetch: server.fetch,
      },
    );
    expect(result.code).toBe(0);
    const posts = only(server.requests, "POST", CANDIDATES);
    expect(posts.map((p) => jsonBody(p).candidates.length)).toEqual([100, 100, 50]);
    expect(posts.map((p) => p.headers.get("idempotency-key"))).toEqual([
      "lauf-9-1",
      "lauf-9-2",
      "lauf-9-3",
    ]);
    // Jeder Stapel erst nach den Uploads seiner Dateien, in der Reihenfolge der Kommandozeile.
    const names = posts.flatMap((p) =>
      jsonBody(p).candidates.map((c: { files: { path: string }[] }) => c.files[0]?.path),
    );
    expect(names).toEqual(list.map((path) => path.split("/").pop()));
    const parsed = JSON.parse(result.stdout);
    expect(parsed.items.map((c: { number: number }) => c.number)).toEqual(
      Array.from({ length: 250 }, (_, i) => i + 1),
    );
    expect(server.candidates.size).toBe(250);
    expect(result.stderr).toBe("");

    // Ohne eigenen Schlüssel: ein Schlüssel je Lauf, davon je Stapel einer.
    const human = await kiste(["set", "add", "space/lauf-1", ...list.slice(0, 101)], {
      env,
      fetch: server.fetch,
    });
    expect(human.stderr).toBe(
      "Adding batch 1 of 2 (100 files) to space/lauf-1…\nAdding batch 2 of 2 (1 file) to space/lauf-1…\n",
    );
    const keys = only(server.requests, "POST", CANDIDATES)
      .slice(3)
      .map((p) => p.headers.get("idempotency-key"));
    expect(keys[0]).toMatch(/^[0-9a-f]{32}-1$/);
    expect(keys[1]).toBe(`${keys[0]?.slice(0, 32)}-2`);
  });

  test("Antwort auf einen Stapel geht verloren: derselbe Aufruf mit demselben Schlüssel, die Dateien nur einmal hoch, nichts doppelt", async () => {
    const { list } = manyFiles(3);
    // Der Server legt die Kandidaten an, die Antwort kommt nie an.
    const server = setServer({
      loseResponse: (route, attempt) => route === "candidates" && attempt === 1,
    });
    const result = await withFakeTime(() =>
      kiste(["set", "add", "space/lauf-1", ...list], { env, fetch: server.fetch }),
    );
    expect(result.code).toBe(0);
    const posts = only(server.requests, "POST", CANDIDATES);
    expect(posts).toHaveLength(2);
    expect(posts[1]?.headers.get("idempotency-key")).toBe(posts[0]?.headers.get("idempotency-key"));
    expect(posts[1]?.body.equals(posts[0]?.body ?? Buffer.alloc(0))).toBe(true);
    expect(only(server.requests, "PUT", `${API}/blobs`)).toHaveLength(3);
    // Die zweite Anfrage bekam die gespeicherte Antwort: drei Kandidaten, nicht sechs.
    expect(server.candidates.size).toBe(3);
    expect(result.stdout).toContain("Added 3 candidates to space/lauf-1.");
  });

  // 250 Dateien und mehrere Läufe durch die Attrappe; 30 s statt der 5 s von Vitest, weil der CI-Runner (NAS) langsam ist.
  test("scheitert der zweite Stapel: die Meldung nennt, was schon angelegt ist, und den Schlüssel; derselbe Befehl legt es nicht doppelt an", {
    timeout: 30_000,
  }, async () => {
    const { list } = manyFiles(250);
    const server = setServer({
      onCandidates: (_, attempt) =>
        attempt === 2
          ? json({ error: { code: "invalid", message: "Unbekannte Blobs" } }, 422)
          : undefined,
    });
    const first = await kiste(["set", "add", "space/lauf-1", ...list, "--json"], {
      env,
      fetch: server.fetch,
    });
    expect(first.code).toBe(1);
    const error = JSON.parse(first.stdout).error;
    const key = /--idempotency-key ([0-9a-f]{32})/.exec(error.message)?.[1];
    expect(key).toBeDefined();
    expect(error.message).toBe(
      `${SERVER} answered HTTP 422: Unbekannte Blobs. 100 of 250 files were already added to space/lauf-1. Run the same command again with --idempotency-key ${key}: the files already added are not added twice.`,
    );
    expect(server.candidates.size).toBe(100);

    // Derselbe Befehl mit dem Schlüssel: Stapel 1 kommt als gespeicherte Antwort, die Stapel 2 und 3 entstehen jetzt.
    const second = await kiste(
      ["set", "add", "space/lauf-1", ...list, "--idempotency-key", key ?? "", "--json"],
      {
        env,
        fetch: server.fetch,
      },
    );
    expect(second.code).toBe(0);
    expect(server.candidates.size).toBe(250);
    const posts = only(server.requests, "POST", CANDIDATES);
    expect(posts.map((p) => p.headers.get("idempotency-key"))).toEqual([
      `${key}-1`,
      `${key}-2`,
      `${key}-1`,
      `${key}-2`,
      `${key}-3`,
    ]);
    // Der Befehl ohne Schlüssel hätte jeden Stapel noch einmal angelegt: 100 + 250.
    const without = await kiste(["set", "add", "space/lauf-1", ...list.slice(0, 100)], {
      env,
      fetch: server.fetch,
    });
    expect(without.code).toBe(0);
    expect(server.candidates.size).toBe(350);
  });

  test("mit eigenem Schlüssel steht er nicht noch einmal in der Meldung; ein Fehler vor dem ersten Stapel bekommt keinen Hinweis", async () => {
    const { list } = manyFiles(150);
    const failing = setServer({
      onCandidates: (_, attempt) =>
        attempt === 2 ? json({ error: { code: "invalid", message: "Nein" } }, 422) : undefined,
    });
    const given = await kiste(
      ["set", "add", "space/lauf-1", ...list, "--idempotency-key", "mein-lauf"],
      {
        env,
        fetch: failing.fetch,
      },
    );
    expect(given.code).toBe(1);
    expect(given.stderr).toContain(
      `kiste: ${SERVER} answered HTTP 422: Nein. 100 of 150 files were already added to space/lauf-1. Run the same command again: the files already added are not added twice.\n`,
    );

    const refusing = setServer({
      onCandidates: () => json({ error: { code: "invalid", message: "Nein" } }, 422),
    });
    const first = await kiste(["set", "add", "space/lauf-1", ...list.slice(0, 2)], {
      env,
      fetch: refusing.fetch,
    });
    expect(first.code).toBe(1);
    expect(first.stderr).toContain(`kiste: ${SERVER} answered HTTP 422: Nein\n`);
    expect(first.stderr).not.toContain("--idempotency-key");
  });

  test("der Server ist dauerhaft weg: nach dem Budget Exit 1, der Hinweis nennt den Schlüssel; Strg+C ebenso", async () => {
    const { paths } = files({ "a.png": "a" });
    const gone = setServer({
      onCandidates: () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      },
    });
    const result = await withFakeTime(() =>
      kiste(["set", "add", "space/lauf-1", paths["a.png"] ?? "", "--json"], {
        env,
        fetch: gone.fetch,
      }),
    );
    expect(result.code).toBe(1);
    const posts = only(gone.requests, "POST", CANDIDATES);
    expect(posts).toHaveLength(7);
    const key = (posts[0]?.headers.get("idempotency-key") ?? "").replace(/-1$/, "");
    expect(JSON.parse(result.stdout).error).toEqual({
      code: "network",
      message: `Cannot connect to ${SERVER} (ECONNRESET). Run the same command again with --idempotency-key ${key} to be sure nothing is added twice.`,
    });

    // Strg+C beim Hochladen: Ob ein Stapel schon angelegt wird, wenn das Signal kommt, weiß niemand.
    const controller = new AbortController();
    const hanging = setServer({
      routes: {
        [`PUT ${API}/blobs`]: () => {
          controller.abort();
          return new Promise<Response>(() => {});
        },
      },
    });
    const cancelled = await kiste(["set", "add", "space/lauf-1", paths["a.png"] ?? ""], {
      env,
      fetch: hanging.fetch,
      signal: controller.signal,
    });
    expect(cancelled.code).toBe(1);
    expect(cancelled.stderr).toMatch(
      /kiste: Cancelled\. Run the same command again with --idempotency-key [0-9a-f]{32} to be sure nothing is added twice\.\n$/,
    );
    expect(only(hanging.requests, "POST", CANDIDATES)).toHaveLength(0);
  });

  describe("--provenance-from", () => {
    /** Ein Aufruf mit einer JSONL-Datei; zurück kommt das Ergebnis und alles, was der Server sah. */
    async function withProvenance(lines: string, extraArgs: string[] = []) {
      const { dir, paths } = files({ "a.png": "a", "b.png": "b", "prov.jsonl": lines });
      const server = setServer();
      const result = await kiste(
        [
          "set",
          "add",
          "space/lauf-1",
          paths["a.png"] ?? "",
          paths["b.png"] ?? "",
          "--provenance-from",
          join(dir, "prov.jsonl"),
          ...extraArgs,
        ],
        { env, fetch: server.fetch },
      );
      return { ...result, dir, paths, requests: server.requests };
    }

    test("eine Datei, die nicht auf der Kommandozeile steht, ist ein Aufruffehler (Exit 2) vor jedem Request", async () => {
      const { dir } = files({});
      const unknown = join(dir, "fremd.png");
      const result = await withProvenance(`{"file": "${unknown}", "seed": 1}\n`);
      expect(result.code).toBe(2);
      expect(result.stderr).toBe(
        `kiste: --provenance-from: "${unknown}" (line 1) is not one of the files given on the command line. Nothing was uploaded.\n`,
      );
      // Nicht einmal das Set wurde nachgeschlagen.
      expect(result.requests).toEqual([]);
    });

    test.each([
      ["kein JSON", '{"file": "a.png", "seed": \n', "line 1 is not valid JSON"],
      ["kein Objekt", '["a.png"]\n', "line 1 must be a JSON object"],
      ["Zahl", "7\n", "line 1 must be a JSON object"],
      ["ohne file", '{"seed": 1}\n', 'line 1 has no "file"'],
      ["file ist keine Zeichenkette", '{"file": 3}\n', 'line 1 has no "file"'],
      ["file ist leer", '{"file": ""}\n', 'line 1 has no "file"'],
      ["Fehler in Zeile 3", '{"file": "x"}\n\n{kaputt\n', "line 3 is not valid JSON"],
    ])("%s", async (_, lines, message) => {
      const result = await withProvenance(lines);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(message);
      expect(result.requests).toEqual([]);
      // Die Meldung von JSON.parse zitiert die Eingabe und steht nie in der Ausgabe.
      expect(result.stderr).not.toMatch(/Unexpected|position|kaputt/);
    });

    test("dieselbe Datei in zwei Zeilen (auch anders geschrieben) und eine unlesbare Datei: Aufruffehler vor jedem Request", async () => {
      const { dir, paths } = files({ "a.png": "a" });
      const a = paths["a.png"] ?? "";
      const lines = [
        JSON.stringify({ file: a, seed: 1 }),
        "",
        JSON.stringify({ file: join(dir, ".", "a.png"), seed: 2 }),
      ];
      writeFileSync(join(dir, "doppelt.jsonl"), lines.join("\n"));
      const server = setServer();
      const repeated = await kiste(
        ["set", "add", "space/lauf-1", a, "--provenance-from", join(dir, "doppelt.jsonl")],
        { env, fetch: server.fetch },
      );
      expect(repeated.code).toBe(2);
      expect(repeated.stderr).toContain(
        `line 3 repeats the file "${join(dir, ".", "a.png")}" of line 1`,
      );
      const missing = await kiste(
        ["set", "add", "space/lauf-1", a, "--provenance-from", join(dir, "gibtsnicht.jsonl")],
        { env, fetch: server.fetch },
      );
      expect(missing.code).toBe(2);
      expect(missing.stderr).toContain("--provenance-from: cannot read the file");
      expect(missing.stderr).not.toContain("ENOENT");
      expect(server.requests).toEqual([]);
    });

    test("eine ganze Zahl über 2^53 (ein Seed) ist ein Aufruffehler mit Zeilennummer vor jedem Request; als Zeichenkette geht sie durch", async () => {
      const { dir, paths } = files({ "a.png": "a", "b.png": "b", "prov.jsonl": "" });
      const a = paths["a.png"] ?? "";
      const b = paths["b.png"] ?? "";
      writeFileSync(
        join(dir, "prov.jsonl"),
        `${JSON.stringify({ file: a, seed: 7 })}\n{"file": ${JSON.stringify(b)}, "seed": 18446744073709551615}\n`,
      );
      const server = setServer();
      const refused = await kiste(
        ["set", "add", "space/lauf-1", a, b, "--provenance-from", join(dir, "prov.jsonl")],
        { env, fetch: server.fetch },
      );
      expect(refused.code).toBe(2);
      expect(refused.stderr).toBe(
        'kiste: --provenance-from: line 2 has the integer 18446744073709551615, which is too large to be kept exactly (above 2^53). Write such numbers, e.g. a seed, as strings: "seed": "18446744073709551615".\n',
      );
      expect(server.requests).toEqual([]);

      writeFileSync(
        join(dir, "prov.jsonl"),
        `${JSON.stringify({ file: a, seed: 7 })}\n${JSON.stringify({ file: b, seed: "18446744073709551615" })}\n`,
      );
      const ok = await kiste(
        ["set", "add", "space/lauf-1", a, b, "--provenance-from", join(dir, "prov.jsonl")],
        { env, fetch: server.fetch },
      );
      expect(ok.code).toBe(0);
      expect(
        jsonBody(only(server.requests, "POST", CANDIDATES)[0]).candidates.map(
          (c: { provenance: { seed: unknown } }) => c.provenance.seed,
        ),
      ).toEqual([7, "18446744073709551615"]);
    });

    test("eine Zeile nur mit `file` und eine leere Datei: keine Herkunft, es wird trotzdem hochgeladen", async () => {
      const { dir, paths } = files({ "a.png": "a", "b.png": "b" });
      writeFileSync(join(dir, "prov.jsonl"), `{"file": "${paths["a.png"]}"}\n`);
      writeFileSync(join(dir, "leer.jsonl"), "\n\n");
      for (const jsonl of ["prov.jsonl", "leer.jsonl"]) {
        const server = setServer();
        const result = await kiste(
          [
            "set",
            "add",
            "space/lauf-1",
            paths["a.png"] ?? "",
            paths["b.png"] ?? "",
            "--provenance-from",
            join(dir, jsonl),
          ],
          { env, fetch: server.fetch },
        );
        expect(result.code).toBe(0);
        const body = jsonBody(only(server.requests, "POST", CANDIDATES)[0]);
        expect(body.candidates.map((c: object) => "provenance" in c)).toEqual([false, false]);
      }
    });

    test("`metadata` einer Zeile sind die Metadaten des Kandidaten (z. B. ein Sprite-Sheet), nicht seine Herkunft", async () => {
      const { dir, paths } = files({ "a.png": "a", "b.png": "b" });
      const a = paths["a.png"] ?? "";
      const b = paths["b.png"] ?? "";
      const sheet = { columns: 8, rows: 8, frames: 60, fps: 24 };
      writeFileSync(
        join(dir, "prov.jsonl"),
        `${JSON.stringify({ file: a, seed: 7, metadata: { spritesheet: sheet } })}\n${JSON.stringify({ file: b, seed: 8 })}\n`,
      );
      const server = setServer();
      const ok = await kiste(
        ["set", "add", "space/lauf-1", a, b, "--provenance-from", join(dir, "prov.jsonl")],
        { env, fetch: server.fetch },
      );
      expect(ok.code).toBe(0);
      const [first, second] = jsonBody(only(server.requests, "POST", CANDIDATES)[0]).candidates;
      expect(first).toMatchObject({ provenance: { seed: 7 }, metadata: { spritesheet: sheet } });
      expect(first.provenance).not.toHaveProperty("metadata");
      expect(second).toMatchObject({ provenance: { seed: 8 } });
      expect(second).not.toHaveProperty("metadata");

      // Kein Objekt: Fehler vor dem ersten Upload.
      writeFileSync(join(dir, "kaputt.jsonl"), `${JSON.stringify({ file: a, metadata: [1] })}\n`);
      const bad = setServer();
      const refused = await kiste(
        ["set", "add", "space/lauf-1", a, "--provenance-from", join(dir, "kaputt.jsonl")],
        { env, fetch: bad.fetch },
      );
      expect(refused.code).toBe(2);
      expect(refused.stderr).toBe(
        'kiste: --provenance-from: line 1: "metadata" must be a JSON object, like {"spritesheet": {"columns": 8, "rows": 8}}. Nothing was uploaded.\n',
      );
      expect(bad.requests).toEqual([]);
    });
  });

  describe("Renditions über --provenance-from", () => {
    /** Eine JSONL-Datei aus Objekten; Pfade gehen als JSON-Zeichenketten hinein (Backslashes unter Windows). */
    const jsonl = (...lines: object[]) => `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;

    test("lädt die Rendition vor dem Anlegen als Blob hoch; dieselbe Datei für zwei Kandidaten nur einmal; nicht in der Herkunft", async () => {
      const { dir, paths } = files({
        "a.blend": "blend a",
        "b.blend": "blend b",
        "c.png": "bild c",
        "vorschau.glb": "glb geteilt",
      });
      const a = paths["a.blend"] ?? "";
      const b = paths["b.blend"] ?? "";
      const c = paths["c.png"] ?? "";
      writeFileSync(
        join(dir, "prov.jsonl"),
        jsonl(
          { file: a, seed: 1, renditions: { "preview-glb": paths["vorschau.glb"] } },
          // Derselbe Pfad, anders geschrieben, und ein leeres Objekt: keine Rendition.
          { file: b, renditions: { "preview-glb": join(dir, "x", "..", "vorschau.glb") } },
          { file: c, renditions: {} },
        ),
      );
      // Der Hash kommt aus der Antwort des Blob-Uploads, nicht aus der Datei.
      const answered = (body: Buffer) => sha256Of(`antwort ${body.toString()}`);
      const server = setServer({
        routes: {
          [`PUT ${API}/blobs`]: (r) =>
            json({ sha256: answered(r.body), size: r.body.length, mime: "x/y" }, 201),
        },
      });
      const result = await kiste(
        ["set", "add", "space/lauf-1", a, b, c, "--provenance-from", join(dir, "prov.jsonl")],
        { env, fetch: server.fetch },
      );
      expect(result.code).toBe(0);
      // Kleine Dateien bekommen keine Zeile, auch Renditions nicht.
      expect(result.stderr).toBe("Adding 3 files to space/lauf-1…\n");

      // Erst die Rendition (einmal), dann die drei Dateien und das Anlegen.
      expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
        `GET ${API}/assets/by-ref`,
        `PUT ${API}/blobs`,
        `PUT ${API}/blobs`,
        `PUT ${API}/blobs`,
        `PUT ${API}/blobs`,
        `POST ${CANDIDATES}`,
      ]);
      expect(server.requests[1]?.body.toString()).toBe("glb geteilt");
      expect(server.requests[1]?.headers.get("content-type")).toBe("model/gltf-binary");
      const glb = answered(Buffer.from("glb geteilt"));
      expect(jsonBody(server.requests.at(-1))).toEqual({
        candidates: [
          {
            files: [{ path: "a.blend", sha256: answered(Buffer.from("blend a")), role: "main" }],
            provenance: { seed: 1 },
            renditions: [{ kind: "preview-glb", sha256: glb }],
          },
          {
            files: [{ path: "b.blend", sha256: answered(Buffer.from("blend b")), role: "main" }],
            renditions: [{ kind: "preview-glb", sha256: glb }],
          },
          { files: [{ path: "c.png", sha256: answered(Buffer.from("bild c")), role: "main" }] },
        ],
      });
    });

    test("in Stapeln: eine Rendition, die Kandidaten in zwei Stapeln nennen, geht nur im ersten hoch", async () => {
      const made = manyFiles(101);
      const glb = join(made.dir, "vorschau.glb");
      writeFileSync(glb, "glb");
      const first = made.list[0] ?? "";
      const last = made.list[100] ?? "";
      writeFileSync(
        join(made.dir, "prov.jsonl"),
        jsonl(
          { file: first, renditions: { "preview-glb": glb } },
          { file: last, renditions: { "preview-glb": glb } },
        ),
      );
      const server = setServer();
      const result = await kiste(
        [
          "set",
          "add",
          "space/lauf-1",
          ...made.list,
          "--provenance-from",
          join(made.dir, "prov.jsonl"),
        ],
        { env, fetch: server.fetch },
      );
      expect(result.code).toBe(0);
      const puts = only(server.requests, "PUT", `${API}/blobs`);
      expect(puts.filter((r) => r.body.toString() === "glb")).toHaveLength(1);
      const posts = only(server.requests, "POST", CANDIDATES);
      expect(posts.map((r) => r.headers.get("idempotency-key")?.replace(/^.*-/, ""))).toEqual([
        "1",
        "2",
      ]);
      const rendition = [{ kind: "preview-glb", sha256: sha256Of("glb") }];
      expect(jsonBody(posts[0]).candidates[0].renditions).toEqual(rendition);
      expect(jsonBody(posts[1]).candidates[0].renditions).toEqual(rendition);
    });

    test.each([
      ["kein Objekt (Zeichenkette)", (glb: string) => glb, '"renditions" must be a JSON object'],
      ["kein Objekt (Liste)", (glb: string) => [glb], '"renditions" must be a JSON object'],
      ["kein Objekt (null)", () => null, '"renditions" must be a JSON object'],
      [
        "ungültige Art",
        (glb: string) => ({ Preview_GLB: glb }),
        '"Preview_GLB" is not a valid rendition kind (lowercase letters and digits, separated by single hyphens, e.g. preview-glb)',
      ],
      [
        "leerer Pfad",
        () => ({ "preview-glb": "" }),
        'the rendition "preview-glb" needs the path of its file',
      ],
      [
        "fehlender Pfad",
        () => ({ "preview-glb": null }),
        'the rendition "preview-glb" needs the path of its file',
      ],
      [
        "fehlende Datei",
        (glb: string) => ({ "preview-glb": `${glb}.weg` }),
        "rendition preview-glb: ",
      ],
      [
        "leere Datei",
        (_: string, empty: string) => ({ "preview-glb": empty }),
        "is empty; Kiste does not store empty files",
      ],
    ])(
      "%s: Aufruffehler (Exit 2) mit Zeilennummer vor jedem Request",
      async (_, renditions, message) => {
        const { dir, paths } = files({
          "a.blend": "a",
          "b.blend": "b",
          "a.glb": "glb",
          "leer.glb": "",
        });
        const glb = paths["a.glb"] ?? "";
        writeFileSync(
          join(dir, "prov.jsonl"),
          `${JSON.stringify({ file: paths["a.blend"], renditions: { "preview-glb": glb } })}\n\n${JSON.stringify(
            { file: paths["b.blend"], renditions: renditions(glb, paths["leer.glb"] ?? "") },
          )}\n`,
        );
        const server = setServer();
        const result = await kiste(
          [
            "set",
            "add",
            "space/lauf-1",
            paths["a.blend"] ?? "",
            paths["b.blend"] ?? "",
            "--provenance-from",
            join(dir, "prov.jsonl"),
          ],
          { env, fetch: server.fetch },
        );
        expect(result.code).toBe(2);
        expect(result.stderr).toMatch(/^kiste: --provenance-from: line 3[:,] /);
        expect(result.stderr).toContain(message);
        expect(result.stderr).toMatch(/ Nothing was uploaded\.\n$/);
        expect(result.stderr).not.toContain("ENOENT");
        expect(server.requests).toEqual([]);
      },
    );

    describe("große Renditions", { timeout: 60_000 }, () => {
      /** Eine Sparse-Datei knapp über 50 MB: Das Anlegen kostet nichts, gelesen werden Nullen. */
      function bigFile(dir: string, name: string) {
        const path = join(dir, name);
        writeFileSync(path, "");
        truncateSync(path, DIRECT_UPLOAD_LIMIT + 1);
        return path;
      }

      test("eine Rendition über 50 MB geht fortsetzbar hoch (tus); nach Strg+C setzt derselbe Befehl fort", async () => {
        const dir = tempDir();
        const blend = join(dir, "schiff.blend");
        writeFileSync(blend, "blend");
        const glb = bigFile(dir, "gross.glb");
        writeFileSync(
          join(dir, "prov.jsonl"),
          jsonl({ file: blend, renditions: { "preview-glb": glb } }),
        );
        const tus = tusRoutes();
        const server = setServer({ routes: tus.routes });
        const controller = new AbortController();
        tus.hooks.onPatch = (n) => {
          if (n === 2) controller.abort();
        };
        const argv = [
          "set",
          "add",
          "space/lauf-1",
          blend,
          "--provenance-from",
          join(dir, "prov.jsonl"),
          "--idempotency-key",
          "lauf-9",
        ];
        const first = await kiste(argv, {
          dir,
          env,
          fetch: server.fetch,
          signal: controller.signal,
        });
        expect(first.code).toBe(1);
        expect(first.stderr).toContain("Uploading preview-glb rendition gross.glb (50 MB)…");
        expect(first.stderr).toContain("kiste: Cancelled");
        expect(only(server.requests, "POST", CANDIDATES)).toHaveLength(0);

        tus.hooks.onPatch = () => {};
        const from = server.requests.length;
        const second = await kiste(argv, { dir, env, fetch: server.fetch });
        expect(second.code).toBe(0);
        expect(second.stderr).toBe(
          "Adding 1 file to space/lauf-1…\nUploading preview-glb rendition gross.glb (50 MB)…\nResuming the earlier upload of gross.glb…\n",
        );
        const uploads = server.requests
          .slice(from)
          .filter((r) => r.path.startsWith(`${API}/uploads`));
        // Kein neuer Upload, und es geht bei 16 MiB weiter (zwei Abschnitte zu 8 MiB hat der Server).
        expect(uploads.map((r) => r.method)).not.toContain("POST");
        expect(uploads[0]?.method).toBe("HEAD");
        expect(uploads.filter((r) => r.method === "PATCH")[0]?.headers.get("upload-offset")).toBe(
          String(16 * 1024 * 1024),
        );
        const posts = only(server.requests, "POST", CANDIDATES);
        expect(posts).toHaveLength(1);
        expect(jsonBody(posts[0]).candidates[0].renditions).toEqual([
          { kind: "preview-glb", sha256: TUS_BLOB_SHA },
        ]);
        expect(server.candidates.size).toBe(1);
      });

      test("Zeilen nur für große Renditions, beim Beginn ihrer Übertragung", async () => {
        const dir = tempDir();
        const a = join(dir, "a.blend");
        const b = join(dir, "b.blend");
        writeFileSync(a, "blend a");
        writeFileSync(b, "blend b");
        const small = join(dir, "klein.glb");
        writeFileSync(small, "klein");
        const r1 = bigFile(dir, "r1.glb");
        const r2 = bigFile(dir, "r2.mp4");
        writeFileSync(
          join(dir, "prov.jsonl"),
          jsonl(
            { file: a, renditions: { "preview-glb": r1 } },
            { file: b, renditions: { "preview-glb": small, "turntable-mp4": r2 } },
          ),
        );
        const tus = tusRoutes();
        const server = setServer({ routes: tus.routes });
        const result = await kiste(
          ["set", "add", "space/lauf-1", a, b, "--provenance-from", join(dir, "prov.jsonl")],
          { dir, env, fetch: server.fetch },
        );
        expect(result.code).toBe(0);
        expect(result.stderr).toBe(
          "Adding 2 files to space/lauf-1…\nUploading preview-glb rendition r1.glb (50 MB)…\nUploading turntable-mp4 rendition r2.mp4 (50 MB)…\n",
        );
        const { timeline } = result;
        const at = (entry: string) => timeline.indexOf(entry);
        const lastOf = (entry: string) => timeline.lastIndexOf(entry);
        const line1 = at("stderr: Uploading preview-glb rendition r1.glb (50 MB)…");
        const line2 = at("stderr: Uploading turntable-mp4 rendition r2.mp4 (50 MB)…");
        // r1.glb ist der Upload u1, r2.mp4 der Upload u2; klein.glb geht dazwischen in einem PUT.
        expect(at("stderr: Adding 2 files to space/lauf-1…")).toBeLessThan(line1);
        expect(line1).toBeLessThan(at(`POST ${API}/uploads`));
        expect(line2).toBeGreaterThan(lastOf(`PATCH ${API}/uploads/u1`));
        expect(line2).toBeGreaterThan(at(`PUT ${API}/blobs`));
        expect(line2).toBeLessThan(lastOf(`POST ${API}/uploads`));
        expect(line2).toBeLessThan(at(`PATCH ${API}/uploads/u2`));
        // Alle Renditions vor dem Anlegen.
        expect(lastOf(`PATCH ${API}/uploads/u2`)).toBeLessThan(at(`POST ${CANDIDATES}`));
        const body = jsonBody(only(server.requests, "POST", CANDIDATES)[0]);
        expect(body.candidates.map((c: { renditions: unknown }) => c.renditions)).toEqual([
          [{ kind: "preview-glb", sha256: TUS_BLOB_SHA }],
          [
            { kind: "preview-glb", sha256: "c".repeat(64) },
            { kind: "turntable-mp4", sha256: TUS_BLOB_SHA },
          ],
        ]);
      });
    });
  });

  test("ein normales Asset statt eines Sets: Exit 1 mit Hinweis auf `kiste push`, nichts hochgeladen", async () => {
    const { paths } = files({ "a.png": "a" });
    const server = setServer();
    const result = await kiste(["set", "add", "space/anker", paths["a.png"] ?? ""], {
      env,
      fetch: server.fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      'kiste: space/anker is an asset, not a candidate set. "kiste set" works on candidate sets only; add a version to an asset with "kiste push".\n',
    );
    expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET ${API}/assets/by-ref`,
    ]);
    const machine = await kiste(["set", "add", "space/anker", paths["a.png"] ?? "", "--json"], {
      env,
      fetch: server.fetch,
    });
    expect(JSON.parse(machine.stdout).error.code).toBe("not_a_candidate_set");
    expect(machine.stderr).toBe("");
  });

  test("ein unbekanntes Set: Exit 1 mit klarer Meldung, nichts hochgeladen", async () => {
    const { paths } = files({ "a.png": "a" });
    const server = setServer();
    const result = await kiste(["set", "add", "space/gibtsnicht", paths["a.png"] ?? ""], {
      env,
      fetch: server.fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Asset space/gibtsnicht not found");
    expect(server.requests).toHaveLength(1);
  });

  test("Aufruffehler (Exit 2) vor jedem Request: Referenz, keine Datei, fehlende, leere und doppelte Dateien, Schlüssel", async () => {
    const { dir, paths } = files({ "a.png": "a", "leer.png": "" });
    mkdirSync(join(dir, "ordner"));
    const a = paths["a.png"] ?? "";
    const server = setServer();
    for (const [argv, message] of [
      [["set", "add"], "set add takes the candidate set"],
      [["set", "add", "space/lauf-1"], "at least one file"],
      [["set", "add", "lauf-1", a], 'Expected an asset reference like "project/asset"'],
      [["set", "add", "space/lauf-1", join(dir, "fehlt.png")], "is not a file"],
      [["set", "add", "space/lauf-1", join(dir, "ordner")], "is not a file"],
      [["set", "add", "space/lauf-1", paths["leer.png"] ?? ""], "is empty"],
      [["set", "add", "space/lauf-1", a, join(dir, ".", "a.png")], "is given twice"],
      [
        ["set", "add", "space/lauf-1", a, "--idempotency-key", "mit Leerzeichen"],
        "--idempotency-key must be",
      ],
      [
        ["set", "add", "space/lauf-1", a, "--idempotency-key", "x".repeat(250)],
        "--idempotency-key must be 1 to 249",
      ],
    ] as const) {
      const result = await kiste([...argv], { env, fetch: server.fetch });
      expect(result.code, argv.join(" ")).toBe(2);
      expect(result.stderr).toContain(message);
    }
    expect(server.requests).toEqual([]);
  });

  test("das Token steht in keiner Ausgabe, auch wenn der Server es zitiert", async () => {
    const { paths } = files({ "a.png": "a" });
    const server = setServer({
      onCandidates: () =>
        json({ error: { code: "boom", message: `kaputt: Bearer ${TOKEN}` } }, 500),
    });
    for (const extra of [[], ["--json"]]) {
      const result = await kiste(["set", "add", "space/lauf-1", paths["a.png"] ?? "", ...extra], {
        env,
        fetch: server.fetch,
      });
      expect(result.code).toBe(1);
      expect(result.stdout + result.stderr).toContain("HTTP 500");
      expect(result.stdout + result.stderr).not.toContain(TOKEN);
    }
  });

  // Windows lässt keine Steuerzeichen in Dateinamen zu.
  test.skipIf(process.platform === "win32")(
    "Dateinamen mit Steuerzeichen erreichen die Ausgabe nur maskiert",
    async () => {
      const esc = "\u001b";
      const { dir } = files({});
      const name = `bild${esc}[2J.png`;
      writeFileSync(join(dir, name), "x");
      const server = setServer();
      const result = await kiste(["set", "add", "space/lauf-1", join(dir, name)], {
        env,
        fetch: server.fetch,
      });
      expect(result.code).toBe(0);
      expect(result.stdout + result.stderr).not.toContain(esc);
      expect(result.stdout).toContain("bild [2J.png");
    },
  );

  // Jeder Lauf schiebt rund 50 MB durch die Attrappe; 60 s statt der 5 s von Vitest, weil der CI-Runner (NAS) langsam ist.
  test("eine Datei über 50 MB geht fortsetzbar hoch (tus); nach Strg+C setzt derselbe Befehl beim Stand des Servers fort", {
    timeout: 60_000,
  }, async () => {
    const dir = tempDir();
    const big = join(dir, "gross.png");
    // Eine Sparse-Datei knapp über der Grenze: Das Anlegen kostet nichts, gelesen werden Nullen.
    writeFileSync(big, "");
    truncateSync(big, DIRECT_UPLOAD_LIMIT + 1);
    const tus = tusRoutes();
    const server = setServer({ routes: tus.routes });
    const controller = new AbortController();
    tus.hooks.onPatch = (n) => {
      if (n === 2) controller.abort();
    };
    const argv = ["set", "add", "space/lauf-1", big, "--idempotency-key", "lauf-3"];
    const first = await kiste(argv, { dir, env, fetch: server.fetch, signal: controller.signal });
    expect(first.code).toBe(1);
    expect(first.stderr).toContain("kiste: Cancelled");
    expect(only(server.requests, "POST", CANDIDATES)).toHaveLength(0);

    tus.hooks.onPatch = () => {};
    const from = server.requests.length;
    const second = await kiste(argv, { dir, env, fetch: server.fetch });
    expect(second.code).toBe(0);
    expect(second.stderr).toBe(
      "Adding 1 file to space/lauf-1…\nUploading gross.png (50 MB)…\nResuming the earlier upload of gross.png…\n",
    );
    const uploads = server.requests.slice(from).filter((r) => r.path.startsWith(`${API}/uploads`));
    // Kein neuer Upload, und es geht bei 16 MiB weiter (zwei Abschnitte zu 8 MiB hat der Server).
    expect(uploads.map((r) => r.method)).not.toContain("POST");
    expect(uploads[0]?.method).toBe("HEAD");
    expect(uploads.filter((r) => r.method === "PATCH")[0]?.headers.get("upload-offset")).toBe(
      String(16 * 1024 * 1024),
    );
    expect(only(server.requests, "POST", CANDIDATES)).toHaveLength(1);
    expect(server.candidates.size).toBe(1);
  });

  describe("große Dateien: Zeilen beim Beginn der Übertragung, Hinweis bei abgelehntem Stand", {
    timeout: 60_000,
  }, () => {
    /** Eine Sparse-Datei knapp über 50 MB in `dir`. */
    function bigFile(dir: string, name: string) {
      const path = join(dir, name);
      writeFileSync(path, "");
      truncateSync(path, DIRECT_UPLOAD_LIMIT + 1);
      return path;
    }

    /** Ein erster Lauf, der nach dem zweiten Abschnitt mit Strg+C endet (der Server hat dann 16 MiB). */
    async function interrupted(
      server: ReturnType<typeof setServer>,
      tus: ReturnType<typeof tusRoutes>,
      dir: string,
      argv: string[],
    ) {
      const controller = new AbortController();
      let patches = 0;
      tus.hooks.onPatch = () => {
        if (++patches === 2) controller.abort();
      };
      const result = await kiste(argv, {
        dir,
        env,
        fetch: server.fetch,
        signal: controller.signal,
      });
      tus.hooks.onPatch = () => {};
      expect(result.code).toBe(1);
      expect(result.stateFile && existsSync(result.stateFile)).toBe(true);
      return result;
    }

    const HINT = "could not be continued; the next run starts it from the beginning";

    test("zwei große Dateien: die Zeile der zweiten erst nach der letzten Anfrage der ersten; kleine Dateien ohne Zeile", async () => {
      const dir = tempDir();
      const a = bigFile(dir, "a.bin");
      const b = bigFile(dir, "b.bin");
      const small = join(dir, "klein.png");
      writeFileSync(small, "klein");
      const tus = tusRoutes();
      const server = setServer({ routes: tus.routes });
      const result = await kiste(["set", "add", "space/lauf-1", a, small, b], {
        dir,
        env,
        fetch: server.fetch,
      });
      expect(result.code).toBe(0);
      expect(result.stderr).toBe(
        "Adding 3 files to space/lauf-1…\nUploading a.bin (50 MB)…\nUploading b.bin (50 MB)…\n",
      );
      const { timeline } = result;
      const at = (entry: string) => timeline.indexOf(entry);
      const lastOf = (entry: string) => timeline.lastIndexOf(entry);
      const lineA = at("stderr: Uploading a.bin (50 MB)…");
      const lineB = at("stderr: Uploading b.bin (50 MB)…");
      // a.bin ist der Upload u1, b.bin der Upload u2; die kleine Datei geht dazwischen in einem PUT.
      expect(at("stderr: Adding 3 files to space/lauf-1…")).toBeLessThan(lineA);
      expect(lineA).toBeLessThan(at(`POST ${API}/uploads`));
      expect(lineB).toBeGreaterThan(lastOf(`PATCH ${API}/uploads/u1`));
      expect(lineB).toBeGreaterThan(at(`PUT ${API}/blobs`));
      expect(lineB).toBeLessThan(lastOf(`POST ${API}/uploads`));
      expect(lineB).toBeLessThan(at(`PATCH ${API}/uploads/u2`));
      expect(server.candidates.size).toBe(3);
    });

    test("hat der Server den Upload vergessen (404 auf den HEAD), beginnt er neu; je Datei trotzdem genau eine Zeile", async () => {
      const dir = tempDir();
      const big = bigFile(dir, "gross.png");
      const tus = tusRoutes();
      const server = setServer({ routes: tus.routes });
      const argv = ["set", "add", "space/lauf-1", big];
      await interrupted(server, tus, dir, argv);
      tus.uploads.clear();
      const from = server.requests.length;

      const result = await kiste(argv, { dir, env, fetch: server.fetch });
      expect(result.code).toBe(0);
      expect(result.stderr).toBe(
        "Adding 1 file to space/lauf-1…\nUploading gross.png (50 MB)…\nResuming the earlier upload of gross.png…\n",
      );
      const uploads = server.requests
        .slice(from)
        .filter((r) => r.path.startsWith(`${API}/uploads`));
      expect(uploads.slice(0, 2).map((r) => r.method)).toEqual(["HEAD", "POST"]);
      expect(server.candidates.size).toBe(1);
    });

    test("lehnt der Server die gespeicherte Adresse ab (403): Hinweis, Stand vergessen, der nächste Lauf beginnt von vorn", async () => {
      const dir = tempDir();
      const big = bigFile(dir, "gross.png");
      const tus = tusRoutes();
      const server = setServer({ routes: tus.routes });
      const argv = ["set", "add", "space/lauf-1", big, "--idempotency-key", "lauf-5"];
      await interrupted(server, tus, dir, argv);
      tus.hooks.headStatus = 403;

      const rejected = await kiste(argv, { dir, env, fetch: server.fetch });
      expect(rejected.code).toBe(1);
      expect(rejected.stderr).toContain(
        "Not allowed (HTTP 403): Nein. The earlier upload of gross.png could not be continued; the next run starts it from the beginning.",
      );
      expect(existsSync(rejected.stateFile ?? "")).toBe(false);

      // Mit --json steht der Satz in error.message; der Stand ist vergessen, also erst ein neuer abgebrochener Lauf.
      tus.hooks.headStatus = undefined;
      await interrupted(server, tus, dir, argv);
      tus.hooks.headStatus = 403;
      const asJson = await kiste([...argv, "--json"], { dir, env, fetch: server.fetch });
      expect(asJson.code).toBe(1);
      expect(JSON.parse(asJson.stdout).error.message).toContain(HINT);

      tus.hooks.headStatus = undefined;
      const from = server.requests.length;
      const fresh = await kiste(argv, { dir, env, fetch: server.fetch });
      expect(fresh.code).toBe(0);
      expect(fresh.stderr).not.toContain("Resuming");
      const uploads = server.requests
        .slice(from)
        .filter((r) => r.path.startsWith(`${API}/uploads`));
      expect(uploads[0]?.method).toBe("POST");
      expect(uploads.find((r) => r.method === "PATCH")?.headers.get("upload-offset")).toBe("0");
    });

    test("kein Hinweis ohne gespeicherten Stand (403 auf POST /uploads)", async () => {
      const dir = tempDir();
      const big = bigFile(dir, "gross.png");
      const tus = tusRoutes();
      const server = setServer({
        routes: {
          ...tus.routes,
          [`POST ${API}/uploads`]: () =>
            json({ error: { code: "forbidden", message: "Nein" } }, 403),
        },
      });
      const result = await kiste(["set", "add", "space/lauf-1", big], {
        dir,
        env,
        fetch: server.fetch,
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("Not allowed (HTTP 403)");
      expect(result.stderr).not.toContain(HINT);
    });

    test("kein Hinweis, wenn der Fehler erst nach dem fortgesetzten, vollständigen Upload kommt (422 beim Anlegen)", async () => {
      const dir = tempDir();
      const big = bigFile(dir, "gross.png");
      const tus = tusRoutes();
      const server = setServer({
        routes: tus.routes,
        onCandidates: () =>
          json({ error: { code: "validation_failed", message: "Ungültig" } }, 422),
      });
      const argv = ["set", "add", "space/lauf-1", big];
      await interrupted(server, tus, dir, argv);

      const result = await kiste(argv, { dir, env, fetch: server.fetch });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("Resuming the earlier upload of gross.png…");
      expect(result.stderr).toContain("Ungültig");
      expect(result.stderr).not.toContain(HINT);
      expect(tus.uploads.get("u1")?.offset).toBe(DIRECT_UPLOAD_LIMIT + 1);
      expect(existsSync(result.stateFile ?? "")).toBe(false);
    });
  });
});

describe("set promote", () => {
  test("bildet Kandidatennummern über die Seiten des Sets auf IDs ab, in der Reihenfolge der Kommandozeile", async () => {
    const server = setServer({ existing: 450 });
    const result = await kiste(
      [
        "set",
        "promote",
        "space/lauf-1",
        "450",
        "3",
        "250",
        "--new",
        "Anker",
        "--idempotency-key",
        "k-1",
      ],
      { env, fetch: server.fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Promoted candidates 450, 3, 250 of space/lauf-1 to space/neu as versions 1, 2, 3.\n",
    );
    // Drei Seiten zu 200, der Cursor ist die Nummer des letzten Kandidaten der Seite davor.
    const pages = only(server.requests, "GET", `${API}/candidate-sets/s1`).map((r) =>
      Object.fromEntries(r.query),
    );
    expect(pages).toEqual([
      { limit: "200" },
      { limit: "200", cursor: "200" },
      { limit: "200", cursor: "400" },
    ]);
    const post = only(server.requests, "POST", `${API}/candidate-sets/s1/promote`)[0];
    expect(post?.headers.get("idempotency-key")).toBe("k-1");
    expect(jsonBody(post)).toEqual({
      ids: ["k450", "k3", "k250"],
      target: { kind: "new-asset", name: "Anker" },
    });
  });

  test("blättert nur so weit, wie es nötig ist", async () => {
    const server = setServer({ existing: 450 });
    const result = await kiste(["set", "promote", "space/lauf-1", "7", "--new", "Anker"], {
      env,
      fetch: server.fetch,
    });
    expect(result.code).toBe(0);
    expect(only(server.requests, "GET", `${API}/candidate-sets/s1`)).toHaveLength(1);
    expect(result.stdout).toBe("Promoted candidate 7 of space/lauf-1 to space/neu as version 1.\n");
  });

  test("eine unbekannte Nummer: Exit 2, nichts übernommen, alle bekannten und unbekannten Nummern geprüft", async () => {
    const server = setServer({ existing: 450 });
    const result = await kiste(
      ["set", "promote", "space/lauf-1", "3", "451", "999", "--new", "Anker"],
      {
        env,
        fetch: server.fetch,
      },
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(
      'kiste: space/lauf-1 has no candidate 451, 999. Nothing was promoted. The numbers are in the output of "kiste show space/lauf-1".\n',
    );
    expect(only(server.requests, "POST", `${API}/candidate-sets/s1/promote`)).toHaveLength(0);
    const machine = await kiste(["set", "promote", "space/lauf-1", "451", "--new", "x", "--json"], {
      env,
      fetch: server.fetch,
    });
    expect(JSON.parse(machine.stdout).error.code).toBe("usage");
    expect(machine.stderr).toBe("");
  });

  test("--asset: neue Versionen eines Assets im selben Projekt; --json gibt {asset, versions} aus", async () => {
    const server = setServer({ existing: 5 });
    const result = await kiste(
      ["set", "promote", "space/lauf-1", "2", "4", "--asset", "space/anker", "--json"],
      {
        env,
        fetch: server.fetch,
      },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const parsed = JSON.parse(result.stdout);
    expect(Object.keys(parsed)).toEqual(["asset", "versions"]);
    expect(parsed.asset.ref).toBe("space/anker");
    const post = only(server.requests, "POST", `${API}/candidate-sets/s1/promote`)[0];
    expect(jsonBody(post).target).toEqual({ kind: "new-version", assetId: "a1" });
    expect(post?.headers.get("idempotency-key")).toMatch(/^[0-9a-f]{32}$/);
    // Kandidat 2 ist übernommen (die Attrappe lehnt ihn wie der Server ein zweites Mal ab): ein anderer.
    const human = await kiste(["set", "promote", "space/lauf-1", "3", "--asset", "space/anker"], {
      env,
      fetch: server.fetch,
    });
    expect(human.stdout).toBe(
      "Promoted candidate 3 of space/lauf-1 to space/anker as version 1.\n",
    );
  });

  test("Ziel: ein Set, ein Asset aus einem anderen Projekt oder ein unbekanntes ist ein Fehler vor der Übernahme", async () => {
    const server = setServer({ existing: 5 });
    const promoted = () => only(server.requests, "POST", `${API}/candidate-sets/s1/promote`);
    const toSet = await kiste(["set", "promote", "space/lauf-1", "2", "--asset", "space/lauf-1"], {
      env,
      fetch: server.fetch,
    });
    expect(toSet.code).toBe(1);
    expect(toSet.stderr).toContain("space/lauf-1 is a candidate set, not an asset");
    const other = await kiste(["set", "promote", "space/lauf-1", "2", "--asset", "other/anker"], {
      env,
      fetch: server.fetch,
    });
    expect(other.code).toBe(1);
    expect(other.stderr).toContain("other/anker is in another project than space/lauf-1");
    const missing = await kiste(
      ["set", "promote", "space/lauf-1", "2", "--asset", "space/gibtsnicht"],
      { env, fetch: server.fetch },
    );
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("Asset space/gibtsnicht not found");
    expect(promoted()).toHaveLength(0);
  });

  test("ein normales Asset statt eines Sets: Exit 1 mit Hinweis auf `kiste push`", async () => {
    const server = setServer({ existing: 5 });
    const result = await kiste(["set", "promote", "space/anker", "1", "--new", "x"], {
      env,
      fetch: server.fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("is an asset, not a candidate set");
    expect(result.stderr).toContain('"kiste push"');
    expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET ${API}/assets/by-ref`,
    ]);
  });

  test("Aufruffehler (Exit 2) vor jedem Request", async () => {
    const server = setServer({ existing: 5 });
    const many = Array.from({ length: 101 }, (_, i) => String(i + 1));
    for (const [argv, message] of [
      [["set", "promote"], "takes the candidate set"],
      [["set", "promote", "space/lauf-1", "--new", "x"], "at least one candidate number"],
      [["set", "promote", "space/lauf-1", "1"], "Say where the candidates go"],
      [
        ["set", "promote", "space/lauf-1", "1", "--new", "x", "--asset", "space/anker"],
        "Say where the candidates go",
      ],
      [
        ["set", "promote", "space/lauf-1", "eins", "--new", "x"],
        'whole numbers from 1, not "eins"',
      ],
      [["set", "promote", "space/lauf-1", "0", "--new", "x"], 'not "0"'],
      [["set", "promote", "space/lauf-1", "-1", "--new", "x"], "Unknown option"],
      [["set", "promote", "space/lauf-1", "1.5", "--new", "x"], 'not "1.5"'],
      [["set", "promote", "space/lauf-1", "2", "2", "--new", "x"], "Candidate 2 is given twice"],
      [["set", "promote", "space/lauf-1", ...many, "--new", "x"], "At most 100 candidates"],
      [["set", "promote", "space/lauf-1", "1", "--new", " "], "--new needs a name"],
      [
        ["set", "promote", "space/lauf-1", "1", "--asset", "anker"],
        'Expected an asset reference like "project/asset"',
      ],
      [
        ["set", "promote", "space/lauf-1", "1", "--new", "x", "--idempotency-key", "a b"],
        "--idempotency-key must be",
      ],
    ] as const) {
      const result = await kiste([...argv], { env, fetch: server.fetch });
      expect(result.code, argv.join(" ")).toBe(2);
      expect(result.stderr).toContain(message);
    }
    expect(server.requests).toEqual([]);
  });

  test("Antwort geht verloren: derselbe Aufruf mit demselben Schlüssel, es entsteht nichts doppelt", async () => {
    let promotes = 0;
    const server = setServer({
      existing: 3,
      onPromote: () => {
        // Der Server hat übernommen, die Antwort kommt nie an: erster Versuch.
        if (++promotes === 1) throw new TypeError("fetch failed");
        return undefined;
      },
    });
    const result = await withFakeTime(() =>
      kiste(["set", "promote", "space/lauf-1", "1", "--new", "Anker"], {
        env,
        fetch: server.fetch,
      }),
    );
    expect(result.code).toBe(0);
    const posts = only(server.requests, "POST", `${API}/candidate-sets/s1/promote`);
    expect(posts).toHaveLength(2);
    expect(posts[1]?.headers.get("idempotency-key")).toBe(posts[0]?.headers.get("idempotency-key"));
    expect(posts[1]?.body.equals(posts[0]?.body ?? Buffer.alloc(0))).toBe(true);
  });

  test("der Server ist dauerhaft weg: der Hinweis nennt den Schlüssel; mit eigenem Schlüssel nicht", async () => {
    const server = setServer({
      existing: 3,
      onPromote: () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      },
    });
    const result = await withFakeTime(() =>
      kiste(["set", "promote", "space/lauf-1", "1", "--new", "Anker", "--json"], {
        env,
        fetch: server.fetch,
      }),
    );
    expect(result.code).toBe(1);
    const key = only(server.requests, "POST", `${API}/candidate-sets/s1/promote`)[0]?.headers.get(
      "idempotency-key",
    );
    expect(JSON.parse(result.stdout).error.message).toBe(
      `Cannot connect to ${SERVER} (ECONNRESET). Run the same command again with --idempotency-key ${key} to be sure nothing is promoted twice.`,
    );
    const given = await withFakeTime(() =>
      kiste(
        ["set", "promote", "space/lauf-1", "1", "--new", "Anker", "--idempotency-key", "mein-lauf"],
        { env, fetch: server.fetch },
      ),
    );
    expect(given.stderr).toBe(`kiste: Cannot connect to ${SERVER} (ECONNRESET)\n`);
  });

  test("nach Strg+C oder einer Zeitüberschreitung steht der Hinweis auch: Ein neuer Lauf ohne den Schlüssel bekäme „schon übernommen“", async () => {
    const controller = new AbortController();
    const hanging = setServer({
      existing: 3,
      onPromote: () => {
        controller.abort();
        return new Promise<Response>(() => {});
      },
    });
    const cancelled = await kiste(["set", "promote", "space/lauf-1", "1", "--new", "Anker"], {
      env,
      fetch: hanging.fetch,
      signal: controller.signal,
    });
    expect(cancelled.code).toBe(1);
    expect(cancelled.stderr).toMatch(
      /^kiste: Cancelled\. Run the same command again with --idempotency-key [0-9a-f]{32} to be sure nothing is promoted twice\.\n$/,
    );

    // Die Frist eines Aufrufs (30 s) lässt sich im Test nicht abwarten; der Fehler, den `fetch` bei ihr wirft, genügt.
    const timedOut = setServer({
      existing: 3,
      onPromote: () => {
        throw new DOMException("The operation timed out", "TimeoutError");
      },
    });
    const late = await kiste(["set", "promote", "space/lauf-1", "1", "--new", "Anker"], {
      env,
      fetch: timedOut.fetch,
    });
    expect(late.code).toBe(1);
    expect(late.stderr).toMatch(
      /^kiste: .* did not answer in time\. Run the same command again with --idempotency-key [0-9a-f]{32} to be sure/,
    );

    // Mit eigenem Schlüssel kennt der Aufrufer ihn schon.
    const given = await kiste(
      ["set", "promote", "space/lauf-1", "1", "--new", "Anker", "--idempotency-key", "mein-lauf"],
      { env, fetch: timedOut.fetch },
    );
    expect(given.stderr).toMatch(/^kiste: .* did not answer in time\n$/);
  });

  test("ein Server, der denselben Cursor wiederholt, lässt die Suche nach den Kandidatennummern nicht endlos blättern", async () => {
    const { fetch, requests } = setServer({
      existing: 3,
      routes: {
        [`GET ${API}/candidate-sets/s1`]: () =>
          json({ ...SET, candidates: [candidate(1, "a.png")], nextCursor: "immer" }),
      },
    });
    const result = await kiste(["set", "promote", "space/lauf-1", "5", "--new", "Anker"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      `kiste: ${SERVER} sent the same page cursor twice. Try again later.\n`,
    );
    // Die erste Seite und die zweite mit dem Cursor; die dritte käme mit demselben und wird nicht geholt.
    expect(only(requests, "GET", `${API}/candidate-sets/s1`)).toHaveLength(2);
    expect(only(requests, "POST", `${API}/candidate-sets/s1/promote`)).toHaveLength(0);
  });

  test("ein schon übernommener Kandidat: die Meldung des Servers, Exit 1, kein Hinweis auf einen neuen Lauf", async () => {
    const server = setServer({
      existing: 3,
      onPromote: () =>
        json({ error: { code: "conflict", message: "Bereits übernommen: Kandidat 1" } }, 409),
    });
    const result = await kiste(["set", "promote", "space/lauf-1", "1", "--new", "Anker"], {
      env,
      fetch: server.fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      `kiste: ${SERVER} answered HTTP 409: Bereits übernommen: Kandidat 1\n`,
    );
  });

  test.each([
    [
      ["--new", "Anker"],
      "set_archived",
      "The candidate set is archived. Restore it in the web UI before promoting candidates.",
    ],
    [
      ["--asset", "space/anker"],
      "target_archived",
      "The target asset is archived. Restore it in the web UI before promoting candidates into it.",
    ],
  ])(
    "archiviert (%j): verständliche Meldung statt des Satzes vom Server, der Code bleibt für --json",
    async (target, code, text) => {
      const server = setServer({
        existing: 3,
        onPromote: () => json({ error: { code, message: "Das ist archiviert" } }, 409),
      });
      const args = ["set", "promote", "space/lauf-1", "1", ...target];
      const result = await kiste(args, { env, fetch: server.fetch });
      expect(result.code).toBe(1);
      expect(result.stderr).toBe(`kiste: ${text} (HTTP 409)\n`);
      const machine = await kiste([...args, "--json"], { env, fetch: server.fetch });
      expect(JSON.parse(machine.stdout).error.code).toBe(code);
    },
  );

  test("das Token steht in keiner Ausgabe, auch wenn der Server es zitiert", async () => {
    const server = setServer({
      existing: 3,
      onPromote: () => json({ error: { code: "boom", message: `kaputt: Bearer ${TOKEN}` } }, 500),
    });
    for (const extra of [[], ["--json"]]) {
      const result = await kiste(["set", "promote", "space/lauf-1", "1", "--new", "x", ...extra], {
        env,
        fetch: server.fetch,
      });
      expect(result.stdout + result.stderr).toContain("HTTP 500");
      expect(result.stdout + result.stderr).not.toContain(TOKEN);
    }
  });
});

import { existsSync, mkdirSync, truncateSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Asset } from "@quirkfish/kiste-api";
import { DIRECT_UPLOAD_LIMIT } from "@quirkfish/kiste-api";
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

// A set has fields `Asset` does not know (counters, provenance); the tests only need `kind` and the IDs.
const SET = {
  ...ASSET,
  id: "s1",
  kind: "candidate_set",
  ref: "space/run-1",
  slug: "run-1",
  name: "Run 1",
  url: `${SERVER}/p/space/sets/run-1`,
  currentVersion: null,
  status: null,
  provenance: {},
  counts: { total: 0, kept: 0 },
  creator: null,
  previewSha256s: [],
  derivedFrom: [],
} as unknown as Asset;

const jsonBody = (request: Recorded | undefined) => JSON.parse(request?.body.toString() || "null");
const only = (requests: Recorded[], method: string, path: string) =>
  requests.filter((r) => r.method === method && r.path === path);
const CANDIDATES = `${API}/candidate-sets/s1/candidates`;

type Reply = Response | Promise<Response>;

type ServerOptions = {
  /** How many candidates the set already has (numbers 1 to n), for `GET /candidate-sets/s1` and `promote`. */
  existing?: number;
  /** Answers instead of the server (n-th attempt at the route, retries included); `undefined` lets the request through. */
  onCreate?: (request: Recorded, attempt: number) => Reply | undefined;
  onCandidates?: (request: Recorded, attempt: number) => Reply | undefined;
  onPromote?: (request: Recorded, attempt: number) => Reply | undefined;
  /** The server processes the request, the answer gets lost on the way (n-th attempt at the route). */
  loseResponse?: (route: "create" | "candidates" | "promote", attempt: number) => boolean;
  /** Additional routes, e.g. those of a tus server. */
  routes?: Record<string, (request: Recorded) => Response | Promise<Response>>;
};

/**
 * A server with the set `space/run-1` and the asset `space/anchor`. It behaves like the real one when creating
 * candidates and keeping (ADR 0011): the same `Idempotency-Key` with the same request yields the first answer, with a
 * different one 422 (errors are not stored); a candidate already kept yields 409. So `candidates` shows at the end
 * whether anything was created twice.
 */
function setServer(options: ServerOptions = {}) {
  const { existing = 0, onCreate, onCandidates, onPromote, loseResponse } = options;
  const sizes = new Map<string, number>();
  /** The created candidates by number: as many as were really created. */
  const candidates = new Map<number, Record<string, unknown>>();
  for (let n = 1; n <= existing; n++) candidates.set(n, candidate(n, `old-${n}.png`));
  const promoted = new Set<string>();
  const stored = new Map<string, { body: string; response: unknown; status: number }>();
  /** The slugs of the created sets: as many as were really created. */
  const sets: string[] = [];
  const attempts = { create: 0, candidates: 0, promote: 0 };

  /** Like the idempotency middleware: stored answer, 422 for different content, otherwise `create`. */
  function idempotent(request: Recorded, create: () => { status: number; body: unknown }) {
    const id = `${request.path}:${request.headers.get("idempotency-key")}`;
    const body = request.body.toString();
    const earlier = stored.get(id);
    if (earlier) {
      return earlier.body === body
        ? json(earlier.response, earlier.status)
        : json({ error: { code: "idempotency_key_reused", message: "different content" } }, 422);
    }
    const created = create();
    if (created.status < 300)
      stored.set(id, { body, response: created.body, status: created.status });
    return json(created.body, created.status);
  }

  /** Answers like `respond`; if the answer gets lost, the server has processed it anyway. */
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
      if (ref === "other/anchor") return json({ ...ASSET, ref, projectId: "p2" });
      return json({ error: { code: "not_found", message: "Asset not found" } }, 404);
    },
    [`POST ${API}/projects/space/candidate-sets`]: (r) =>
      route("create", () => {
        const early = onCreate?.(r, attempts.create);
        if (early) return early;
        return idempotent(r, () => {
          sets.push(`run-${sets.length + 1}`);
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
              body: { error: { code: "conflict", message: "Already kept" } },
            };
          }
          for (const id of body.ids) promoted.add(id);
          return {
            status: 201,
            body: {
              asset: { ...ASSET, ref: body.target.kind === "new-asset" ? "space/new" : ASSET.ref },
              versions: body.ids.map((_: string, i: number) => ({ ...VERSION, number: i + 1 })),
            },
          };
        });
      }),
    ...options.routes,
  });
  return { ...server, candidates, promoted, sets };
}

/** A candidate as the server returns it (the fields the CLI reads, plus the bare minimum). */
function candidate(number: number, path: string, size = 1, spec: Record<string, unknown> = {}) {
  return {
    ...VERSION,
    ...spec,
    id: `k${number}`,
    assetId: "s1",
    number,
    files: [{ path, sha256: sha256Of(path), role: "main", size, mime: "image/png" }],
    promoted: null,
    targetVersion: null,
    thumbnailSha256: null,
  };
}

/** Files in a temp directory that disappears after the test. */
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

/** `n` small files with different content: `img-001.png`, … */
function manyFiles(n: number) {
  const contents: Record<string, string> = {};
  for (let i = 1; i <= n; i++) contents[`img-${String(i).padStart(3, "0")}.png`] = `file ${i}`;
  const made = files(contents);
  return { ...made, list: Object.values(made.paths) };
}

describe("set", () => {
  test("without or with an unknown subcommand, and with another one's options: usage error (exit 2), nothing sent", async () => {
    const { fetch, requests } = setServer();
    const none = await kiste(["set"], { env, fetch });
    expect(none.code).toBe(2);
    expect(none.stderr).toContain("set needs a subcommand: create, add, built, favorite, promote.");
    const unknown = await kiste(["set", "delete", "space/run-1"], { env, fetch });
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain(
      'set needs a subcommand: create, add, built, favorite, promote, not "delete".',
    );
    const foreign = await kiste(["set", "add", "space/run-1", "a.png", "--new", "x"], {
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

  test("the help names all five subcommands", async () => {
    const result = await kiste(["set", "--help"]);
    expect(result.code).toBe(0);
    for (const line of [
      "set create <project> <name>",
      "set add <project/set> <file…>",
      "set built <project/set> <number>",
      "set favorite <project/set> <number>",
      "set promote <project/set> <number…>",
    ]) {
      expect(result.stdout).toContain(line);
    }
    expect((await kiste(["--help"])).stdout).toContain("set <create|add|built|favorite|promote> …");
  });
});

describe("set create", () => {
  test("creates an empty set and prints its reference; --provenance applies to all candidates", async () => {
    const { fetch, requests } = setServer();
    const result = await kiste(
      ["set", "create", "space", "Run 1", "--provenance", '{"tool": "comfyui"}'],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Created candidate set space/run-1\nWeb UI: http://kiste.test:3000/p/space/sets/run-1\nAdd candidates with: kiste set add space/run-1 <files…>\n",
    );
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `POST ${API}/projects/space/candidate-sets`,
    ]);
    expect(jsonBody(requests[0])).toEqual({ name: "Run 1", provenance: { tool: "comfyui" } });

    const machine = await kiste(["set", "create", "space", "Run 1", "--json"], { env, fetch });
    // A second run without the same key is a second set (the fake counts like the server).
    expect(JSON.parse(machine.stdout)).toMatchObject({
      ref: "space/run-2",
      kind: "candidate_set",
    });
    expect(jsonBody(requests[1])).toEqual({ name: "Run 1" });
    expect(machine.stderr).toBe("");
  });

  test("an unknown project: exit 1 with a clear message; usage errors: exit 2", async () => {
    const { fetch } = setServer();
    const missing = await kiste(["set", "create", "does-not-exist", "Run"], { env, fetch });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("Project does-not-exist not found");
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

  test("the token appears in no output, even if the server quotes it", async () => {
    const { fetch } = setServer({
      routes: {
        [`POST ${API}/projects/space/candidate-sets`]: () =>
          json({ error: { code: "boom", message: `broken: Bearer ${TOKEN}` } }, 500),
      },
    });
    for (const extra of [[], ["--json"]]) {
      const result = await kiste(["set", "create", "space", "Run", ...extra], { env, fetch });
      expect(result.code).toBe(1);
      expect(result.stdout + result.stderr).toContain("HTTP 500");
      expect(result.stdout + result.stderr).not.toContain(TOKEN);
    }
  });

  test("every call carries an Idempotency-Key; --idempotency-key sets it, an invalid one is a usage error", async () => {
    const server = setServer();
    await kiste(["set", "create", "space", "Run"], { env, fetch: server.fetch });
    await kiste(["set", "create", "space", "Run"], { env, fetch: server.fetch });
    await kiste(["set", "create", "space", "Run", "--idempotency-key", "run-0815"], {
      env,
      fetch: server.fetch,
    });
    const keys = server.requests.map((r) => r.headers.get("idempotency-key"));
    expect(keys[0]).toMatch(/^[0-9a-f]{32}$/);
    // Without one, every run is a new operation.
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe("run-0815");

    const bad = await kiste(["set", "create", "space", "Run", "--idempotency-key", "with spaces"], {
      env,
      fetch: server.fetch,
    });
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("--idempotency-key must be");
    expect(server.requests).toHaveLength(3);
  });

  test("the same command with the same --idempotency-key in a new run creates no second set", async () => {
    const server = setServer();
    const argv = ["set", "create", "space", "Run", "--idempotency-key", "run-7", "--json"];
    const first = await kiste(argv, { env, fetch: server.fetch });
    const second = await kiste(argv, { env, fetch: server.fetch });
    expect(first.code).toBe(0);
    expect(second.stdout).toBe(first.stdout);
    expect(server.sets).toEqual(["run-1"]);
    // Without a key (here: with a new one) it is a second set.
    await kiste(["set", "create", "space", "Run", "--idempotency-key", "run-8"], {
      env,
      fetch: server.fetch,
    });
    expect(server.sets).toEqual(["run-1", "run-2"]);
  });

  test("the answer gets lost: the same call with the same key, no second set is created", async () => {
    // The server creates it, the answer never arrives.
    const server = setServer({
      loseResponse: (route, attempt) => route === "create" && attempt === 1,
    });
    const result = await withFakeTime(() =>
      kiste(["set", "create", "space", "Run"], { env, fetch: server.fetch }),
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Created candidate set space/run-1");
    expect(server.requests).toHaveLength(2);
    expect(server.requests[1]?.headers.get("idempotency-key")).toBe(
      server.requests[0]?.headers.get("idempotency-key"),
    );
    expect(server.sets).toEqual(["run-1"]);
  });

  test("the server is gone for good: the hint names the key; not with a key of one's own; the same key applies to all attempts", async () => {
    const server = setServer({
      onCreate: () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      },
    });
    const result = await withFakeTime(() =>
      kiste(["set", "create", "space", "Run", "--json"], { env, fetch: server.fetch }),
    );
    expect(result.code).toBe(1);
    const keys = new Set(server.requests.map((r) => r.headers.get("idempotency-key")));
    expect(keys.size).toBe(1);
    expect(server.requests).toHaveLength(7);
    expect(JSON.parse(result.stdout).error.message).toBe(
      `Cannot connect to ${SERVER} (ECONNRESET). Run the same command again with --idempotency-key ${[...keys][0]} to be sure nothing is created twice.`,
    );
    const given = await withFakeTime(() =>
      kiste(["set", "create", "space", "Run", "--idempotency-key", "my-run"], {
        env,
        fetch: server.fetch,
      }),
    );
    expect(given.stderr).toBe(`kiste: Cannot connect to ${SERVER} (ECONNRESET)\n`);
  });

  test("after Ctrl+C or a timeout the hint is there too: the request may have arrived", async () => {
    const controller = new AbortController();
    const hanging = setServer({
      onCreate: () => {
        controller.abort();
        return new Promise<Response>(() => {});
      },
    });
    const cancelled = await kiste(["set", "create", "space", "Run"], {
      env,
      fetch: hanging.fetch,
      signal: controller.signal,
    });
    expect(cancelled.code).toBe(1);
    expect(cancelled.stderr).toMatch(
      /^kiste: Cancelled\. Run the same command again with --idempotency-key [0-9a-f]{32} to be sure nothing is created twice\.\n$/,
    );

    // A call's deadline (30 s) cannot be waited for in the test; the error `fetch` throws for it is enough.
    const timedOut = setServer({
      onCreate: () => {
        throw new DOMException("The operation timed out", "TimeoutError");
      },
    });
    const late = await kiste(["set", "create", "space", "Run"], { env, fetch: timedOut.fetch });
    expect(late.code).toBe(1);
    expect(late.stderr).toMatch(
      /^kiste: .* did not answer in time\. Run the same command again with --idempotency-key [0-9a-f]{32} to be sure/,
    );
  });

  test("a final error (here 409, slug taken) gets no hint about a new run", async () => {
    const { fetch } = setServer({
      onCreate: () => json({ error: { code: "conflict", message: "Slug taken" } }, 409),
    });
    const result = await kiste(["set", "create", "space", "Run"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(`kiste: ${SERVER} answered HTTP 409: Slug taken\n`);
  });

  test("control characters in the set's reference do not reach the output", async () => {
    const { fetch } = setServer({
      onCreate: () =>
        json(
          {
            ...SET,
            ref: "space/one\u001b[2J\ntwo",
            url: `${SERVER}/p/space/sets/one\u001b[2J\ntwo`,
          },
          201,
        ),
    });
    const result = await kiste(["set", "create", "space", "Run"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain("\u001b");
    expect(result.stdout.split("\n")).toEqual([
      "Created candidate set space/one [2J two",
      "Web UI: http://kiste.test:3000/p/space/sets/one [2J two",
      "Add candidates with: kiste set add space/one [2J two <files…>",
      "",
    ]);
  });
});

describe("set add", () => {
  test("uploads the files and creates one candidate each: provenance only for files with a line, one key per batch", async () => {
    const { dir, paths } = files({
      "a.png": "file a",
      "b.png": "file b",
      "c.png": "file c",
      // BOM, CRLF, an empty line; the paths may be written differently than on the command line.
      "prov.jsonl": "",
    });
    writeFileSync(
      join(dir, "prov.jsonl"),
      `\uFEFF${JSON.stringify({ file: join(dir, ".", "a.png"), seed: 7, prompt: "an anchor" })}\r\n\r\n${JSON.stringify({ file: join(dir, "x", "..", "c.png"), seed: "123456789012345678901", extra: { a: [1] } })}\r\n`,
    );
    const { fetch, requests } = setServer();
    const result = await kiste(
      [
        "set",
        "add",
        "space/run-1",
        paths["a.png"] ?? "",
        paths["b.png"] ?? "",
        paths["c.png"] ?? "",
        "--provenance-from",
        join(dir, "prov.jsonl"),
        "--idempotency-key",
        "run-7",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("Adding 3 files to space/run-1…\n");
    expect(result.stdout).toBe(
      [
        "Added 3 candidates to space/run-1.",
        "Web UI: http://kiste.test:3000/p/space/sets/run-1",
        "CANDIDATE  FILE   SIZE",
        "#1         a.png  6 B",
        "#2         b.png  6 B",
        "#3         c.png  6 B",
        "",
      ].join("\n"),
    );

    // The set via the reference, three blobs (MIME type from the extension), then one call with all three candidates.
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET ${API}/assets/by-ref`,
      `PUT ${API}/blobs`,
      `PUT ${API}/blobs`,
      `PUT ${API}/blobs`,
      `POST ${CANDIDATES}`,
    ]);
    expect(requests[0]?.query.get("ref")).toBe("space/run-1");
    expect(requests[1]?.headers.get("content-type")).toBe("image/png");
    const post = requests.at(-1);
    expect(post?.headers.get("idempotency-key")).toBe("run-7-1");
    // Provenance only where there is a line; the file without a line has no `provenance` key.
    expect(jsonBody(post)).toEqual({
      candidates: [
        {
          files: [{ path: "a.png", sha256: sha256Of("file a"), role: "main", mime: "image/png" }],
          provenance: { seed: 7, prompt: "an anchor" },
        },
        {
          files: [{ path: "b.png", sha256: sha256Of("file b"), role: "main", mime: "image/png" }],
        },
        {
          files: [{ path: "c.png", sha256: sha256Of("file c"), role: "main", mime: "image/png" }],
          provenance: { seed: "123456789012345678901", extra: { a: [1] } },
        },
      ],
    });
  });

  test("--json: {items, url}, the candidates as the API returns them, in the order of the files; stderr stays empty", async () => {
    const { paths } = files({ "a.png": "a", "b.png": "bb" });
    const { fetch } = setServer({ existing: 4 });
    const result = await kiste(
      ["set", "add", "space/run-1", paths["b.png"] ?? "", paths["a.png"] ?? "", "--json"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const parsed = JSON.parse(result.stdout);
    expect(Object.keys(parsed)).toEqual(["items", "url"]);
    expect(parsed.url).toBe("http://kiste.test:3000/p/space/sets/run-1");
    expect(
      parsed.items.map((c: { number: number; files: { path: string }[] }) => [
        c.number,
        c.files[0]?.path,
      ]),
    ).toEqual([
      [5, "b.png"],
      [6, "a.png"],
    ]);
    const quiet = await kiste(["set", "add", "space/run-1", paths["a.png"] ?? "", "--quiet"], {
      env,
      fetch,
    });
    expect(quiet).toMatchObject({ code: 0, stdout: "", stderr: "" });
  });

  // 250 files and several runs through the fake; 30 s instead of Vitest's 5 s, because the CI runner is slow.
  test("batches of 100: 250 files are three calls with keys of their own, derived from the run's key", {
    timeout: 30_000,
  }, async () => {
    const { list } = manyFiles(250);
    const server = setServer();
    const result = await kiste(
      ["set", "add", "space/run-1", ...list, "--idempotency-key", "run-9", "--json"],
      {
        env,
        fetch: server.fetch,
      },
    );
    expect(result.code).toBe(0);
    const posts = only(server.requests, "POST", CANDIDATES);
    expect(posts.map((p) => jsonBody(p).candidates.length)).toEqual([100, 100, 50]);
    expect(posts.map((p) => p.headers.get("idempotency-key"))).toEqual([
      "run-9-1",
      "run-9-2",
      "run-9-3",
    ]);
    // Each batch only after the uploads of its files, in the order of the command line.
    const names = posts.flatMap((p) =>
      jsonBody(p).candidates.map((c: { files: { path: string }[] }) => c.files[0]?.path),
    );
    expect(names).toEqual(list.map((path) => basename(path)));
    const parsed = JSON.parse(result.stdout);
    expect(parsed.items.map((c: { number: number }) => c.number)).toEqual(
      Array.from({ length: 250 }, (_, i) => i + 1),
    );
    expect(server.candidates.size).toBe(250);
    expect(result.stderr).toBe("");

    // Without a key of one's own: one key per run, and one per batch derived from it.
    const human = await kiste(["set", "add", "space/run-1", ...list.slice(0, 101)], {
      env,
      fetch: server.fetch,
    });
    expect(human.stderr).toBe(
      "Adding batch 1 of 2 (100 files) to space/run-1…\nAdding batch 2 of 2 (1 file) to space/run-1…\n",
    );
    const keys = only(server.requests, "POST", CANDIDATES)
      .slice(3)
      .map((p) => p.headers.get("idempotency-key"));
    expect(keys[0]).toMatch(/^[0-9a-f]{32}-1$/);
    expect(keys[1]).toBe(`${keys[0]?.slice(0, 32)}-2`);
  });

  test("the answer to a batch gets lost: the same call with the same key, the files uploaded only once, nothing twice", async () => {
    const { list } = manyFiles(3);
    // The server creates the candidates, the answer never arrives.
    const server = setServer({
      loseResponse: (route, attempt) => route === "candidates" && attempt === 1,
    });
    const result = await withFakeTime(() =>
      kiste(["set", "add", "space/run-1", ...list], { env, fetch: server.fetch }),
    );
    expect(result.code).toBe(0);
    const posts = only(server.requests, "POST", CANDIDATES);
    expect(posts).toHaveLength(2);
    expect(posts[1]?.headers.get("idempotency-key")).toBe(posts[0]?.headers.get("idempotency-key"));
    expect(posts[1]?.body.equals(posts[0]?.body ?? Buffer.alloc(0))).toBe(true);
    expect(only(server.requests, "PUT", `${API}/blobs`)).toHaveLength(3);
    // The second request got the stored answer: three candidates, not six.
    expect(server.candidates.size).toBe(3);
    expect(result.stdout).toContain("Added 3 candidates to space/run-1.");
  });

  // 250 files and several runs through the fake; 30 s instead of Vitest's 5 s, because the CI runner is slow.
  test("if the second batch fails: the message names what is already created and the key; the same command does not create it twice", {
    timeout: 30_000,
  }, async () => {
    const { list } = manyFiles(250);
    const server = setServer({
      onCandidates: (_, attempt) =>
        attempt === 2
          ? json({ error: { code: "invalid", message: "Unknown blobs" } }, 422)
          : undefined,
    });
    const first = await kiste(["set", "add", "space/run-1", ...list, "--json"], {
      env,
      fetch: server.fetch,
    });
    expect(first.code).toBe(1);
    const error = JSON.parse(first.stdout).error;
    const key = /--idempotency-key ([0-9a-f]{32})/.exec(error.message)?.[1];
    expect(key).toBeDefined();
    expect(error.message).toBe(
      `${SERVER} answered HTTP 422: Unknown blobs. 100 of 250 files were already added to space/run-1. Run the same command again with --idempotency-key ${key}: the files already added are not added twice.`,
    );
    expect(server.candidates.size).toBe(100);

    // The same command with the key: batch 1 comes as the stored answer, batches 2 and 3 are created now.
    const second = await kiste(
      ["set", "add", "space/run-1", ...list, "--idempotency-key", key ?? "", "--json"],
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
    // The command without a key would have created every batch again: 100 + 250.
    const without = await kiste(["set", "add", "space/run-1", ...list.slice(0, 100)], {
      env,
      fetch: server.fetch,
    });
    expect(without.code).toBe(0);
    expect(server.candidates.size).toBe(350);
  });

  test("with a key of one's own it is not repeated in the message; an error before the first batch gets no hint", async () => {
    const { list } = manyFiles(150);
    const failing = setServer({
      onCandidates: (_, attempt) =>
        attempt === 2 ? json({ error: { code: "invalid", message: "No" } }, 422) : undefined,
    });
    const given = await kiste(
      ["set", "add", "space/run-1", ...list, "--idempotency-key", "my-run"],
      {
        env,
        fetch: failing.fetch,
      },
    );
    expect(given.code).toBe(1);
    expect(given.stderr).toContain(
      `kiste: ${SERVER} answered HTTP 422: No. 100 of 150 files were already added to space/run-1. Run the same command again: the files already added are not added twice.\n`,
    );

    const refusing = setServer({
      onCandidates: () => json({ error: { code: "invalid", message: "No" } }, 422),
    });
    const first = await kiste(["set", "add", "space/run-1", ...list.slice(0, 2)], {
      env,
      fetch: refusing.fetch,
    });
    expect(first.code).toBe(1);
    expect(first.stderr).toContain(`kiste: ${SERVER} answered HTTP 422: No\n`);
    expect(first.stderr).not.toContain("--idempotency-key");
  });

  test("the server is gone for good: after the budget exit 1, the hint names the key; Ctrl+C likewise", async () => {
    const { paths } = files({ "a.png": "a" });
    const gone = setServer({
      onCandidates: () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      },
    });
    const result = await withFakeTime(() =>
      kiste(["set", "add", "space/run-1", paths["a.png"] ?? "", "--json"], {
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

    // Ctrl+C while uploading: nobody knows whether a batch is already being created when the signal comes.
    const controller = new AbortController();
    const hanging = setServer({
      routes: {
        [`PUT ${API}/blobs`]: () => {
          controller.abort();
          return new Promise<Response>(() => {});
        },
      },
    });
    const cancelled = await kiste(["set", "add", "space/run-1", paths["a.png"] ?? ""], {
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
    /** A call with a JSONL file; returns the result and everything the server saw. */
    async function withProvenance(lines: string, extraArgs: string[] = []) {
      const { dir, paths } = files({ "a.png": "a", "b.png": "b", "prov.jsonl": lines });
      const server = setServer();
      const result = await kiste(
        [
          "set",
          "add",
          "space/run-1",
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

    test("a file that is not on the command line is a usage error (exit 2) before any request", async () => {
      const { dir } = files({});
      const unknown = join(dir, "fremd.png");
      const result = await withProvenance(`{"file": ${JSON.stringify(unknown)}, "seed": 1}\n`);
      expect(result.code).toBe(2);
      expect(result.stderr).toBe(
        `kiste: --provenance-from: "${unknown}" (line 1) is not one of the files given on the command line. Nothing was uploaded.\n`,
      );
      // Not even the set was looked up.
      expect(result.requests).toEqual([]);
    });

    test.each([
      ["not JSON", '{"file": "a.png", "seed": \n', "line 1 is not valid JSON"],
      ["not an object", '["a.png"]\n', "line 1 must be a JSON object"],
      ["number", "7\n", "line 1 must be a JSON object"],
      ["without file", '{"seed": 1}\n', 'line 1 has no "file"'],
      ["file is not a string", '{"file": 3}\n', 'line 1 has no "file"'],
      ["file is empty", '{"file": ""}\n', 'line 1 has no "file"'],
      ["error in line 3", '{"file": "x"}\n\n{broken\n', "line 3 is not valid JSON"],
    ])("%s", async (_, lines, message) => {
      const result = await withProvenance(lines);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(message);
      expect(result.requests).toEqual([]);
      // The message of JSON.parse quotes the input and never appears in the output.
      expect(result.stderr).not.toMatch(/Unexpected|position|broken/);
    });

    test("the same file in two lines (also written differently) and an unreadable file: usage error before any request", async () => {
      const { dir, paths } = files({ "a.png": "a" });
      const a = paths["a.png"] ?? "";
      const lines = [
        JSON.stringify({ file: a, seed: 1 }),
        "",
        JSON.stringify({ file: join(dir, ".", "a.png"), seed: 2 }),
      ];
      writeFileSync(join(dir, "twice.jsonl"), lines.join("\n"));
      const server = setServer();
      const repeated = await kiste(
        ["set", "add", "space/run-1", a, "--provenance-from", join(dir, "twice.jsonl")],
        { env, fetch: server.fetch },
      );
      expect(repeated.code).toBe(2);
      expect(repeated.stderr).toContain(
        `line 3 repeats the file "${join(dir, ".", "a.png")}" of line 1`,
      );
      const missing = await kiste(
        ["set", "add", "space/run-1", a, "--provenance-from", join(dir, "does-not-exist.jsonl")],
        { env, fetch: server.fetch },
      );
      expect(missing.code).toBe(2);
      expect(missing.stderr).toContain("--provenance-from: cannot read the file");
      expect(missing.stderr).not.toContain("ENOENT");
      expect(server.requests).toEqual([]);
    });

    test("an integer above 2^53 (a seed) is a usage error with the line number before any request; as a string it goes through", async () => {
      const { dir, paths } = files({ "a.png": "a", "b.png": "b", "prov.jsonl": "" });
      const a = paths["a.png"] ?? "";
      const b = paths["b.png"] ?? "";
      writeFileSync(
        join(dir, "prov.jsonl"),
        `${JSON.stringify({ file: a, seed: 7 })}\n{"file": ${JSON.stringify(b)}, "seed": 18446744073709551615}\n`,
      );
      const server = setServer();
      const refused = await kiste(
        ["set", "add", "space/run-1", a, b, "--provenance-from", join(dir, "prov.jsonl")],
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
        ["set", "add", "space/run-1", a, b, "--provenance-from", join(dir, "prov.jsonl")],
        { env, fetch: server.fetch },
      );
      expect(ok.code).toBe(0);
      expect(
        jsonBody(only(server.requests, "POST", CANDIDATES)[0]).candidates.map(
          (c: { provenance: { seed: unknown } }) => c.provenance.seed,
        ),
      ).toEqual([7, "18446744073709551615"]);
    });

    test("a line with only `file` and an empty file: no provenance, it is uploaded anyway", async () => {
      const { dir, paths } = files({ "a.png": "a", "b.png": "b" });
      writeFileSync(join(dir, "prov.jsonl"), `{"file": ${JSON.stringify(paths["a.png"])}}\n`);
      writeFileSync(join(dir, "empty.jsonl"), "\n\n");
      for (const jsonl of ["prov.jsonl", "empty.jsonl"]) {
        const server = setServer();
        const result = await kiste(
          [
            "set",
            "add",
            "space/run-1",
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

    test("a line's `metadata` is the candidate's metadata (e.g. a sprite sheet), not its provenance", async () => {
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
        ["set", "add", "space/run-1", a, b, "--provenance-from", join(dir, "prov.jsonl")],
        { env, fetch: server.fetch },
      );
      expect(ok.code).toBe(0);
      const [first, second] = jsonBody(only(server.requests, "POST", CANDIDATES)[0]).candidates;
      expect(first).toMatchObject({ provenance: { seed: 7 }, metadata: { spritesheet: sheet } });
      expect(first.provenance).not.toHaveProperty("metadata");
      expect(second).toMatchObject({ provenance: { seed: 8 } });
      expect(second).not.toHaveProperty("metadata");

      // Not an object: error before the first upload.
      writeFileSync(join(dir, "broken.jsonl"), `${JSON.stringify({ file: a, metadata: [1] })}\n`);
      const bad = setServer();
      const refused = await kiste(
        ["set", "add", "space/run-1", a, "--provenance-from", join(dir, "broken.jsonl")],
        { env, fetch: bad.fetch },
      );
      expect(refused.code).toBe(2);
      expect(refused.stderr).toBe(
        'kiste: --provenance-from: line 1: "metadata" must be a JSON object, like {"spritesheet": {"columns": 8, "rows": 8}}. Nothing was uploaded.\n',
      );
      expect(bad.requests).toEqual([]);
    });
  });

  describe("renditions via --provenance-from", () => {
    /** A JSONL file from objects; paths go in as JSON strings (backslashes on Windows). */
    const jsonl = (...lines: object[]) => `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;

    test("uploads the rendition as a blob before creating; the same file for two candidates only once; not in the provenance", async () => {
      const { dir, paths } = files({
        "a.blend": "blend a",
        "b.blend": "blend b",
        "c.png": "file c",
        "preview.glb": "glb shared",
      });
      const a = paths["a.blend"] ?? "";
      const b = paths["b.blend"] ?? "";
      const c = paths["c.png"] ?? "";
      writeFileSync(
        join(dir, "prov.jsonl"),
        jsonl(
          { file: a, seed: 1, renditions: { "preview-glb": paths["preview.glb"] } },
          // The same path, written differently, and an empty object: no rendition.
          { file: b, renditions: { "preview-glb": join(dir, "x", "..", "preview.glb") } },
          { file: c, renditions: {} },
        ),
      );
      // The hash comes from the answer of the blob upload, not from the file.
      const answered = (body: Buffer) => sha256Of(`answer ${body.toString()}`);
      const server = setServer({
        routes: {
          [`PUT ${API}/blobs`]: (r) =>
            json({ sha256: answered(r.body), size: r.body.length, mime: "x/y" }, 201),
        },
      });
      const result = await kiste(
        ["set", "add", "space/run-1", a, b, c, "--provenance-from", join(dir, "prov.jsonl")],
        { env, fetch: server.fetch },
      );
      expect(result.code).toBe(0);
      // Small files get no line, renditions neither.
      expect(result.stderr).toBe("Adding 3 files to space/run-1…\n");

      // First the rendition (once), then the three files and the creation.
      expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
        `GET ${API}/assets/by-ref`,
        `PUT ${API}/blobs`,
        `PUT ${API}/blobs`,
        `PUT ${API}/blobs`,
        `PUT ${API}/blobs`,
        `POST ${CANDIDATES}`,
      ]);
      expect(server.requests[1]?.body.toString()).toBe("glb shared");
      expect(server.requests[1]?.headers.get("content-type")).toBe("model/gltf-binary");
      const glb = answered(Buffer.from("glb shared"));
      expect(jsonBody(server.requests.at(-1))).toEqual({
        candidates: [
          {
            files: [
              {
                path: "a.blend",
                sha256: answered(Buffer.from("blend a")),
                role: "main",
                mime: "application/x-blender",
              },
            ],
            provenance: { seed: 1 },
            renditions: [{ kind: "preview-glb", sha256: glb }],
          },
          {
            files: [
              {
                path: "b.blend",
                sha256: answered(Buffer.from("blend b")),
                role: "main",
                mime: "application/x-blender",
              },
            ],
            renditions: [{ kind: "preview-glb", sha256: glb }],
          },
          {
            files: [
              {
                path: "c.png",
                sha256: answered(Buffer.from("file c")),
                role: "main",
                mime: "image/png",
              },
            ],
          },
        ],
      });
    });

    test("in batches: a rendition named by candidates in two batches is uploaded only in the first", async () => {
      const made = manyFiles(101);
      const glb = join(made.dir, "preview.glb");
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
          "space/run-1",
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
      ["not an object (string)", (glb: string) => glb, '"renditions" must be a JSON object'],
      ["not an object (list)", (glb: string) => [glb], '"renditions" must be a JSON object'],
      ["not an object (null)", () => null, '"renditions" must be a JSON object'],
      [
        "invalid kind",
        (glb: string) => ({ Preview_GLB: glb }),
        '"Preview_GLB" is not a valid rendition kind (lowercase letters and digits, separated by single hyphens, e.g. preview-glb)',
      ],
      [
        "empty path",
        () => ({ "preview-glb": "" }),
        'the rendition "preview-glb" needs the path of its file',
      ],
      [
        "missing path",
        () => ({ "preview-glb": null }),
        'the rendition "preview-glb" needs the path of its file',
      ],
      [
        "missing file",
        (glb: string) => ({ "preview-glb": `${glb}.gone` }),
        "rendition preview-glb: ",
      ],
      [
        "empty file",
        (_: string, empty: string) => ({ "preview-glb": empty }),
        "is empty; Kiste does not store empty files",
      ],
    ])(
      "%s: usage error (exit 2) with the line number before any request",
      async (_, renditions, message) => {
        const { dir, paths } = files({
          "a.blend": "a",
          "b.blend": "b",
          "a.glb": "glb",
          "empty.glb": "",
        });
        const glb = paths["a.glb"] ?? "";
        writeFileSync(
          join(dir, "prov.jsonl"),
          `${JSON.stringify({ file: paths["a.blend"], renditions: { "preview-glb": glb } })}\n\n${JSON.stringify(
            { file: paths["b.blend"], renditions: renditions(glb, paths["empty.glb"] ?? "") },
          )}\n`,
        );
        const server = setServer();
        const result = await kiste(
          [
            "set",
            "add",
            "space/run-1",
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

    describe("large renditions", { timeout: 60_000 }, () => {
      /** A sparse file just over 50 MB: creating it costs nothing, reading it yields zeros. */
      function bigFile(dir: string, name: string) {
        const path = join(dir, name);
        writeFileSync(path, "");
        truncateSync(path, DIRECT_UPLOAD_LIMIT + 1);
        return path;
      }

      test("a rendition over 50 MB is uploaded resumably (tus); after Ctrl+C the same command resumes", async () => {
        const dir = tempDir();
        const blend = join(dir, "ship.blend");
        writeFileSync(blend, "blend");
        const glb = bigFile(dir, "large.glb");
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
          "space/run-1",
          blend,
          "--provenance-from",
          join(dir, "prov.jsonl"),
          "--idempotency-key",
          "run-9",
        ];
        const first = await kiste(argv, {
          dir,
          env,
          fetch: server.fetch,
          signal: controller.signal,
        });
        expect(first.code).toBe(1);
        expect(first.stderr).toContain("Uploading preview-glb rendition large.glb (50 MB)…");
        expect(first.stderr).toContain("kiste: Cancelled");
        expect(only(server.requests, "POST", CANDIDATES)).toHaveLength(0);

        tus.hooks.onPatch = () => {};
        const from = server.requests.length;
        const second = await kiste(argv, { dir, env, fetch: server.fetch });
        expect(second.code).toBe(0);
        expect(second.stderr).toBe(
          "Adding 1 file to space/run-1…\nUploading preview-glb rendition large.glb (50 MB)…\nResuming the earlier upload of large.glb…\n",
        );
        const uploads = server.requests
          .slice(from)
          .filter((r) => r.path.startsWith(`${API}/uploads`));
        // No new upload, and it continues at 16 MiB (the server has two chunks of 8 MiB).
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

      test("lines only for large renditions, when their transfer begins", async () => {
        const dir = tempDir();
        const a = join(dir, "a.blend");
        const b = join(dir, "b.blend");
        writeFileSync(a, "blend a");
        writeFileSync(b, "blend b");
        const small = join(dir, "small.glb");
        writeFileSync(small, "small");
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
          ["set", "add", "space/run-1", a, b, "--provenance-from", join(dir, "prov.jsonl")],
          { dir, env, fetch: server.fetch },
        );
        expect(result.code).toBe(0);
        expect(result.stderr).toBe(
          "Adding 2 files to space/run-1…\nUploading preview-glb rendition r1.glb (50 MB)…\nUploading turntable-mp4 rendition r2.mp4 (50 MB)…\n",
        );
        const { timeline } = result;
        const at = (entry: string) => timeline.indexOf(entry);
        const lastOf = (entry: string) => timeline.lastIndexOf(entry);
        const line1 = at("stderr: Uploading preview-glb rendition r1.glb (50 MB)…");
        const line2 = at("stderr: Uploading turntable-mp4 rendition r2.mp4 (50 MB)…");
        // r1.glb is upload u1, r2.mp4 upload u2; small.glb goes in between in a PUT.
        expect(at("stderr: Adding 2 files to space/run-1…")).toBeLessThan(line1);
        expect(line1).toBeLessThan(at(`POST ${API}/uploads`));
        expect(line2).toBeGreaterThan(lastOf(`PATCH ${API}/uploads/u1`));
        expect(line2).toBeGreaterThan(at(`PUT ${API}/blobs`));
        expect(line2).toBeLessThan(lastOf(`POST ${API}/uploads`));
        expect(line2).toBeLessThan(at(`PATCH ${API}/uploads/u2`));
        // All renditions before the creation.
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

  test("a normal asset instead of a set: exit 1 with a hint to `kiste push`, nothing uploaded", async () => {
    const { paths } = files({ "a.png": "a" });
    const server = setServer();
    const result = await kiste(["set", "add", "space/anchor", paths["a.png"] ?? ""], {
      env,
      fetch: server.fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      'kiste: space/anchor is an asset, not a candidate set. "kiste set" works on candidate sets only; add a version to an asset with "kiste push".\n',
    );
    expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET ${API}/assets/by-ref`,
    ]);
    const machine = await kiste(["set", "add", "space/anchor", paths["a.png"] ?? "", "--json"], {
      env,
      fetch: server.fetch,
    });
    expect(JSON.parse(machine.stdout).error.code).toBe("not_a_candidate_set");
    expect(machine.stderr).toBe("");
  });

  test("an unknown set: exit 1 with a clear message, nothing uploaded", async () => {
    const { paths } = files({ "a.png": "a" });
    const server = setServer();
    const result = await kiste(["set", "add", "space/does-not-exist", paths["a.png"] ?? ""], {
      env,
      fetch: server.fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Asset space/does-not-exist not found");
    expect(server.requests).toHaveLength(1);
  });

  test("usage errors (exit 2) before any request: reference, no file, missing, empty and duplicate files, key", async () => {
    const { dir, paths } = files({ "a.png": "a", "empty.png": "" });
    mkdirSync(join(dir, "folder"));
    const a = paths["a.png"] ?? "";
    const server = setServer();
    for (const [argv, message] of [
      [["set", "add"], "set add takes the candidate set"],
      [["set", "add", "space/run-1"], "at least one file"],
      [["set", "add", "run-1", a], 'Expected an asset reference like "project/asset"'],
      [["set", "add", "space/run-1", join(dir, "missing.png")], "is not a file"],
      [["set", "add", "space/run-1", join(dir, "folder")], "is not a file"],
      [["set", "add", "space/run-1", paths["empty.png"] ?? ""], "is empty"],
      [["set", "add", "space/run-1", a, join(dir, ".", "a.png")], "is given twice"],
      [
        ["set", "add", "space/run-1", a, "--idempotency-key", "with spaces"],
        "--idempotency-key must be",
      ],
      [
        ["set", "add", "space/run-1", a, "--idempotency-key", "x".repeat(250)],
        "--idempotency-key must be 1 to 249",
      ],
    ] as const) {
      const result = await kiste([...argv], { env, fetch: server.fetch });
      expect(result.code, argv.join(" ")).toBe(2);
      expect(result.stderr).toContain(message);
    }
    expect(server.requests).toEqual([]);
  });

  test("the token appears in no output, even if the server quotes it", async () => {
    const { paths } = files({ "a.png": "a" });
    const server = setServer({
      onCandidates: () =>
        json({ error: { code: "boom", message: `broken: Bearer ${TOKEN}` } }, 500),
    });
    for (const extra of [[], ["--json"]]) {
      const result = await kiste(["set", "add", "space/run-1", paths["a.png"] ?? "", ...extra], {
        env,
        fetch: server.fetch,
      });
      expect(result.code).toBe(1);
      expect(result.stdout + result.stderr).toContain("HTTP 500");
      expect(result.stdout + result.stderr).not.toContain(TOKEN);
    }
  });

  // Windows does not allow control characters in file names.
  test.skipIf(process.platform === "win32")(
    "file names with control characters reach the output only escaped",
    async () => {
      const esc = "\u001b";
      const { dir } = files({});
      const name = `image${esc}[2J.png`;
      writeFileSync(join(dir, name), "x");
      const server = setServer();
      const result = await kiste(["set", "add", "space/run-1", join(dir, name)], {
        env,
        fetch: server.fetch,
      });
      expect(result.code).toBe(0);
      expect(result.stdout + result.stderr).not.toContain(esc);
      expect(result.stdout).toContain("image [2J.png");
    },
  );

  // Every run pushes about 50 MB through the fake; 60 s instead of Vitest's 5 s, because the CI runner is slow.
  test("a file over 50 MB is uploaded resumably (tus); after Ctrl+C the same command continues at the server's offset", {
    timeout: 60_000,
  }, async () => {
    const dir = tempDir();
    const big = join(dir, "large.png");
    // A sparse file just over the limit: creating it costs nothing, reading it yields zeros.
    writeFileSync(big, "");
    truncateSync(big, DIRECT_UPLOAD_LIMIT + 1);
    const tus = tusRoutes();
    const server = setServer({ routes: tus.routes });
    const controller = new AbortController();
    tus.hooks.onPatch = (n) => {
      if (n === 2) controller.abort();
    };
    const argv = ["set", "add", "space/run-1", big, "--idempotency-key", "run-3"];
    const first = await kiste(argv, { dir, env, fetch: server.fetch, signal: controller.signal });
    expect(first.code).toBe(1);
    expect(first.stderr).toContain("kiste: Cancelled");
    expect(only(server.requests, "POST", CANDIDATES)).toHaveLength(0);

    tus.hooks.onPatch = () => {};
    const from = server.requests.length;
    const second = await kiste(argv, { dir, env, fetch: server.fetch });
    expect(second.code).toBe(0);
    expect(second.stderr).toBe(
      "Adding 1 file to space/run-1…\nUploading large.png (50 MB)…\nResuming the earlier upload of large.png…\n",
    );
    const uploads = server.requests.slice(from).filter((r) => r.path.startsWith(`${API}/uploads`));
    // No new upload, and it continues at 16 MiB (the server has two chunks of 8 MiB).
    expect(uploads.map((r) => r.method)).not.toContain("POST");
    expect(uploads[0]?.method).toBe("HEAD");
    expect(uploads.filter((r) => r.method === "PATCH")[0]?.headers.get("upload-offset")).toBe(
      String(16 * 1024 * 1024),
    );
    expect(only(server.requests, "POST", CANDIDATES)).toHaveLength(1);
    expect(server.candidates.size).toBe(1);
  });

  describe("large files: lines when the transfer begins, a hint for a rejected state", {
    timeout: 60_000,
  }, () => {
    /** A sparse file just over 50 MB in `dir`. */
    function bigFile(dir: string, name: string) {
      const path = join(dir, name);
      writeFileSync(path, "");
      truncateSync(path, DIRECT_UPLOAD_LIMIT + 1);
      return path;
    }

    /** A first run that ends with Ctrl+C after the second chunk (the server then has 16 MiB). */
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

    test("two large files: the second one's line only after the first one's last request; small files without a line", async () => {
      const dir = tempDir();
      const a = bigFile(dir, "a.bin");
      const b = bigFile(dir, "b.bin");
      const small = join(dir, "small.png");
      writeFileSync(small, "small");
      const tus = tusRoutes();
      const server = setServer({ routes: tus.routes });
      const result = await kiste(["set", "add", "space/run-1", a, small, b], {
        dir,
        env,
        fetch: server.fetch,
      });
      expect(result.code).toBe(0);
      expect(result.stderr).toBe(
        "Adding 3 files to space/run-1…\nUploading a.bin (50 MB)…\nUploading b.bin (50 MB)…\n",
      );
      const { timeline } = result;
      const at = (entry: string) => timeline.indexOf(entry);
      const lastOf = (entry: string) => timeline.lastIndexOf(entry);
      const lineA = at("stderr: Uploading a.bin (50 MB)…");
      const lineB = at("stderr: Uploading b.bin (50 MB)…");
      // a.bin is upload u1, b.bin upload u2; the small file goes in between in a PUT.
      expect(at("stderr: Adding 3 files to space/run-1…")).toBeLessThan(lineA);
      expect(lineA).toBeLessThan(at(`POST ${API}/uploads`));
      expect(lineB).toBeGreaterThan(lastOf(`PATCH ${API}/uploads/u1`));
      expect(lineB).toBeGreaterThan(at(`PUT ${API}/blobs`));
      expect(lineB).toBeLessThan(lastOf(`POST ${API}/uploads`));
      expect(lineB).toBeLessThan(at(`PATCH ${API}/uploads/u2`));
      expect(server.candidates.size).toBe(3);
    });

    test("if the server forgot the upload (404 on the HEAD), it starts anew; still exactly one line per file", async () => {
      const dir = tempDir();
      const big = bigFile(dir, "large.png");
      const tus = tusRoutes();
      const server = setServer({ routes: tus.routes });
      const argv = ["set", "add", "space/run-1", big];
      await interrupted(server, tus, dir, argv);
      tus.uploads.clear();
      const from = server.requests.length;

      const result = await kiste(argv, { dir, env, fetch: server.fetch });
      expect(result.code).toBe(0);
      expect(result.stderr).toBe(
        "Adding 1 file to space/run-1…\nUploading large.png (50 MB)…\nResuming the earlier upload of large.png…\n",
      );
      const uploads = server.requests
        .slice(from)
        .filter((r) => r.path.startsWith(`${API}/uploads`));
      expect(uploads.slice(0, 2).map((r) => r.method)).toEqual(["HEAD", "POST"]);
      expect(server.candidates.size).toBe(1);
    });

    test("if the server rejects the saved URL (403): hint, state forgotten, the next run starts from the beginning", async () => {
      const dir = tempDir();
      const big = bigFile(dir, "large.png");
      const tus = tusRoutes();
      const server = setServer({ routes: tus.routes });
      const argv = ["set", "add", "space/run-1", big, "--idempotency-key", "run-5"];
      await interrupted(server, tus, dir, argv);
      tus.hooks.headStatus = 403;

      const rejected = await kiste(argv, { dir, env, fetch: server.fetch });
      expect(rejected.code).toBe(1);
      expect(rejected.stderr).toContain(
        "Not allowed (HTTP 403): No. The earlier upload of large.png could not be continued; the next run starts it from the beginning.",
      );
      expect(existsSync(rejected.stateFile ?? "")).toBe(false);

      // With --json the sentence is in error.message; the state is forgotten, so first a new cancelled run.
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

    test("no hint without a saved state (403 on POST /uploads)", async () => {
      const dir = tempDir();
      const big = bigFile(dir, "large.png");
      const tus = tusRoutes();
      const server = setServer({
        routes: {
          ...tus.routes,
          [`POST ${API}/uploads`]: () => json({ error: { code: "forbidden", message: "No" } }, 403),
        },
      });
      const result = await kiste(["set", "add", "space/run-1", big], {
        dir,
        env,
        fetch: server.fetch,
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("Not allowed (HTTP 403)");
      expect(result.stderr).not.toContain(HINT);
    });

    test("no hint if the error only comes after the resumed, complete upload (422 on creation)", async () => {
      const dir = tempDir();
      const big = bigFile(dir, "large.png");
      const tus = tusRoutes();
      const server = setServer({
        routes: tus.routes,
        onCandidates: () => json({ error: { code: "validation_failed", message: "Invalid" } }, 422),
      });
      const argv = ["set", "add", "space/run-1", big];
      await interrupted(server, tus, dir, argv);

      const result = await kiste(argv, { dir, env, fetch: server.fetch });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("Resuming the earlier upload of large.png…");
      expect(result.stderr).toContain("Invalid");
      expect(result.stderr).not.toContain(HINT);
      expect(tus.uploads.get("u1")?.offset).toBe(DIRECT_UPLOAD_LIMIT + 1);
      expect(existsSync(result.stateFile ?? "")).toBe(false);
    });
  });
});

describe("set promote", () => {
  test("maps candidate numbers to IDs across the set's pages, in the order of the command line", async () => {
    const server = setServer({ existing: 450 });
    const result = await kiste(
      [
        "set",
        "promote",
        "space/run-1",
        "450",
        "3",
        "250",
        "--new",
        "Anchor",
        "--idempotency-key",
        "k-1",
      ],
      { env, fetch: server.fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Kept candidates 450, 3, 250 of space/run-1 as space/new, versions 1, 2, 3.\n",
    );
    // Three pages of 200, the cursor is the number of the last candidate of the page before.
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
      target: { kind: "new-asset", name: "Anchor" },
    });
  });

  test("pages only as far as necessary", async () => {
    const server = setServer({ existing: 450 });
    const result = await kiste(["set", "promote", "space/run-1", "7", "--new", "Anchor"], {
      env,
      fetch: server.fetch,
    });
    expect(result.code).toBe(0);
    expect(only(server.requests, "GET", `${API}/candidate-sets/s1`)).toHaveLength(1);
    expect(result.stdout).toBe("Kept candidate 7 of space/run-1 as space/new, version 1.\n");
  });

  test("an unknown number: exit 2, nothing kept, all known and unknown numbers checked", async () => {
    const server = setServer({ existing: 450 });
    const result = await kiste(
      ["set", "promote", "space/run-1", "3", "451", "999", "--new", "Anchor"],
      {
        env,
        fetch: server.fetch,
      },
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(
      'kiste: space/run-1 has no candidate 451, 999. Nothing was kept. The numbers are in the output of "kiste show space/run-1".\n',
    );
    expect(only(server.requests, "POST", `${API}/candidate-sets/s1/promote`)).toHaveLength(0);
    const machine = await kiste(["set", "promote", "space/run-1", "451", "--new", "x", "--json"], {
      env,
      fetch: server.fetch,
    });
    expect(JSON.parse(machine.stdout).error.code).toBe("usage");
    expect(machine.stderr).toBe("");
  });

  test("--json prints {asset, versions}; the target is always a new asset", async () => {
    const server = setServer({ existing: 5 });
    const result = await kiste(
      ["set", "promote", "space/run-1", "2", "4", "--new", "Anchor", "--json"],
      { env, fetch: server.fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const parsed = JSON.parse(result.stdout);
    expect(Object.keys(parsed)).toEqual(["asset", "versions"]);
    const post = only(server.requests, "POST", `${API}/candidate-sets/s1/promote`)[0];
    expect(jsonBody(post).target).toEqual({ kind: "new-asset", name: "Anchor" });
    expect(post?.headers.get("idempotency-key")).toMatch(/^[0-9a-f]{32}$/);
  });

  test("--asset no longer exists (ADR 0020): exit 2 with a message on what applies instead, before any request", async () => {
    const server = setServer({ existing: 5 });
    for (const argv of [
      ["set", "promote", "space/run-1", "2", "--asset", "space/anchor"],
      // Also together with --new and without numbers: the message about --asset first.
      ["set", "promote", "space/run-1", "2", "--new", "x", "--asset", "space/anchor"],
      ["set", "promote", "--asset", "space/anchor"],
    ]) {
      const result = await kiste(argv, { env, fetch: server.fetch });
      expect(result.code, argv.join(" ")).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe(
        "kiste: set promote has no --asset any more: a candidate goes into an existing asset only as the agent's favorite (kiste set favorite <project/set> <number>, into the set's target) or as a human's pick. To keep candidates as an asset of their own, use --new <name>. Nothing was kept.\n",
      );
    }
    const machine = await kiste(
      ["set", "promote", "space/run-1", "2", "--asset", "space/anchor", "--json"],
      { env, fetch: server.fetch },
    );
    expect(JSON.parse(machine.stdout).error.code).toBe("usage");
    expect(server.requests).toEqual([]);
    // The help of set promote no longer names it (set built has its own --asset, ADR 0021).
    const help = await kiste(["set", "--help"]);
    const promoteHelp = help.stdout.slice(help.stdout.indexOf("\nset promote "));
    expect(promoteHelp).toContain("set promote <project/set> <number…> --new <name>");
    expect(promoteHelp).not.toContain("--asset");
  });

  test("a normal asset instead of a set: exit 1 with a hint to `kiste push`", async () => {
    const server = setServer({ existing: 5 });
    const result = await kiste(["set", "promote", "space/anchor", "1", "--new", "x"], {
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

  test("usage errors (exit 2) before any request", async () => {
    const server = setServer({ existing: 5 });
    const many = Array.from({ length: 101 }, (_, i) => String(i + 1));
    for (const [argv, message] of [
      [["set", "promote"], "takes the candidate set"],
      [["set", "promote", "space/run-1", "--new", "x"], "at least one candidate number"],
      [["set", "promote", "space/run-1", "1"], "Say how to name the new asset: --new <name>."],
      [["set", "promote", "space/run-1", "one", "--new", "x"], 'whole numbers from 1, not "one"'],
      [["set", "promote", "space/run-1", "0", "--new", "x"], 'not "0"'],
      [["set", "promote", "space/run-1", "-1", "--new", "x"], "Unknown option"],
      [["set", "promote", "space/run-1", "1.5", "--new", "x"], 'not "1.5"'],
      [["set", "promote", "space/run-1", "2", "2", "--new", "x"], "Candidate 2 is given twice"],
      [["set", "promote", "space/run-1", ...many, "--new", "x"], "At most 100 candidates"],
      [["set", "promote", "space/run-1", "1", "--new", " "], "--new needs a name"],
      [["set", "promote", "space/run-1", "1", "--asset", "anchor"], "has no --asset any more"],
      [
        ["set", "promote", "space/run-1", "1", "--new", "x", "--idempotency-key", "a b"],
        "--idempotency-key must be",
      ],
    ] as const) {
      const result = await kiste([...argv], { env, fetch: server.fetch });
      expect(result.code, argv.join(" ")).toBe(2);
      expect(result.stderr).toContain(message);
    }
    expect(server.requests).toEqual([]);
  });

  test("the answer gets lost: the same call with the same key, nothing is created twice", async () => {
    let promotes = 0;
    const server = setServer({
      existing: 3,
      onPromote: () => {
        // The server has kept them, the answer never arrives: first attempt.
        if (++promotes === 1) throw new TypeError("fetch failed");
        return undefined;
      },
    });
    const result = await withFakeTime(() =>
      kiste(["set", "promote", "space/run-1", "1", "--new", "Anchor"], {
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

  test("the server is gone for good: the hint names the key; not with a key of one's own", async () => {
    const server = setServer({
      existing: 3,
      onPromote: () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      },
    });
    const result = await withFakeTime(() =>
      kiste(["set", "promote", "space/run-1", "1", "--new", "Anchor", "--json"], {
        env,
        fetch: server.fetch,
      }),
    );
    expect(result.code).toBe(1);
    const key = only(server.requests, "POST", `${API}/candidate-sets/s1/promote`)[0]?.headers.get(
      "idempotency-key",
    );
    expect(JSON.parse(result.stdout).error.message).toBe(
      `Cannot connect to ${SERVER} (ECONNRESET). Run the same command again with --idempotency-key ${key} to be sure nothing is kept twice.`,
    );
    const given = await withFakeTime(() =>
      kiste(
        ["set", "promote", "space/run-1", "1", "--new", "Anchor", "--idempotency-key", "my-run"],
        { env, fetch: server.fetch },
      ),
    );
    expect(given.stderr).toBe(`kiste: Cannot connect to ${SERVER} (ECONNRESET)\n`);
  });

  test("after Ctrl+C or a timeout the hint is there too: a new run without the key would get “already kept”", async () => {
    const controller = new AbortController();
    const hanging = setServer({
      existing: 3,
      onPromote: () => {
        controller.abort();
        return new Promise<Response>(() => {});
      },
    });
    const cancelled = await kiste(["set", "promote", "space/run-1", "1", "--new", "Anchor"], {
      env,
      fetch: hanging.fetch,
      signal: controller.signal,
    });
    expect(cancelled.code).toBe(1);
    expect(cancelled.stderr).toMatch(
      /^kiste: Cancelled\. Run the same command again with --idempotency-key [0-9a-f]{32} to be sure nothing is kept twice\.\n$/,
    );

    // A call's deadline (30 s) cannot be waited for in the test; the error `fetch` throws for it is enough.
    const timedOut = setServer({
      existing: 3,
      onPromote: () => {
        throw new DOMException("The operation timed out", "TimeoutError");
      },
    });
    const late = await kiste(["set", "promote", "space/run-1", "1", "--new", "Anchor"], {
      env,
      fetch: timedOut.fetch,
    });
    expect(late.code).toBe(1);
    expect(late.stderr).toMatch(
      /^kiste: .* did not answer in time\. Run the same command again with --idempotency-key [0-9a-f]{32} to be sure/,
    );

    // With a key of their own the caller already knows it.
    const given = await kiste(
      ["set", "promote", "space/run-1", "1", "--new", "Anchor", "--idempotency-key", "my-run"],
      { env, fetch: timedOut.fetch },
    );
    expect(given.stderr).toMatch(/^kiste: .* did not answer in time\n$/);
  });

  test("a server that repeats the same cursor does not make the search for candidate numbers page forever", async () => {
    const { fetch, requests } = setServer({
      existing: 3,
      routes: {
        [`GET ${API}/candidate-sets/s1`]: () =>
          json({ ...SET, candidates: [candidate(1, "a.png")], nextCursor: "always" }),
      },
    });
    const result = await kiste(["set", "promote", "space/run-1", "5", "--new", "Anchor"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      `kiste: ${SERVER} sent the same page cursor twice. Try again later.\n`,
    );
    // The first page and the second with the cursor; the third would come with the same one and is not fetched.
    expect(only(requests, "GET", `${API}/candidate-sets/s1`)).toHaveLength(2);
    expect(only(requests, "POST", `${API}/candidate-sets/s1/promote`)).toHaveLength(0);
  });

  test("a candidate already kept: the server's message, exit 1, no hint about a new run", async () => {
    const server = setServer({
      existing: 3,
      onPromote: () =>
        json({ error: { code: "conflict", message: "Already kept: candidate 1" } }, 409),
    });
    const result = await kiste(["set", "promote", "space/run-1", "1", "--new", "Anchor"], {
      env,
      fetch: server.fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(`kiste: ${SERVER} answered HTTP 409: Already kept: candidate 1\n`);
  });

  test.each([
    [
      ["--new", "Anchor"],
      "set_archived",
      "The candidate set is archived. Restore it in the web UI first.",
    ],
  ])(
    "archived (%j): an understandable message instead of the server's sentence, the code stays for --json",
    async (target, code, text) => {
      const server = setServer({
        existing: 3,
        onPromote: () => json({ error: { code, message: "This is archived" } }, 409),
      });
      const args = ["set", "promote", "space/run-1", "1", ...target];
      const result = await kiste(args, { env, fetch: server.fetch });
      expect(result.code).toBe(1);
      expect(result.stderr).toBe(`kiste: ${text} (HTTP 409)\n`);
      const machine = await kiste([...args, "--json"], { env, fetch: server.fetch });
      expect(JSON.parse(machine.stdout).error.code).toBe(code);
    },
  );

  test("the token appears in no output, even if the server quotes it", async () => {
    const server = setServer({
      existing: 3,
      onPromote: () => json({ error: { code: "boom", message: `broken: Bearer ${TOKEN}` } }, 500),
    });
    for (const extra of [[], ["--json"]]) {
      const result = await kiste(["set", "promote", "space/run-1", "1", "--new", "x", ...extra], {
        env,
        fetch: server.fetch,
      });
      expect(result.stdout + result.stderr).toContain("HTTP 500");
      expect(result.stdout + result.stderr).not.toContain(TOKEN);
    }
  });
});

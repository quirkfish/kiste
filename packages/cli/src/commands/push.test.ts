import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Asset } from "@quirkfish/kiste-api";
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
  tempDir,
  VERSION,
  withFakeTime,
} from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

/**
 * A server that accepts blobs by their hash (`PUT /blobs`), answers `GET /assets/by-ref` for `asset` and creates
 * versions or assets. `onCreate` intervenes in the creation (e.g. with a lost answer).
 */
function pushServer(
  options: {
    asset?: Asset;
    onCreate?: (request: Recorded, n: number) => Response | Promise<Response> | undefined;
  } = {},
) {
  const { asset = ASSET, onCreate } = options;
  let creates = 0;
  const create = (request: Recorded, respond: (body: Record<string, unknown>) => Response) => {
    const early = onCreate?.(request, ++creates);
    return early ?? respond(JSON.parse(request.body.toString()));
  };
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: (r) =>
      r.query.get("ref") === asset.ref
        ? json(asset)
        : json({ error: { code: "not_found", message: "Asset not found" } }, 404),
    [`PUT ${API}/blobs`]: (r) =>
      json(
        { sha256: sha256Of(r.body), size: r.body.length, mime: r.headers.get("content-type") },
        201,
      ),
    [`POST ${API}/assets/${asset.id}/versions`]: (r) =>
      create(r, (body) => json({ ...VERSION, number: 3, ...body }, 201)),
    [`POST ${API}/assets`]: (r) =>
      create(r, (body) =>
        json(
          {
            ...ASSET,
            ref: "space/new",
            slug: "new",
            url: `${SERVER}/p/space/a/new`,
            currentVersion: 1,
            name: body.name,
            description: body.description ?? "",
            tags: body.tags ?? [],
          },
          201,
        ),
      ),
  });
}

/** Files in a temp directory that disappears after the test; returns the paths. */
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

const jsonBody = (request: Recorded | undefined) => JSON.parse(request?.body.toString() ?? "null");
const only = (requests: Recorded[], method: string, path: string) =>
  requests.filter((r) => r.method === method && r.path === path);

describe("push --asset", () => {
  test("uploads the file and creates a version: hash, role, note, metadata, provenance", async () => {
    const { paths, dir } = files({
      "anchor.png": "PNG-Bytes",
      "meta.json": '{"tool": "blender"}',
    });
    const { fetch, requests } = pushServer();
    const result = await kiste(
      [
        "push",
        paths["anchor.png"] ?? "",
        "--asset",
        "space/anchor",
        "--note",
        "bigger",
        "--meta",
        '{"seed": 7}',
        "--provenance",
        `@${join(dir, "meta.json")}`,
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Pushed anchor.png to space/anchor as version 3 (9 B)\nWeb UI: http://kiste.test:3000/p/space/a/anchor\n",
    );
    expect(result.stderr).toBe("Uploading anchor.png (9 B)…\n");

    // First the asset via the reference, then the blob with the MIME type from the extension, then the version.
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET ${API}/assets/by-ref`,
      `PUT ${API}/blobs`,
      `POST ${API}/assets/a1/versions`,
    ]);
    expect(requests[0]?.query.get("ref")).toBe("space/anchor");
    expect(requests[1]?.headers.get("content-type")).toBe("image/png");
    expect(requests[1]?.body.toString()).toBe("PNG-Bytes");
    expect(jsonBody(requests[2])).toEqual({
      // The declared type goes along: the blob may carry the type of an earlier upload (#31).
      files: [
        { path: "anchor.png", sha256: sha256Of("PNG-Bytes"), role: "main", mime: "image/png" },
      ],
      note: "bigger",
      metadata: { seed: 7 },
      provenance: { tool: "blender" },
    });
    for (const request of requests) {
      expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
  });

  test("a model without thumb-256: the server's warning goes to stderr with what to do", async () => {
    const { paths } = files({ "ship.glb": "glTF-Bytes" });
    const { fetch } = pushServer({
      onCreate: (r) =>
        json(
          {
            ...VERSION,
            number: 3,
            ...JSON.parse(r.body.toString()),
            warnings: [{ code: "model_without_thumbnail" }],
          },
          201,
        ),
    });
    const result = await kiste(["push", paths["ship.glb"] ?? "", "--asset", "space/anchor"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toContain(
      "warning: ship.glb is a 3D model without a thumb-256 rendition.",
    );
    expect(result.stderr).toContain("--rendition thumb-256=<file>");
  });

  test("--json: the created version as the API returns it; stderr stays empty", async () => {
    const { paths } = files({ "anchor.glb": "GLB" });
    const { fetch } = pushServer();
    const result = await kiste(
      ["push", paths["anchor.glb"] ?? "", "--asset", "space/anchor", "--json"],
      {
        env,
        fetch,
      },
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ...VERSION,
      number: 3,
      files: [{ path: "anchor.glb", sha256: sha256Of("GLB"), role: "main" }],
    });
    expect(result.stderr).toBe("");
  });

  test("--quiet: no output, only the exit code", async () => {
    const { paths } = files({ "a.txt": "x" });
    const result = await kiste(
      ["push", paths["a.txt"] ?? "", "--asset", "space/anchor", "--quiet"],
      {
        env,
        fetch: pushServer().fetch,
      },
    );
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
  });

  test("a .blend with --rendition preview-glb=…: both files uploaded, the rendition with its hash on the version", async () => {
    const { paths } = files({ "model.blend": "BLENDER-v400", "preview.glb": "glTF-Bytes" });
    const { fetch, requests } = pushServer();
    const result = await kiste(
      [
        "push",
        paths["model.blend"] ?? "",
        "--asset",
        "space/anchor",
        "--rendition",
        `preview-glb=${paths["preview.glb"]}`,
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Renditions: preview-glb");

    const uploads = only(requests, "PUT", `${API}/blobs`);
    expect(uploads.map((u) => [u.headers.get("content-type"), u.body.toString()])).toEqual([
      ["model/gltf-binary", "glTF-Bytes"],
      ["application/x-blender", "BLENDER-v400"],
    ]);
    const created = jsonBody(requests.at(-1));
    expect(created.files).toEqual([
      {
        path: "model.blend",
        sha256: sha256Of("BLENDER-v400"),
        role: "main",
        mime: "application/x-blender",
      },
    ]);
    expect(created.renditions).toEqual([
      { kind: "preview-glb", sha256: sha256Of("glTF-Bytes"), mime: "model/gltf-binary" },
    ]);
  });

  test("a candidate set aborts with a hint to `kiste set add`: exit 1, nothing uploaded", async () => {
    const set = { ...ASSET, kind: "candidate_set", ref: "space/drafts", currentVersion: null };
    const { fetch, requests } = pushServer({ asset: set as Asset });
    const { paths } = files({ "a.png": "x" });
    const result = await kiste(["push", paths["a.png"] ?? "", "--asset", "space/drafts"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("space/drafts is a candidate set");
    expect(result.stderr).toContain('"kiste set add"');
    expect(result.stderr).toContain("Nothing was uploaded");
    // Only resolving the reference: no PUT, no POST.
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([`GET ${API}/assets/by-ref`]);

    const machine = await kiste(
      ["push", paths["a.png"] ?? "", "--asset", "space/drafts", "--json"],
      { env, fetch },
    );
    expect(machine.code).toBe(1);
    expect(JSON.parse(machine.stdout).error.code).toBe("candidate_set");
    expect(machine.stderr).toBe("");
  });

  test("an unknown asset: exit 1 with a clear message, nothing uploaded", async () => {
    const { fetch, requests } = pushServer();
    const { paths } = files({ "a.png": "x" });
    const result = await kiste(["push", paths["a.png"] ?? "", "--asset", "space/does-not-exist"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Asset space/does-not-exist not found");
    expect(requests).toHaveLength(1);
  });

  test("the answer to the creation gets lost: the same request with the same Idempotency-Key, the blob uploaded only once", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch, requests } = pushServer({
      // The server created it, the answer never arrives.
      onCreate: (_, n) => {
        if (n === 1) throw new TypeError("fetch failed");
      },
    });
    const result = await withFakeTime(() =>
      kiste(["push", paths["a.png"] ?? "", "--asset", "space/anchor"], { env, fetch }),
    );
    expect(result.code).toBe(0);
    const posts = only(requests, "POST", `${API}/assets/a1/versions`);
    expect(posts).toHaveLength(2);
    const key = posts[0]?.headers.get("idempotency-key");
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(posts[1]?.headers.get("idempotency-key")).toBe(key);
    expect(posts[1]?.body.equals(posts[0]?.body ?? Buffer.alloc(0))).toBe(true);
    expect(only(requests, "PUT", `${API}/blobs`)).toHaveLength(1);
  });

  test("--idempotency-key: a new run after an error sends the same key", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch, requests } = pushServer();
    const argv = [
      "push",
      paths["a.png"] ?? "",
      "--asset",
      "space/anchor",
      "--idempotency-key",
      "run-1",
    ];
    await kiste(argv, { env, fetch });
    await kiste(argv, { env, fetch });
    expect(
      only(requests, "POST", `${API}/assets/a1/versions`).map((r) =>
        r.headers.get("idempotency-key"),
      ),
    ).toEqual(["run-1", "run-1"]);
    // Without one, every run gets its own key.
    await kiste(["push", paths["a.png"] ?? "", "--asset", "space/anchor"], { env, fetch });
    await kiste(["push", paths["a.png"] ?? "", "--asset", "space/anchor"], { env, fetch });
    const keys = only(requests, "POST", `${API}/assets/a1/versions`).map((r) =>
      r.headers.get("idempotency-key"),
    );
    expect(new Set(keys).size).toBe(3);
  });

  test("the same key with different content: an understandable message instead of the server's sentence", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch } = pushServer({
      onCreate: () =>
        json(
          {
            error: {
              code: "idempotency_key_reused",
              message: "Key belongs to a different request",
            },
          },
          422,
        ),
    });
    const result = await kiste(
      ["push", paths["a.png"] ?? "", "--asset", "space/anchor", "--idempotency-key", "k"],
      { env, fetch },
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      "kiste: This idempotency key was already used for a different request. Use a new key for a new upload. (HTTP 422)\n",
    );
    expect(result.stderr).not.toContain("Key belongs");
  });

  test("Ctrl+C: the upload ends with “Cancelled”, exit 1, nothing is created", async () => {
    const { paths } = files({ "a.png": "x" });
    const controller = new AbortController();
    const { fetch, requests } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ASSET),
      // The server never answers the blob; only the cancellation ends the request.
      [`PUT ${API}/blobs`]: () => {
        controller.abort();
        return new Promise<Response>(() => {});
      },
    });
    const result = await kiste(["push", paths["a.png"] ?? "", "--asset", "space/anchor"], {
      env,
      fetch,
      signal: controller.signal,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(
      /^kiste: Cancelled\. Run the same command again with --idempotency-key [0-9a-f]{32} to be sure nothing is created twice\.$/m,
    );
    expect(requests.map((r) => r.method)).toEqual(["GET", "PUT"]);
  });

  test("Ctrl+C or timeout during creation: the message names the key, the request may have arrived", async () => {
    const { paths } = files({ "a.png": "x" });
    for (const [target, created] of [
      [["--asset", "space/anchor"], `${API}/assets/a1/versions`],
      [["--new", "space"], `${API}/assets`],
    ] as const) {
      const controller = new AbortController();
      const { fetch, requests } = pushServer({
        // The server has the request but does not answer before Ctrl+C comes.
        onCreate: () => {
          controller.abort();
          return new Promise<Response>(() => {});
        },
      });
      const cancelled = await kiste(["push", paths["a.png"] ?? "", ...target, "--json"], {
        env,
        fetch,
        signal: controller.signal,
      });
      expect(cancelled.code).toBe(1);
      const [post] = only(requests, "POST", created);
      const key = post?.headers.get("idempotency-key");
      expect(key).toMatch(/^[0-9a-f]{32}$/);
      expect(JSON.parse(cancelled.stdout).error).toEqual({
        code: "cancelled",
        message: `Cancelled. Run the same command again with --idempotency-key ${key} to be sure nothing is created twice.`,
      });
    }

    // A call's deadline cannot be waited for in the test; the error `fetch` throws for it is enough.
    const { fetch } = pushServer({
      onCreate: () => {
        throw new DOMException("The operation timed out", "TimeoutError");
      },
    });
    const late = await kiste(["push", paths["a.png"] ?? "", "--asset", "space/anchor"], {
      env,
      fetch,
    });
    expect(late.code).toBe(1);
    expect(late.stderr).toMatch(
      /^kiste: .* did not answer in time\. Run the same command again with --idempotency-key [0-9a-f]{32} to be sure nothing is created twice\.$/m,
    );

    // With a key of their own the caller already knows it: no hint.
    const controller = new AbortController();
    const given = pushServer({
      onCreate: () => {
        controller.abort();
        return new Promise<Response>(() => {});
      },
    });
    const own = await kiste(
      ["push", paths["a.png"] ?? "", "--asset", "space/anchor", "--idempotency-key", "my-run"],
      { env, fetch: given.fetch, signal: controller.signal },
    );
    expect(own.stderr).toContain("kiste: Cancelled\n");
    expect(own.stderr).not.toContain("--idempotency-key");
  });

  test("--json names the server's code as serverCode, also after the CLI's own messages", async () => {
    const { paths } = files({ "a.png": "x" });
    const scope = pushServer({
      onCreate: () =>
        json(
          { error: { code: "insufficient_scope", message: "The token lacks the scope 'write'" } },
          403,
        ),
    });
    const forbidden = await kiste(
      ["push", paths["a.png"] ?? "", "--asset", "space/anchor", "--json"],
      { env, fetch: scope.fetch },
    );
    expect(JSON.parse(forbidden.stdout).error).toEqual({
      code: "forbidden",
      message: "Not allowed (HTTP 403): The token lacks the scope 'write'",
      serverCode: "insufficient_scope",
    });
    // 404 when creating an asset gets a message of its own; the server's code stays.
    const missing = pushServer({
      onCreate: () => json({ error: { code: "not_found", message: "Project not found" } }, 404),
    });
    const unknown = await kiste(["push", paths["a.png"] ?? "", "--new", "nope", "--json"], {
      env,
      fetch: missing.fetch,
    });
    expect(JSON.parse(unknown.stdout).error).toEqual({
      code: "not_found",
      message: "Project nope not found. Check the project slug and that your token may use it.",
      serverCode: "not_found",
    });
    // Without a code from the server (a proxy's page) there is no serverCode.
    const proxy = pushServer({
      onCreate: () => new Response("<html>Proxy</html>", { status: 500 }),
    });
    const failed = await kiste(
      ["push", paths["a.png"] ?? "", "--asset", "space/anchor", "--json"],
      {
        env,
        fetch: proxy.fetch,
      },
    );
    expect(JSON.parse(failed.stdout).error).toEqual({
      code: "server",
      message: `${SERVER} answered HTTP 500`,
    });
  });

  test("the token appears in no output, even if the server quotes it", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch } = pushServer({
      onCreate: () => json({ error: { code: "boom", message: `broken: Bearer ${TOKEN}` } }, 500),
    });
    for (const extra of [[], ["--json"]]) {
      const result = await kiste(
        ["push", paths["a.png"] ?? "", "--asset", "space/anchor", ...extra],
        {
          env,
          fetch,
        },
      );
      expect(result.code).toBe(1);
      expect(result.stdout + result.stderr).toContain("HTTP 500");
      expect(result.stdout + result.stderr).not.toContain(TOKEN);
    }
  });

  test("the server is gone for good: after the budget (7 attempts) exit 1 with the reason and the key for a new run", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch, requests } = pushServer({
      // Every answer to the creation gets lost; nobody knows whether the server created it.
      onCreate: () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      },
    });
    const result = await withFakeTime(() =>
      kiste(["push", paths["a.png"] ?? "", "--asset", "space/anchor", "--json"], { env, fetch }),
    );
    expect(result.code).toBe(1);
    const posts = only(requests, "POST", `${API}/assets/a1/versions`);
    expect(posts).toHaveLength(7);
    const key = posts[0]?.headers.get("idempotency-key");
    expect(new Set(posts.map((r) => r.headers.get("idempotency-key")))).toEqual(new Set([key]));
    expect(JSON.parse(result.stdout).error).toEqual({
      code: "network",
      message: `Cannot connect to ${SERVER} (ECONNRESET). Run the same command again with --idempotency-key ${key} to be sure nothing is created twice.`,
    });
    expect(result.stderr).toBe("");

    // With a key of their own the caller already knows it: no hint.
    const given = await withFakeTime(() =>
      kiste(
        ["push", paths["a.png"] ?? "", "--asset", "space/anchor", "--idempotency-key", "my-run"],
        { env, fetch },
      ),
    );
    expect(given.stderr).toContain(`Cannot connect to ${SERVER} (ECONNRESET)`);
    expect(given.stderr).not.toContain("--idempotency-key");
  });

  test("if the message already ends with a full stop, the hint follows without a second one", async () => {
    const { paths } = files({ "a.png": "x" });
    // No JSON but a proxy's page: a protocol error that is retried.
    const { fetch } = pushServer({
      onCreate: () => new Response("<html>Proxy</html>", { status: 200 }),
    });
    const result = await withFakeTime(() =>
      kiste(["push", paths["a.png"] ?? "", "--asset", "space/anchor"], { env, fetch }),
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      `${SERVER} did not answer like a Kiste server. Check the server URL. Run the same command again with --idempotency-key `,
    );
    expect(result.stderr).not.toContain("..");
  });

  test("a final error (here 422) gets no hint about a new run", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch } = pushServer({
      onCreate: () => json({ error: { code: "invalid", message: "Invalid" } }, 422),
    });
    const result = await kiste(["push", paths["a.png"] ?? "", "--asset", "space/anchor"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("HTTP 422: Invalid");
    expect(result.stderr).not.toContain("--idempotency-key");
  });
});

describe("push --new", () => {
  test("creates asset and first version in one call; the name comes from the file name", async () => {
    const { paths } = files({ "hull.v2.glb": "GLB" });
    const { fetch, requests } = pushServer();
    const result = await kiste(["push", paths["hull.v2.glb"] ?? "", "--new", "space"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Created space/new from hull.v2.glb (3 B), version 1\nWeb UI: http://kiste.test:3000/p/space/a/new\n",
    );
    // No resolving of a reference: one call after the blob.
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `PUT ${API}/blobs`,
      `POST ${API}/assets`,
    ]);
    expect(requests[1]?.headers.get("idempotency-key")).toMatch(/^[0-9a-f]{32}$/);
    expect(jsonBody(requests[1])).toEqual({
      project: "space",
      name: "hull.v2",
      version: {
        files: [
          { path: "hull.v2.glb", sha256: sha256Of("GLB"), role: "main", mime: "model/gltf-binary" },
        ],
      },
    });
  });

  test("--name, --note, --rendition and --json", async () => {
    const { paths } = files({ "m.blend": "B", "p.glb": "G" });
    const { fetch, requests } = pushServer();
    const result = await kiste(
      [
        "push",
        paths["m.blend"] ?? "",
        "--new",
        "space",
        "--name",
        "My model",
        "--note",
        "erste",
        "--rendition",
        `preview-glb=${paths["p.glb"]}`,
        "--json",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ref: "space/new", name: "My model" });
    expect(jsonBody(requests.at(-1))).toMatchObject({
      name: "My model",
      version: {
        note: "erste",
        renditions: [{ kind: "preview-glb", sha256: sha256Of("G") }],
      },
    });
  });

  test("--description and --tag (repeatable): description and tags go to the server with the asset in one call, the tags normalised and without duplicates", async () => {
    const { paths } = files({ "cloud.png": "PNG" });
    const { fetch, requests } = pushServer();
    const result = await kiste(
      [
        "push",
        paths["cloud.png"] ?? "",
        "--new",
        "space",
        "--description",
        "Calm and wide",
        "--tag",
        "Style/Rust",
        "--tag",
        "ship",
        "--tag",
        "style/rust",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Created space/new from cloud.png (3 B), version 1\nWeb UI: http://kiste.test:3000/p/space/a/new\nTags: style/rust, ship\n",
    );
    // One call creates everything: no second call for the tags.
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `PUT ${API}/blobs`,
      `POST ${API}/assets`,
    ]);
    expect(jsonBody(requests[1])).toEqual({
      project: "space",
      name: "cloud",
      description: "Calm and wide",
      tags: ["style/rust", "ship"],
      version: {
        files: [{ path: "cloud.png", sha256: sha256Of("PNG"), role: "main", mime: "image/png" }],
      },
    });
  });

  test("--description @file reads the text from the file; --json shows description and tags of the created asset", async () => {
    const { paths } = files({ "cloud.png": "PNG", "text.md": "Calm and wide\n" });
    const { fetch, requests } = pushServer();
    const result = await kiste(
      [
        "push",
        paths["cloud.png"] ?? "",
        "--new",
        "space",
        "--description",
        `@${paths["text.md"]}`,
        "--tag",
        "ship",
        "--json",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ref: "space/new",
      description: "Calm and wide",
      tags: ["ship"],
    });
    expect(jsonBody(requests.at(-1))).toMatchObject({
      description: "Calm and wide",
      tags: ["ship"],
    });
  });

  test("without --description and --tag both are missing from the call, and there is no Tags line", async () => {
    const { paths } = files({ "cloud.png": "PNG" });
    const { fetch, requests } = pushServer();
    const result = await kiste(["push", paths["cloud.png"] ?? "", "--new", "space"], {
      env,
      fetch,
    });
    expect(result.stdout).not.toContain("Tags:");
    expect(Object.keys(jsonBody(requests.at(-1)))).toEqual(["project", "name", "version"]);
  });

  test("an unknown project: exit 1 with a clear message", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch } = pushServer({
      onCreate: () => json({ error: { code: "not_found", message: "Project not found" } }, 404),
    });
    const result = await kiste(["push", paths["a.png"] ?? "", "--new", "nowhere"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      "Uploading a.png (1 B)…\nkiste: Project nowhere not found. Check the project slug and that your token may use it.\n",
    );
  });

  test("the asset is never created because the server is gone: the hint names the call's key", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch, requests } = pushServer({
      onCreate: () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      },
    });
    const result = await withFakeTime(() =>
      kiste(["push", paths["a.png"] ?? "", "--new", "space"], { env, fetch }),
    );
    expect(result.code).toBe(1);
    const posts = only(requests, "POST", `${API}/assets`);
    expect(posts).toHaveLength(7);
    const key = posts[0]?.headers.get("idempotency-key");
    expect(result.stderr).toContain(
      `Cannot connect to ${SERVER} (ECONNRESET). Run the same command again with --idempotency-key ${key} to be sure`,
    );
  });

  test("the answer to the creation gets lost: the same key, one asset", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch, requests } = pushServer({
      onCreate: (_, n) => {
        if (n === 1) throw new TypeError("fetch failed");
      },
    });
    const result = await withFakeTime(() =>
      kiste(["push", paths["a.png"] ?? "", "--new", "space"], { env, fetch }),
    );
    expect(result.code).toBe(0);
    const posts = only(requests, "POST", `${API}/assets`);
    expect(posts).toHaveLength(2);
    expect(posts[0]?.headers.get("idempotency-key")).toMatch(/^[0-9a-f]{32}$/);
    expect(posts[1]?.headers.get("idempotency-key")).toBe(posts[0]?.headers.get("idempotency-key"));
  });
});

describe("push: usage errors (exit 2, without a request)", () => {
  const dirs = () => {
    const { dir, paths } = files({
      "a.png": "x",
      "empty.png": "",
      "broken.json": "{nope",
      "list.json": "[1]",
    });
    mkdirSync(join(dir, "folder"));
    return { dir, a: paths["a.png"] ?? "", paths };
  };

  test.each([
    ["without a target", (a: string) => ["push", a], /Say where the file goes/],
    ["with both targets", (a: string) => ["push", a, "--asset", "p/a", "--new", "p"], /Say where/],
    [
      "--name without --new",
      (a: string) => ["push", a, "--asset", "p/a", "--name", "x"],
      /--name only goes with --new/,
    ],
    [
      "--description without --new",
      (a: string) => ["push", a, "--asset", "p/a", "--description", "x"],
      /--description only goes with --new/,
    ],
    [
      "--tag without --new",
      (a: string) => ["push", a, "--asset", "p/a", "--tag", "x"],
      /--tag only goes with --new/,
    ],
    [
      "--tag invalid",
      (a: string) => ["push", a, "--new", "p", "--tag", "good", "--tag", "broken?"],
      /--tag: "broken\?" is not a valid tag/,
    ],
    [
      "--tag empty",
      (a: string) => ["push", a, "--new", "p", "--tag", ""],
      /--tag: "" is not a valid tag/,
    ],
    [
      "--description from an unreadable file",
      (a: string) => ["push", a, "--new", "p", "--description", "@/does/not/exist.txt"],
      /--description: cannot read the file/,
    ],
    ["--new empty", (a: string) => ["push", a, "--new", ""], /--new needs the project/],
    ["--new only spaces", (a: string) => ["push", a, "--new", "  "], /--new needs the project/],
    [
      "--name empty",
      (a: string) => ["push", a, "--new", "p", "--name", ""],
      /--name must not be empty/,
    ],
    [
      "--name only whitespace",
      (a: string) => ["push", a, "--new", "p", "--name", " \t"],
      /--name must not be empty/,
    ],
    ["without a file", () => ["push", "--asset", "p/a"], /exactly one argument/],
    ["two files", (a: string) => ["push", a, a, "--asset", "p/a"], /exactly one argument/],
    [
      "reference without a slash",
      (a: string) => ["push", a, "--asset", "anchor"],
      /project\/asset/,
    ],
    [
      "reference with too many parts",
      (a: string) => ["push", a, "--asset", "a/b/c"],
      /project\/asset/,
    ],
    [
      "key with spaces",
      (a: string) => ["push", a, "--asset", "p/a", "--idempotency-key", "a b"],
      /idempotency-key must be/,
    ],
    [
      "rendition without a file",
      (a: string) => ["push", a, "--asset", "p/a", "--rendition", "preview-glb"],
      /<kind>=<file>/,
    ],
    [
      "rendition without a kind",
      (a: string) => ["push", a, "--asset", "p/a", "--rendition", "=x.glb"],
      /<kind>=<file>/,
    ],
    [
      "rendition with an invalid kind",
      (a: string) => ["push", a, "--asset", "p/a", "--rendition", "Preview_GLB=x.glb"],
      /not a valid kind/,
    ],
    [
      "rendition without an existing file",
      (a: string) => [
        "push",
        a,
        "--asset",
        "p/a",
        "--rendition",
        "preview-glb=/does/not/exist.glb",
      ],
      /is not a file/,
    ],
    [
      "the same rendition kind twice",
      (a: string) => [
        "push",
        a,
        "--asset",
        "p/a",
        "--rendition",
        `x=${a}`,
        "--rendition",
        `x=${a}`,
      ],
      /given twice/,
    ],
    [
      "--meta not JSON",
      (a: string) => ["push", a, "--asset", "p/a", "--meta", "{nope"],
      /--meta is not valid JSON/,
    ],
    [
      "--meta not an object",
      (a: string) => ["push", a, "--asset", "p/a", "--meta", "[1]"],
      /must be a JSON object/,
    ],
    [
      "--provenance with an integer above 2^53 (a seed): write it as a string",
      (a: string) => [
        "push",
        a,
        "--asset",
        "p/a",
        "--provenance",
        '{"seed": 18446744073709551615}',
      ],
      /--provenance has the integer 18446744073709551615.*Write such numbers, e\.g\. a seed, as strings/,
    ],
    [
      "--meta with an integer above 2^53, also nested and negative",
      (a: string) => [
        "push",
        a,
        "--asset",
        "p/a",
        "--meta",
        '{"a": {"b": [1, -9007199254740993]}}',
      ],
      /--meta has the integer -9007199254740993/,
    ],
    [
      "--provenance from an unreadable file",
      (a: string) => ["push", a, "--asset", "p/a", "--provenance", "@/does/not/exist.json"],
      /cannot read the file/,
    ],
  ])("%s", async (_, argv, message) => {
    const { a } = dirs();
    const { fetch, requests } = pushServer();
    const result = await kiste(argv(a), { env, fetch });
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(message);
    expect(requests).toEqual([]);
  });

  test("file missing, a directory or empty", async () => {
    const { dir } = dirs();
    const { fetch, requests } = pushServer();
    for (const [path, message] of [
      [join(dir, "missing.png"), /is not a file/],
      [join(dir, "folder"), /is not a file/],
      [join(dir, "empty.png"), /is empty/],
    ] as const) {
      const result = await kiste(["push", path, "--asset", "space/anchor"], { env, fetch });
      expect(result.code).toBe(2);
      expect(result.stderr).toMatch(message);
    }
    expect(requests).toEqual([]);
  });

  test("--meta @file with broken JSON names the file, never the content", async () => {
    const { dir, a } = dirs();
    const result = await kiste(
      ["push", a, "--asset", "p/a", "--meta", `@${join(dir, "broken.json")}`],
      { env },
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("broken.json");
    expect(result.stderr).not.toContain("nope");
  });

  test("large numbers as strings, floating-point numbers and the largest safe integer go through unchanged", async () => {
    const { a } = dirs();
    const { fetch, requests } = pushServer();
    const provenance =
      '{"seed": "18446744073709551615", "cfg": 7.5, "big": 1e30, "max": 9007199254740991}';
    const result = await kiste(["push", a, "--asset", "space/anchor", "--provenance", provenance], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(jsonBody(requests.at(-1)).provenance).toEqual({
      seed: "18446744073709551615",
      cfg: 7.5,
      big: 1e30,
      max: 9007199254740991,
    });
  });

  test("without a login: exit 1, nothing sent", async () => {
    const { a } = dirs();
    const { fetch, requests } = pushServer();
    const result = await kiste(["push", a, "--asset", "space/anchor"], { fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("No server configured");
    expect(requests).toEqual([]);
  });
});

import { ASSET_TYPES, COMMENT_MAX_LENGTH } from "@kiste/core";
import { ANCHOR_KINDS_BY_TYPE } from "@kiste/core/anchors";
import type { Asset, Comment, Version } from "@quirkfish/kiste-api";
import { describe, expect, test } from "vitest";
import {
  ASSET,
  json,
  kiste,
  type Recorded,
  recordingFetch,
  SERVER,
  TOKEN,
  VERSION,
} from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

const SET = {
  ...ASSET,
  id: "s1",
  kind: "candidate_set",
  ref: "space/run-1",
  currentVersion: null,
  status: null,
} as unknown as Asset;

const comment = (overrides: Partial<Comment> = {}): Comment => ({
  id: "c1",
  assetId: "a1",
  versionId: "v2",
  version: 2,
  parentId: null,
  author: null,
  authorRole: null,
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

const bodyOf = (request: Recorded | undefined) => JSON.parse(request?.body.toString() || "null");
const ids = (requests: Recorded[]) => requests.map((r) => `${r.method} ${r.path}`);

/** A version with this main file and this metadata, as `GET /assets/{id}/versions/{n}` returns it. */
const versionOf = (path: string, mime: string, metadata: Version["metadata"] = {}): Version => ({
  ...VERSION,
  files: [{ path, sha256: "a".repeat(64), role: "main", size: 5, mime }],
  metadata,
});
/** An image of 1024 × 768 pixels, as the metadata job records it. */
const IMAGE = versionOf("anchor.png", "image/png", {
  auto: { image: { width: 1024, height: 768, format: "png", hasAlpha: false } },
});

/** A server with the asset `space/anchor`, the set `space/run-1` and the comment routes. */
function commentServer(
  options: {
    onResolve?: (request: Recorded) => Response;
    onCreate?: (request: Recorded) => Response;
    /** The version `GET /assets/{id}/versions/{n}` returns (default: the 3D model of `VERSION`). */
    version?: Version;
    /** The pixels the server reports for the anchor. */
    anchorPx?: Comment["anchorPx"];
  } = {},
) {
  const echo = (r: Recorded) => ({
    version: bodyOf(r).version ?? 2,
    anchor: bodyOf(r).anchor ?? null,
    anchorPx: options.anchorPx ?? null,
  });
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: (r) => {
      const ref = r.query.get("ref");
      if (ref === ASSET.ref) return json(ASSET);
      if (ref === SET.ref) return json(SET);
      return json({ error: { code: "not_found", message: "Asset not found" } }, 404);
    },
    [`POST ${API}/assets/a1/comments`]: (r) =>
      options.onCreate?.(r) ??
      json(comment({ id: "c7", parentId: bodyOf(r).parentId ?? null, ...echo(r) }), 201),
    [`POST ${API}/assets/s1/comments`]: (r) =>
      json(comment({ id: "c8", assetId: "s1", ...echo(r) }), 201),
    [`GET ${API}/assets/a1/versions/*`]: (r) =>
      r.path.endsWith("/9")
        ? json({ error: { code: "not_found", message: "Version not found" } }, 404)
        : json({ ...(options.version ?? VERSION), number: Number(r.path.split("/").pop()) }),
    [`GET ${API}/assets/s1/versions/*`]: (r) =>
      json({ ...(options.version ?? IMAGE), number: Number(r.path.split("/").pop()) }),
    [`GET ${API}/comments/c1`]: () => json(comment()),
    [`GET ${API}/comments/unknown`]: () =>
      json({ error: { code: "not_found", message: "Comment not found" } }, 404),
    [`POST ${API}/comments/c1/*`]: (r) =>
      options.onResolve?.(r) ??
      json(
        comment({
          state: "resolved",
          resolvedInVersion: bodyOf(r)?.version ?? null,
        }),
      ),
  });
}

test("--help says where the thread ids are: in kiste feedback and kiste show --json, not in the text of kiste show", async () => {
  const help = (await kiste(["comment", "--help"])).stdout.replace(/\s+/g, " ");
  expect(help).toContain(
    'Thread ids are in the output of "kiste feedback" and of "kiste show --json"',
  );
  expect(help).toContain('plain "kiste show" does not print them');
});

describe("comment <project/asset> <text>", () => {
  test("comments on the current version: reference via by-ref, then the comment without a version (the server takes the current one)", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "space/anchor", "The rust is **too** orange"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Commented on space/anchor v2 (comment c7).\n");
    expect(result.stderr).toBe("");
    expect(ids(requests)).toEqual([`GET ${API}/assets/by-ref`, `POST ${API}/assets/a1/comments`]);
    expect(bodyOf(requests[1])).toEqual({ body: "The rust is **too** orange" });
    expect(requests[1]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("a text that starts with `-` goes after `--`", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "space/anchor", "--", "- too dark\n- too big"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(bodyOf(requests[1])).toEqual({ body: "- too dark\n- too big" });
    const reply = await kiste(["comment", "--reply", "c1", "--", "-1"], { env, fetch });
    expect(reply.code).toBe(0);
    expect(bodyOf(requests.at(-1))).toEqual({ body: "-1", parentId: "c1" });
  });

  test("--version n comments on that version; --json prints the comment", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "space/anchor", "old", "--version", "1", "--json"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(bodyOf(requests[1])).toEqual({ body: "old", version: 1 });
    expect(JSON.parse(result.stdout)).toMatchObject({ id: "c7", version: 1, state: "open" });
    expect(result.stderr).toBe("");
  });

  test("a candidate set needs the candidate's number: without it an error before sending, with it it goes through", async () => {
    const { fetch, requests } = commentServer();
    const missing = await kiste(["comment", "space/run-1", "Nice"], { env, fetch });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain(
      "space/run-1 has no current version (it is a candidate set). Pass --version <n>.",
    );
    expect(ids(requests)).toEqual([`GET ${API}/assets/by-ref`]);

    const ok = await kiste(["comment", "space/run-1", "Nice", "--version", "3"], { env, fetch });
    expect(ok.code).toBe(0);
    expect(ok.stdout).toBe("Commented on space/run-1 candidate #3 (comment c8).\n");
    expect(bodyOf(requests.at(-1))).toEqual({ body: "Nice", version: 3 });
  });

  test("an unknown asset and an unknown version: exit 1 with a clear message", async () => {
    const { fetch } = commentServer({
      onCreate: () => json({ error: { code: "not_found", message: "Version not found" } }, 404),
    });
    const asset = await kiste(["comment", "space/does-not-exist", "x"], { env, fetch });
    expect(asset.code).toBe(1);
    expect(asset.stderr).toContain("Asset space/does-not-exist not found");
    const version = await kiste(["comment", "space/anchor", "x", "--version", "9"], { env, fetch });
    expect(version.code).toBe(1);
    expect(version.stderr).toBe("kiste: Version 9 of space/anchor not found.\n");
  });
});

describe("comment --reply <id> <text>", () => {
  test("replies in the thread: the asset comes from the comment, the reply carries parentId and no version", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "--reply", "c1", "Will do."], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Replied to thread c1 on version 2 (comment c7).\n");
    expect(ids(requests)).toEqual([`GET ${API}/comments/c1`, `POST ${API}/assets/a1/comments`]);
    expect(bodyOf(requests[1])).toEqual({ body: "Will do.", parentId: "c1" });

    const machine = await kiste(["comment", "--reply", "c1", "Will do.", "--json"], {
      env,
      fetch,
    });
    expect(JSON.parse(machine.stdout)).toMatchObject({ id: "c7", parentId: "c1" });
  });

  test("an unknown thread: exit 1, nothing posted", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "--reply", "unknown", "x"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("kiste: Comment unknown not found.\n");
    expect(ids(requests)).toEqual([`GET ${API}/comments/unknown`]);
  });
});

describe("comment --resolve <id>", () => {
  test("resolves the thread, without a body, if no version is given", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "--resolve", "c1"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Resolved comment c1 on version 2.\n");
    expect(ids(requests)).toEqual([`POST ${API}/comments/c1/resolve`]);
    expect(requests[0]?.body.length).toBe(0);
  });

  test("--fixed-in n passes the version through without checking it (the server does that)", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "--resolve", "c1", "--fixed-in", "3"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Resolved comment c1 on version 2 (fixed in version 3).\n");
    expect(bodyOf(requests[0])).toEqual({ version: 3 });
    const machine = await kiste(["comment", "--resolve", "c1", "--fixed-in", "3", "--json"], {
      env,
      fetch,
    });
    expect(JSON.parse(machine.stdout)).toMatchObject({
      id: "c1",
      state: "resolved",
      resolvedInVersion: 3,
    });

    // A version the server rejects arrives with its message.
    const refused = commentServer({
      onResolve: () => json({ error: { code: "invalid", message: "Version missing" } }, 422),
    });
    const rejected = await kiste(["comment", "--resolve", "c1", "--fixed-in", "99"], {
      env,
      fetch: refused.fetch,
    });
    expect(rejected.code).toBe(1);
    expect(rejected.stderr).toBe(`kiste: ${SERVER} answered HTTP 422: Version missing\n`);
  });

  test("--fixed-in older than the commented version: an understandable message instead of the server's sentence", async () => {
    const older = commentServer({
      onResolve: () =>
        json(
          {
            error: {
              code: "fixed_in_before_comment",
              message: "Version 1 is older than the commented version 2",
            },
          },
          422,
        ),
    });
    const args = ["comment", "--resolve", "c1", "--fixed-in", "1"];
    const result = await kiste(args, { env, fetch: older.fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      "kiste: The version given with --fixed-in is older than the commented version. Name the commented version or a later one. (HTTP 422)\n",
    );
    // With --json the server's code stays, so that scripts can react to it.
    const machine = await kiste([...args, "--json"], { env, fetch: older.fetch });
    expect(machine.code).toBe(1);
    expect(JSON.parse(machine.stdout).error.code).toBe("fixed_in_before_comment");
  });

  test("a comment on a candidate: neutrally “version” (the comment does not say whether its asset is a set), never “v”", async () => {
    const { fetch } = commentServer({
      onResolve: () => json(comment({ assetId: "s1", version: 4, state: "resolved" })),
    });
    const result = await kiste(["comment", "--resolve", "c1"], { env, fetch });
    expect(result.stdout).toBe("Resolved comment c1 on version 4.\n");
  });

  test("an unknown thread: exit 1", async () => {
    const { fetch } = commentServer();
    const result = await kiste(["comment", "--resolve", "unknown"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("kiste: Comment unknown not found.\n");
  });
});

describe("comment --at, --at-time, --at-line: a comment at a location", () => {
  const AUDIO = versionOf("sound.wav", "audio/wav");
  const TEXT = versionOf("note.md", "text/markdown");
  const posts = (requests: Recorded[]) => requests.filter((r) => r.method === "POST");

  test("--at x,y: normalised; the version is looked up and sent with its number, the answer names the server's pixels", async () => {
    const { fetch, requests } = commentServer({ version: IMAGE, anchorPx: { x: 624, y: 573 } });
    const result = await kiste(
      ["comment", "space/anchor", "Rust too orange", "--at", "0.61,0.56"],
      {
        env,
        fetch,
      },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Commented on space/anchor v2 at x 0.61 · y 0.56 (px 624/573) (comment c7).\n",
    );
    expect(result.stderr).toBe("");
    expect(ids(requests)).toEqual([
      `GET ${API}/assets/by-ref`,
      `GET ${API}/assets/a1/versions/2`,
      `POST ${API}/assets/a1/comments`,
    ]);
    // With the number of the checked version: if a new one came in between, the anchor would otherwise hang on the wrong one.
    expect(bodyOf(requests[2])).toEqual({
      body: "Rust too orange",
      version: 2,
      anchor: { kind: "point", x: 0.61, y: 0.56 },
    });
    expect(requests[2]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);

    const machine = await kiste(
      ["comment", "space/anchor", "x", "--at", "0.61,0.56", "--version", "1", "--json"],
      { env, fetch },
    );
    expect(JSON.parse(machine.stdout)).toMatchObject({
      id: "c7",
      version: 1,
      anchor: { kind: "point", x: 0.61, y: 0.56 },
      anchorPx: { x: 624, y: 573 },
    });
    expect(requests.at(-2)?.path).toBe(`${API}/assets/a1/versions/1`);
    expect(machine.stderr).toBe("");
  });

  test("--at 624px,573px: pixels, converted with the version's image size (extracted, otherwise supplied)", async () => {
    const read = commentServer({ version: IMAGE });
    await kiste(["comment", "space/anchor", "x", "--at", "624px,573px"], {
      env,
      fetch: read.fetch,
    });
    // 624 / 1024 and 573 / 768, exactly.
    expect(bodyOf(read.requests.at(-1)).anchor).toEqual({
      kind: "point",
      x: 0.609375,
      y: 0.74609375,
    });

    // Without an extracted size, the one the uploader gave as `width`/`height` applies; whitespace and case do not matter.
    const given = commentServer({
      version: versionOf("a.png", "image/png", { width: 2000, height: 1000 }),
    });
    const result = await kiste(["comment", "space/anchor", "x", "--at", " 1000PX , 250px "], {
      env,
      fetch: given.fetch,
    });
    expect(result.code).toBe(0);
    expect(bodyOf(given.requests.at(-1)).anchor).toEqual({ kind: "point", x: 0.5, y: 0.25 });
  });

  test("pixels without a known image size: a clear message (exit 1, nothing sent), because the size can be there later", async () => {
    const { fetch, requests } = commentServer({ version: versionOf("anchor.png", "image/png") });
    const result = await kiste(["comment", "space/anchor", "x", "--at", "624px,573px", "--json"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    const { error } = JSON.parse(result.stdout);
    expect(error.code).toBe("no_image_size");
    expect(error.message).toContain("space/anchor v2 has no image size yet");
    expect(error.message).toContain("--at 0.61,0.56");
    expect(posts(requests)).toEqual([]);
  });

  test("a pixel outside the image is a usage error with the size; 0 and the last pixel count", async () => {
    const { fetch, requests } = commentServer({ version: IMAGE });
    const outside = await kiste(["comment", "space/anchor", "x", "--at", "1024px,10px"], {
      env,
      fetch,
    });
    expect(outside.code).toBe(2);
    expect(outside.stderr).toContain("outside the image (1024×768 px)");
    expect(posts(requests)).toEqual([]);
    const edge = await kiste(["comment", "space/anchor", "x", "--at", "0px,767px"], { env, fetch });
    expect(edge.code).toBe(0);
    expect(bodyOf(requests.at(-1)).anchor).toEqual({ kind: "point", x: 0, y: 767 / 768 });
  });

  test("--at-time <from>-<to> (seconds or m:ss), also a single point in time; --at-line <from>[-<to>]", async () => {
    const audio = commentServer({ version: AUDIO });
    const run = async (argv: string[], server = audio) => {
      const result = await kiste(["comment", "space/anchor", "x", ...argv], {
        env,
        fetch: server.fetch,
      });
      expect(result.code, result.stderr).toBe(0);
      return bodyOf(server.requests.at(-1)).anchor;
    };
    expect(await run(["--at-time", "42-48"])).toEqual({ kind: "time", from: 42, to: 48 });
    expect(await run(["--at-time", "0:42-0:48"])).toEqual({ kind: "time", from: 42, to: 48 });
    expect(await run(["--at-time", "42.5-1:02:03"])).toEqual({
      kind: "time",
      from: 42.5,
      to: 3723,
    });
    expect(await run(["--at-time", "0:42"])).toEqual({ kind: "time", from: 42 });

    const text = commentServer({ version: TEXT });
    expect(await run(["--at-line", "12-14"], text)).toEqual({ kind: "lines", from: 12, to: 14 });
    expect(await run(["--at-line", "12"], text)).toEqual({ kind: "lines", from: 12 });

    const stdout = (
      await kiste(["comment", "space/anchor", "x", "--at-time", "42-48"], {
        env,
        fetch: audio.fetch,
      })
    ).stdout;
    expect(stdout).toBe("Commented on space/anchor v2 at 0:42-0:48 (comment c7).\n");
  });

  test("for video --at (point) and --at-time (time range) work, each on its own", async () => {
    const video = commentServer({ version: versionOf("clip.mp4", "video/mp4") });
    for (const [argv, kind] of [
      [["--at", "0.5,0.5"], "point"],
      [["--at-time", "1-2"], "time"],
    ] as const) {
      const result = await kiste(["comment", "space/anchor", "x", ...argv], {
        env,
        fetch: video.fetch,
      });
      expect(result.code, result.stderr).toBe(0);
      expect(bodyOf(video.requests.at(-1)).anchor.kind).toBe(kind);
    }
  });

  test("a candidate: the number from --version applies to the check and the comment; without it an error before the lookup", async () => {
    const { fetch, requests } = commentServer({ version: IMAGE });
    const missing = await kiste(["comment", "space/run-1", "x", "--at", "0.5,0.5"], {
      env,
      fetch,
    });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("has no current version (it is a candidate set)");
    expect(ids(requests)).toEqual([`GET ${API}/assets/by-ref`]);

    const ok = await kiste(["comment", "space/run-1", "x", "--at", "0.5,0.5", "--version", "3"], {
      env,
      fetch,
    });
    expect(ok.code).toBe(0);
    expect(ok.stdout).toBe(
      "Commented on space/run-1 candidate #3 at x 0.5 · y 0.5 (comment c8).\n",
    );
    expect(requests.at(-2)?.path).toBe(`${API}/assets/s1/versions/3`);
    expect(bodyOf(requests.at(-1))).toEqual({
      body: "x",
      version: 3,
      anchor: { kind: "point", x: 0.5, y: 0.5 },
    });
  });

  test("an unknown version: exit 1 with a clear message, nothing posted", async () => {
    const { fetch, requests } = commentServer({ version: IMAGE });
    const result = await kiste(
      ["comment", "space/anchor", "x", "--at", "0.5,0.5", "--version", "9"],
      {
        env,
        fetch,
      },
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("kiste: Version 9 of space/anchor not found.\n");
    expect(posts(requests)).toEqual([]);
  });

  test.each([
    [
      ["--at", "0.5,0.5"],
      AUDIO,
      "--at points into an image or a video, but space/anchor v2 is audio (sound.wav). Use --at-time <from>-<to>.",
    ],
    [
      ["--at-time", "1-2"],
      IMAGE,
      "--at-time marks a time range in audio or video, but space/anchor v2 is an image (anchor.png). Use --at <x>,<y>.",
    ],
    [
      ["--at-line", "3"],
      IMAGE,
      "--at-line marks lines in a text file, but space/anchor v2 is an image (anchor.png). Use --at <x>,<y>.",
    ],
    [
      ["--at", "0.5,0.5"],
      TEXT,
      "--at points into an image or a video, but space/anchor v2 is a text file (note.md). Use --at-line <from>[-<to>].",
    ],
    [
      ["--at-line", "3"],
      versionOf("clip.mp4", "video/mp4"),
      "--at-line marks lines in a text file, but space/anchor v2 is a video (clip.mp4). Use --at <x>,<y> or --at-time <from>-<to>.",
    ],
    [
      ["--at", "0.5,0.5"],
      VERSION,
      "--at points into an image or a video, but space/anchor v2 is a 3D model (anchor.glb). A spot on a 3D model (kind surface) can only be set with MCP add_comment or the REST API.",
    ],
    [
      ["--at-line", "3"],
      versionOf("data.zip", "application/zip"),
      "--at-line marks lines in a text file, but space/anchor v2 is another kind of file (data.zip). A comment on this kind of file cannot point to a spot.",
    ],
  ])(
    "%j on a version whose kind does not fit: exit 2, the message names what fits; nothing posted",
    async (argv, version, message) => {
      const { fetch, requests } = commentServer({ version });
      const result = await kiste(["comment", "space/anchor", "x", ...argv], { env, fetch });
      expect(result.code).toBe(2);
      expect(result.stderr).toBe(`kiste: ${message}\n`);
      expect(posts(requests)).toEqual([]);
      const machine = await kiste(["comment", "space/anchor", "x", ...argv, "--json"], {
        env,
        fetch,
      });
      expect(machine.code).toBe(2);
      expect(JSON.parse(machine.stdout).error).toMatchObject({ code: "usage", message });
    },
  );

  test("which option fits which file type follows the core's ANCHOR_KINDS_BY_TYPE", async () => {
    const files: Record<(typeof ASSET_TYPES)[number], [string, string]> = {
      image: ["a.png", "image/png"],
      video: ["a.mp4", "video/mp4"],
      audio: ["a.wav", "audio/wav"],
      text: ["a.txt", "text/plain"],
      model: ["a.glb", "model/gltf-binary"],
      other: ["a.zip", "application/zip"],
    };
    const options = [
      ["point", ["--at", "0.5,0.5"]],
      ["time", ["--at-time", "1-2"]],
      ["lines", ["--at-line", "1-2"]],
    ] as const;
    for (const type of ASSET_TYPES) {
      const [path, mime] = files[type];
      for (const [kind, argv] of options) {
        const { fetch } = commentServer({ version: versionOf(path, mime) });
        const result = await kiste(["comment", "space/anchor", "x", ...argv], { env, fetch });
        const accepted = (ANCHOR_KINDS_BY_TYPE[type] as readonly string[]).includes(kind);
        expect(result.code, `${argv[0]} for ${type}: ${result.stderr}`).toBe(accepted ? 0 : 2);
      }
    }
  });

  test("if the server still rejects the anchor, its message arrives (exit 1)", async () => {
    const { fetch } = commentServer({
      version: IMAGE,
      onCreate: () =>
        json(
          {
            error: {
              code: "anchor_invalid",
              message: "Invalid anchor: x must be between 0 and 1",
            },
          },
          422,
        ),
    });
    const result = await kiste(["comment", "space/anchor", "x", "--at", "0.5,0.5"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Invalid anchor: x must be between 0 and 1");
  });

  test("--help shows the options with examples and says that surface works only via MCP and REST", async () => {
    const help = (await kiste(["comment", "--help"])).stdout;
    const flat = help.replace(/\s+/g, " ");
    for (const text of [
      "--at <x>,<y>",
      "--at-time <from>-<to>",
      "--at-line <from>[-<to>]",
      'kiste comment space/anchor "Rust is too orange" --at 0.61,0.56',
      "--at 624px,573px",
      "--at-time 0:42-0:48",
      "--at-line 12-14",
      "at most one of --at, --at-time and --at-line",
      "MCP",
      "REST",
    ]) {
      expect(flat, text).toContain(text);
    }
  });
});

describe("comment: usage errors (exit 2) before anything is sent", () => {
  test.each([
    [["comment"], "comment takes the asset"],
    [["comment", "space/anchor"], "Give the comment text as one argument"],
    [["comment", "space/anchor", "two", "words"], "Give the comment text as one argument"],
    [["comment", "space/anchor", "   "], "must not be empty"],
    [["comment", "anchor", "x"], 'Expected an asset reference like "project/asset"'],
    [["comment", "space/anchor", "x", "--version", "0"], "--version must be a whole number"],
    [["comment", "space/anchor", "x", "--fixed-in", "2"], "--fixed-in only goes with --resolve"],
    [["comment", "space/anchor", "x", "--reply", "c1"], "Give the comment text"],
    [["comment", "--reply", "c1"], "Give the comment text as one argument"],
    [["comment", "--reply", "c1", "x", "--version", "2"], "--version does not go with --reply"],
    [["comment", "--reply", "c1", "--resolve", "c2"], "either --reply or --resolve"],
    [["comment", "--resolve", "c1", "extra"], "--resolve takes no further arguments"],
    [
      ["comment", "--resolve", "c1", "--version", "2"],
      "does not go with --resolve; use --fixed-in",
    ],
    [["comment", "--resolve", "c1", "--fixed-in", "x"], "--fixed-in must be a whole number"],
    [["comment", "--resolve", " "], "--resolve needs the id"],
    [["comment", "space/anchor", "x".repeat(COMMENT_MAX_LENGTH + 1)], "too long"],
    [["comment", "space/anchor", "x", "--at", "0.5,0.5", "--at-time", "1-2"], "only one of --at"],
    [["comment", "space/anchor", "x", "--at-time", "1-2", "--at-line", "3"], "only one of --at"],
    [["comment", "space/anchor", "x", "--at", "0.5"], "--at must be <x>,<y>"],
    [["comment", "space/anchor", "x", "--at", "a,b"], "--at must be <x>,<y>"],
    [["comment", "space/anchor", "x", "--at", "0.1,0.2,0.3"], "--at must be <x>,<y>"],
    [["comment", "space/anchor", "x", "--at=-0.5,0.5"], "--at must be <x>,<y>"],
    [["comment", "space/anchor", "x", "--at", "0.5,300px"], "both as 0-1 or both as pixels"],
    [["comment", "space/anchor", "x", "--at", "1.5,0.5"], "x must be from 0 to 1"],
    [["comment", "space/anchor", "x", "--at", "624,573"], "pixels need the suffix px"],
    [["comment", "space/anchor", "x", "--at-time", "abc"], "--at-time must be <from>[-<to>]"],
    [["comment", "space/anchor", "x", "--at-time", "1-2-3"], "--at-time must be <from>[-<to>]"],
    [["comment", "space/anchor", "x", "--at-time=-5"], "--at-time must be <from>[-<to>]"],
    [["comment", "space/anchor", "x", "--at-time", "0:75-1:00"], "--at-time must be <from>[-<to>]"],
    [
      ["comment", "space/anchor", "x", "--at-time", "48-42"],
      "the end (42) is before the start (48)",
    ],
    [["comment", "space/anchor", "x", "--at-line", "0"], "--at-line must be <from>[-<to>]"],
    [["comment", "space/anchor", "x", "--at-line", "1.5"], "--at-line must be <from>[-<to>]"],
    [
      ["comment", "space/anchor", "x", "--at-line", "14-12"],
      "the last line (12) is before the first (14)",
    ],
    [["comment", "--reply", "c1", "x", "--at", "0.5,0.5"], "--at does not go with --reply"],
    [["comment", "--resolve", "c1", "--at-line", "3"], "--at-line does not go with --resolve"],
  ])("%j", async (argv, message) => {
    const { fetch, requests } = commentServer();
    const result = await kiste(argv, { env, fetch });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(message);
    expect(requests).toEqual([]);

    const machine = await kiste([...argv, "--json"], { env, fetch });
    expect(machine.code).toBe(2);
    expect(JSON.parse(machine.stdout).error.code).toBe("usage");
  });
});

test("the server quotes the token in an error message: it appears in no output", async () => {
  const { fetch } = commentServer({
    onCreate: () => json({ error: { code: "boom", message: `broken: Bearer ${TOKEN}` } }, 500),
  });
  for (const extra of [[], ["--json"]]) {
    const result = await kiste(["comment", "space/anchor", "x", ...extra], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).toContain("HTTP 500");
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
  }
});

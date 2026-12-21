import { writeFileSync } from "node:fs";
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
  TOKEN,
  tempDir,
} from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

const ANCHOR: Asset = { ...ASSET, description: "Old", tags: ["ship", "style/rust"] };

const bodyOf = (request: Recorded | undefined) => JSON.parse(request?.body.toString() ?? "null");
const calls = (requests: Recorded[]) => requests.map((r) => `${r.method} ${r.path}`);

/**
 * A server with one asset that `PUT …/tags` and `PATCH …` really change; like the real one it returns the tags in
 * alphabetical order. `patchStatus` makes the `PATCH` fail with this status.
 */
function updateServer(options: { asset?: Asset; patchStatus?: number } = {}) {
  let current: Asset = options.asset ?? ANCHOR;
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: (r) =>
      r.query.get("ref") === current.ref
        ? json(current)
        : json({ error: { code: "not_found", message: "Asset not found" } }, 404),
    [`PUT ${API}/assets/${current.id}/tags`]: (r) => {
      current = { ...current, tags: [...bodyOf(r).tags].sort() };
      return json(current);
    },
    [`PATCH ${API}/assets/${current.id}`]: (r) => {
      if (options.patchStatus) {
        return json({ error: { code: "x", message: "Invalid" } }, options.patchStatus);
      }
      current = { ...current, ...bodyOf(r) };
      return json(current);
    },
  });
}

describe("update", () => {
  test("--untag removes exactly this tag, the others stay; only the tags are written", async () => {
    const { fetch, requests } = updateServer();
    const result = await kiste(["update", "space/anchor", "--untag", "ship"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Updated space/anchor\nTags: style/rust\nWeb UI: http://kiste.test:3000/p/space/a/anchor\n",
    );
    expect(result.stderr).toBe("");
    expect(calls(requests)).toEqual([`GET ${API}/assets/by-ref`, `PUT ${API}/assets/a1/tags`]);
    expect(requests[0]?.query.get("ref")).toBe("space/anchor");
    expect(bodyOf(requests[1])).toEqual({ tags: ["style/rust"] });
    for (const request of requests) {
      expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
  });

  test("--tag adds, --untag removes, both repeatable; names are normalised and a missing tag is no error", async () => {
    const { fetch, requests } = updateServer();
    const result = await kiste(
      [
        "update",
        "space/anchor",
        "--tag",
        "Style/Iron",
        "--tag",
        "New",
        "--tag",
        "ship",
        "--untag",
        "STYLE/RUST",
        "--untag",
        "does-not-exist",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    // What is already there stays once; the complete list goes to the server (PUT replaces it).
    expect(bodyOf(requests[1])).toEqual({ tags: ["ship", "style/iron", "new"] });
    expect(result.stdout).toContain("Tags: new, ship, style/iron\n");
  });

  test("removing a tag that does not exist changes nothing and is no error", async () => {
    const { fetch } = updateServer();
    const result = await kiste(["update", "space/anchor", "--untag", "does-not-exist"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Tags: ship, style/rust\n");
  });

  test("--name and --description: one PATCH without tags; the output names what applies now", async () => {
    const { fetch, requests } = updateServer();
    const result = await kiste(
      ["update", "space/anchor", "--name", "Big anchor", "--description", "Rusty\nand heavy"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Updated space/anchor\nName: Big anchor\nDescription: Rusty and heavy\nWeb UI: http://kiste.test:3000/p/space/a/anchor\n",
    );
    expect(calls(requests)).toEqual([`GET ${API}/assets/by-ref`, `PATCH ${API}/assets/a1`]);
    expect(bodyOf(requests[1])).toEqual({
      name: "Big anchor",
      description: "Rusty\nand heavy",
    });
  });

  test("--description @file reads the file; an empty text clears the description", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "text.md"), "From the file\n");
    const { fetch, requests } = updateServer();
    const fromFile = await kiste(
      ["update", "space/anchor", "--description", `@${join(dir, "text.md")}`],
      { env, fetch },
    );
    expect(fromFile.stdout).toContain("Description: From the file\n");
    expect(bodyOf(requests.at(-1))).toEqual({ description: "From the file" });

    const cleared = await kiste(["update", "space/anchor", "--description", ""], { env, fetch });
    expect(cleared.code).toBe(0);
    expect(cleared.stdout).toContain("Description: (none)\n");
    expect(bodyOf(requests.at(-1))).toEqual({ description: "" });
  });

  test("a long description is shortened in the output", async () => {
    const { fetch } = updateServer();
    const result = await kiste(
      ["update", "space/anchor", "--description", "Calm and wide. ".repeat(40)],
      {
        env,
        fetch,
      },
    );
    const line = result.stdout.split("\n").find((l) => l.startsWith("Description: ")) ?? "";
    expect(line.length).toBeLessThanOrEqual("Description: ".length + 160);
    expect(line.endsWith("…")).toBe(true);
  });

  test("everything together: first the tags, then name and description; --json is exactly one document, the asset afterwards", async () => {
    const { fetch, requests } = updateServer();
    const result = await kiste(
      ["update", "space/anchor", "--name", "New", "--tag", "iron", "--untag", "ship", "--json"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      ref: "space/anchor",
      name: "New",
      tags: ["iron", "style/rust"],
    });
    expect(calls(requests)).toEqual([
      `GET ${API}/assets/by-ref`,
      `PUT ${API}/assets/a1/tags`,
      `PATCH ${API}/assets/a1`,
    ]);
  });

  test("--quiet: no output, only the exit code", async () => {
    const { fetch } = updateServer();
    const result = await kiste(["update", "space/anchor", "--untag", "ship", "--quiet"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout + result.stderr).toBe("");
  });

  test("a candidate set: name, description and tags change as for an asset", async () => {
    const set: Asset = {
      ...ASSET,
      id: "s1",
      kind: "candidate_set",
      ref: "space/run-1",
      slug: "run-1",
      name: "Run 1",
      description: "",
      tags: ["sound"],
      url: `${SERVER}/p/space/sets/run-1`,
    };
    const { fetch, requests } = updateServer({ asset: set });
    const result = await kiste(
      [
        "update",
        "space/run-1",
        "--name",
        "UI Ready Arcade",
        "--description",
        "Confirmation sound in the arcade menu",
        "--tag",
        "ui",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      [
        "Updated space/run-1",
        "Name: UI Ready Arcade",
        "Description: Confirmation sound in the arcade menu",
        "Tags: sound, ui",
        `Web UI: ${SERVER}/p/space/sets/run-1`,
        "",
      ].join("\n"),
    );
    expect(calls(requests)).toEqual([
      `GET ${API}/assets/by-ref`,
      `PUT ${API}/assets/s1/tags`,
      `PATCH ${API}/assets/s1`,
    ]);
    expect(bodyOf(requests[1])).toEqual({ tags: ["sound", "ui"] });
    expect(bodyOf(requests[2])).toEqual({
      name: "UI Ready Arcade",
      description: "Confirmation sound in the arcade menu",
    });
  });

  test("a candidate set with --json: the set afterwards as one document, in the same shape as for an asset", async () => {
    const set: Asset = { ...ASSET, id: "s1", kind: "candidate_set", ref: "space/run-1" };
    const { fetch } = updateServer({ asset: set });
    const result = await kiste(
      ["update", "space/run-1", "--description", "For the menu", "--json"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({ ...set, description: "For the menu" });
  });

  test("an unknown asset: exit 1 with a clear message", async () => {
    const { fetch, requests } = updateServer();
    const result = await kiste(["update", "space/nothing", "--name", "X"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      "kiste: Asset space/nothing not found. Check the reference (project/asset) and that your token may use the project.\n",
    );
    expect(calls(requests)).toEqual([`GET ${API}/assets/by-ref`]);
  });

  test("if changing name and description fails after the tags, the message says that the tags already apply", async () => {
    const { fetch, requests } = updateServer({ patchStatus: 400 });
    const result = await kiste(["update", "space/anchor", "--name", "New", "--untag", "ship"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      `kiste: ${SERVER} answered HTTP 400: Invalid. The tags were already changed; name and description were not.\n`,
    );
    expect(calls(requests).slice(1)).toEqual([
      `PUT ${API}/assets/a1/tags`,
      `PATCH ${API}/assets/a1`,
    ]);
  });

  test("if writing the tags already fails, nothing changes and the message stays the server's", async () => {
    const { fetch, requests } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ANCHOR),
      [`PUT ${API}/assets/a1/tags`]: () =>
        json({ error: { code: "insufficient_scope", message: "Scope missing" } }, 403),
    });
    const result = await kiste(["update", "space/anchor", "--name", "New", "--tag", "x"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("kiste: Not allowed (HTTP 403): Scope missing\n");
    expect(calls(requests)).toEqual([`GET ${API}/assets/by-ref`, `PUT ${API}/assets/a1/tags`]);
  });

  test("--help names the options and the scopes", async () => {
    const help = (await kiste(["update", "--help"])).stdout;
    for (const text of [
      "Usage: kiste [options] update <project/asset|project/set>",
      "--name <name>",
      "--description <text|@file>",
      "--tag <name>",
      "--untag <name>",
      "read and write",
    ]) {
      expect(help).toContain(text);
    }
  });
});

describe("update: usage errors (exit 2, without a request)", () => {
  test.each([
    ["without an argument", ["update", "--name", "x"], /update takes one argument/],
    ["two references", ["update", "a/b", "c/d", "--name", "x"], /update takes one argument/],
    ["reference without a slash", ["update", "anchor", "--name", "x"], /project\/asset/],
    ["without a change", ["update", "space/anchor"], /Say what to change/],
    ["--name empty", ["update", "space/anchor", "--name", " "], /--name must not be empty/],
    [
      "--tag invalid",
      ["update", "space/anchor", "--tag", "broken?"],
      /--tag: "broken\?" is not a valid tag/,
    ],
    [
      "--untag invalid",
      ["update", "space/anchor", "--untag", ""],
      /--untag: "" is not a valid tag/,
    ],
    [
      "the same tag in --tag and --untag (also written differently)",
      ["update", "space/anchor", "--tag", "Ship", "--untag", "ship"],
      /"ship" is given to both --tag and --untag/,
    ],
    [
      "--description from an unreadable file",
      ["update", "space/anchor", "--description", "@/does/not/exist.txt"],
      /--description: cannot read the file/,
    ],
    ["unknown option", ["update", "space/anchor", "--tags", "x"], /Unknown option/],
  ])("%s", async (_, argv, message) => {
    const { fetch, requests } = updateServer();
    const result = await kiste(argv, { env, fetch });
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(message);
    expect(requests).toEqual([]);
  });

  test("without a login: exit 1, nothing sent", async () => {
    const { fetch, requests } = updateServer();
    const result = await kiste(["update", "space/anchor", "--name", "x"], { fetch });
    expect(result.code).toBe(1);
    expect(requests).toEqual([]);
  });
});

// `kiste set favorite` and `kiste set create --target` (ADR 0020).
import { describe, expect, test } from "vitest";
import { ASSET, json, kiste, type Recorded, recordingFetch, SERVER, TOKEN } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

const SET = {
  ...ASSET,
  id: "s1",
  ref: "space/anchor-run-1",
  slug: "anchor-run-1",
  name: "Anchor, Run 1",
  kind: "candidate_set",
  status: null,
  currentVersion: 3,
  url: `${SERVER}/p/space/sets/anchor-run-1`,
};

const target = (version: number | null) => ({
  id: "a1",
  ref: "space/anchor",
  name: "Anchor",
  version,
  url: `${SERVER}/p/space/a/anchor${version === null ? "" : `?v=${version}`}`,
});

const bodyOf = (request: Recorded | undefined) => JSON.parse(request?.body.toString() || "null");

/** A server with the set `space/anchor-run-1`; `favorite` answers `PUT …/favorite`. */
function favoriteServer(favorite: (request: Recorded) => Response) {
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: (request) =>
      request.query.get("ref") === "space/anchor"
        ? json(ASSET)
        : json({ ...SET, ref: request.query.get("ref") }),
    [`PUT ${API}/candidate-sets/s1/favorite`]: favorite,
  });
}

describe("set favorite", () => {
  test("sets the favorite and names the target with version and link; the request carries a key", async () => {
    const { fetch, requests } = favoriteServer((request) =>
      json({ ...SET, favorite: bodyOf(request).number, pick: 2, target: target(4) }),
    );
    const result = await kiste(["set", "favorite", "space/anchor-run-1", "2"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      [
        "Favorite of space/anchor-run-1: candidate #2.",
        "It is now space/anchor version 4, the current version (draft).",
        `Web UI: ${SERVER}/p/space/a/anchor?v=4`,
        "Keep working with: kiste pull space/anchor -o <path>",
        "",
      ].join("\n"),
    );
    const put = requests.find((r) => r.method === "PUT");
    expect(bodyOf(put)).toEqual({ number: 2 });
    expect(put?.headers.get("idempotency-key")).toMatch(/^[0-9a-f]{32}$/);
  });

  test("--json: the set as the API returns it; --idempotency-key goes along", async () => {
    const answer = { ...SET, favorite: 1, pick: 1, target: target(2) };
    const { fetch, requests } = favoriteServer(() => json(answer));
    const result = await kiste(
      ["set", "favorite", "space/anchor-run-1", "1", "--idempotency-key", "fav-1", "--json"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(answer);
    expect(requests.find((r) => r.method === "PUT")?.headers.get("idempotency-key")).toBe("fav-1");
  });

  test("a decided set, a human's token, an unbuilt candidate: exit 1 with a hint", async () => {
    for (const [code, status, hint] of [
      ["set_decided", 409, "Create a follow-up set"],
      ["agent_only", 403, "Only agent tokens mark a favorite"],
      // ADR 0021: in a raw-material set, build and report first.
      [
        "not_built",
        422,
        "report it with kiste set built <project/set> <number>, then mark it again",
      ],
    ] as const) {
      const { fetch } = favoriteServer(() => json({ error: { code, message: "Nein" } }, status));
      const result = await kiste(["set", "favorite", "space/anchor-run-1", "1"], { env, fetch });
      expect(result.code, code).toBe(1);
      expect(result.stderr, code).toContain(hint);
    }
  });

  test("wrong calls: usage error (exit 2), nothing sent; an asset instead of a set: exit 1", async () => {
    const { fetch, requests } = favoriteServer(() => json(SET));
    for (const argv of [
      ["set", "favorite", "space/anchor-run-1"],
      ["set", "favorite", "space/anchor-run-1", "0"],
      ["set", "favorite", "space/anchor-run-1", "two"],
      ["set", "favorite", "space/anchor-run-1", "1", "2"],
      ["set", "favorite", "anchor-run-1", "1"],
    ]) {
      expect((await kiste(argv, { env, fetch })).code, argv.join(" ")).toBe(2);
    }
    expect(requests).toEqual([]);
    const asset = await kiste(["set", "favorite", "space/anchor", "1"], { env, fetch });
    expect(asset.code).toBe(1);
    expect(asset.stderr).toContain("is an asset, not a candidate set");
    expect(requests.filter((r) => r.method === "PUT")).toEqual([]);
  });

  test("the help explains that the favorite is the target's current version at once", async () => {
    const result = await kiste(["set", "--help"]);
    expect(result.stdout).toContain("set favorite <project/set> <number>");
    expect(result.stdout).toContain("current draft version of the set's target");
    // ADR 0021: "Take" makes the pick current, the thread hangs on the candidate in the set's group.
    expect(result.stdout).toContain(
      "if they take it, its version becomes the current one of the target",
    );
    expect(result.stdout).toContain("a thread on that candidate, in the set's group");
    expect(result.stdout).not.toContain("a thread on the version that is current now");
    // ADR 0021: in a raw-material set only a built candidate.
    expect(result.stdout).toContain(
      "only a candidate you reported with set built can\n  be the favorite (else exit 1, not_built)",
    );
  });
});

describe("set create --target", () => {
  const CREATE = `${API}/projects/space/candidate-sets`;

  test("the target goes along with creation; the output names it", async () => {
    const { fetch, requests } = recordingFetch({
      [`POST ${CREATE}`]: (request) =>
        json(
          {
            ...SET,
            name: bodyOf(request).name,
            description: "",
            tags: [],
            derivedFrom: [],
            target: target(null),
          },
          201,
        ),
    });
    const result = await kiste(
      ["set", "create", "space", "Anchor, Run 1", "--target", "space/anchor"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Target: space/anchor\n");
    expect(bodyOf(requests[0])).toEqual({ name: "Anchor, Run 1", target: "space/anchor" });
  });

  test("a target that is not a reference: usage error; one the server rejects: exit 2 with its message", async () => {
    const { fetch, requests } = recordingFetch({
      [`POST ${CREATE}`]: () =>
        json({ error: { code: "invalid", message: "target: target asset not found" } }, 422),
    });
    const bad = await kiste(["set", "create", "space", "Run", "--target", "anchor"], {
      env,
      fetch,
    });
    expect(bad.code).toBe(2);
    expect(requests).toEqual([]);
    const rejected = await kiste(["set", "create", "space", "Run", "--target", "space/nope"], {
      env,
      fetch,
    });
    expect(rejected.code).toBe(2);
    expect(rejected.stderr).toContain("target asset not found");
  });
});

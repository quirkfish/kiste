// `kiste set favorite` und `kiste set create --target` (ADR 0020, #296).
import { describe, expect, test } from "vitest";
import { ASSET, json, kiste, type Recorded, recordingFetch, SERVER, TOKEN } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

const SET = {
  ...ASSET,
  id: "s1",
  ref: "space/anker-lauf-1",
  slug: "anker-lauf-1",
  name: "Anker, Lauf 1",
  kind: "candidate_set",
  status: null,
  currentVersion: 3,
  url: `${SERVER}/p/space/sets/anker-lauf-1`,
};

const target = (version: number | null) => ({
  id: "a1",
  ref: "space/anker",
  name: "Anker",
  version,
  url: `${SERVER}/p/space/a/anker${version === null ? "" : `?v=${version}`}`,
});

const bodyOf = (request: Recorded | undefined) => JSON.parse(request?.body.toString() || "null");

/** Ein Server mit dem Set `space/anker-lauf-1`; `favorite` antwortet auf `PUT …/favorite`. */
function favoriteServer(favorite: (request: Recorded) => Response) {
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: (request) =>
      request.query.get("ref") === "space/anker"
        ? json(ASSET)
        : json({ ...SET, ref: request.query.get("ref") }),
    [`PUT ${API}/candidate-sets/s1/favorite`]: favorite,
  });
}

describe("set favorite", () => {
  test("setzt den Favoriten und nennt das Ziel mit Version und Link; die Anfrage trägt einen Schlüssel", async () => {
    const { fetch, requests } = favoriteServer((request) =>
      json({ ...SET, favorite: bodyOf(request).number, pick: 2, target: target(4) }),
    );
    const result = await kiste(["set", "favorite", "space/anker-lauf-1", "2"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      [
        "Favorite of space/anker-lauf-1: candidate #2.",
        "It is now space/anker version 4, the current version (draft).",
        `Web UI: ${SERVER}/p/space/a/anker?v=4`,
        "Keep working with: kiste pull space/anker",
        "",
      ].join("\n"),
    );
    const put = requests.find((r) => r.method === "PUT");
    expect(bodyOf(put)).toEqual({ number: 2 });
    expect(put?.headers.get("idempotency-key")).toMatch(/^[0-9a-f]{32}$/);
  });

  test("--json: das Set, wie die API es liefert; --idempotency-key geht mit", async () => {
    const answer = { ...SET, favorite: 1, pick: 1, target: target(2) };
    const { fetch, requests } = favoriteServer(() => json(answer));
    const result = await kiste(
      ["set", "favorite", "space/anker-lauf-1", "1", "--idempotency-key", "fav-1", "--json"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(answer);
    expect(requests.find((r) => r.method === "PUT")?.headers.get("idempotency-key")).toBe("fav-1");
  });

  test("ein entschiedenes Set, ein Token eines Menschen, ein nicht gebauter Kandidat: Exit 1 mit Hinweis", async () => {
    for (const [code, status, hint] of [
      ["set_decided", 409, "Create a follow-up set"],
      ["agent_only", 403, "Only agent tokens mark a favorite"],
      // ADR 0021: In einem Rohmaterial-Set erst bauen und melden.
      [
        "not_built",
        422,
        "report it with kiste set built <project/set> <number>, then mark it again",
      ],
    ] as const) {
      const { fetch } = favoriteServer(() => json({ error: { code, message: "Nein" } }, status));
      const result = await kiste(["set", "favorite", "space/anker-lauf-1", "1"], { env, fetch });
      expect(result.code, code).toBe(1);
      expect(result.stderr, code).toContain(hint);
    }
  });

  test("falsche Aufrufe: Aufruffehler (Exit 2), nichts gesendet; ein Asset statt eines Sets: Exit 1", async () => {
    const { fetch, requests } = favoriteServer(() => json(SET));
    for (const argv of [
      ["set", "favorite", "space/anker-lauf-1"],
      ["set", "favorite", "space/anker-lauf-1", "0"],
      ["set", "favorite", "space/anker-lauf-1", "zwei"],
      ["set", "favorite", "space/anker-lauf-1", "1", "2"],
      ["set", "favorite", "anker-lauf-1", "1"],
    ]) {
      expect((await kiste(argv, { env, fetch })).code, argv.join(" ")).toBe(2);
    }
    expect(requests).toEqual([]);
    const asset = await kiste(["set", "favorite", "space/anker", "1"], { env, fetch });
    expect(asset.code).toBe(1);
    expect(asset.stderr).toContain("is an asset, not a candidate set");
    expect(requests.filter((r) => r.method === "PUT")).toEqual([]);
  });

  test("die Hilfe erklärt, dass der Favorit sofort die aktuelle Version des Ziels ist", async () => {
    const result = await kiste(["set", "--help"]);
    expect(result.stdout).toContain("set favorite <project/set> <number>");
    expect(result.stdout).toContain("current draft version of the set's target");
    // ADR 0021: Nehmen macht die Wahl aktuell, der Thread hängt am Kandidaten in der Gruppe des Sets.
    expect(result.stdout).toContain(
      "if they take it, its version becomes the current one of the target",
    );
    expect(result.stdout).toContain("a thread on that candidate, in the set's group");
    expect(result.stdout).not.toContain("a thread on the version that is current now");
    // ADR 0021: Im Rohmaterial-Set nur ein gebauter Kandidat.
    expect(result.stdout).toContain(
      "only a candidate you reported with set built can\n  be the favorite (else exit 1, not_built)",
    );
  });
});

describe("set create --target", () => {
  const CREATE = `${API}/projects/space/candidate-sets`;

  test("das Ziel geht mit dem Anlegen mit; die Ausgabe nennt es", async () => {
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
      ["set", "create", "space", "Anker, Lauf 1", "--target", "space/anker"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Target: space/anker\n");
    expect(bodyOf(requests[0])).toEqual({ name: "Anker, Lauf 1", target: "space/anker" });
  });

  test("ein Ziel, das keine Referenz ist: Aufruffehler; eines, das der Server ablehnt: Exit 2 mit seiner Meldung", async () => {
    const { fetch, requests } = recordingFetch({
      [`POST ${CREATE}`]: () =>
        json({ error: { code: "invalid", message: "target: Ziel-Asset nicht gefunden" } }, 422),
    });
    const bad = await kiste(["set", "create", "space", "Lauf", "--target", "anker"], {
      env,
      fetch,
    });
    expect(bad.code).toBe(2);
    expect(requests).toEqual([]);
    const rejected = await kiste(["set", "create", "space", "Lauf", "--target", "space/nein"], {
      env,
      fetch,
    });
    expect(rejected.code).toBe(2);
    expect(rejected.stderr).toContain("Ziel-Asset nicht gefunden");
  });
});

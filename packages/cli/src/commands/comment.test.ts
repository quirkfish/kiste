import type { Asset, Comment } from "@kiste/api";
import { COMMENT_MAX_LENGTH } from "@kiste/core";
import { describe, expect, test } from "vitest";
import { ASSET, json, kiste, type Recorded, recordingFetch, SERVER, TOKEN } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

const SET = {
  ...ASSET,
  id: "s1",
  kind: "candidate_set",
  ref: "space/lauf-1",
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
  ...overrides,
});

const bodyOf = (request: Recorded | undefined) => JSON.parse(request?.body.toString() || "null");
const ids = (requests: Recorded[]) => requests.map((r) => `${r.method} ${r.path}`);

/** Ein Server mit dem Asset `space/anker`, dem Set `space/lauf-1` und den Kommentarrouten. */
function commentServer(
  options: {
    onResolve?: (request: Recorded) => Response;
    onCreate?: (request: Recorded) => Response;
  } = {},
) {
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: (r) => {
      const ref = r.query.get("ref");
      if (ref === ASSET.ref) return json(ASSET);
      if (ref === SET.ref) return json(SET);
      return json({ error: { code: "not_found", message: "Asset nicht gefunden" } }, 404);
    },
    [`POST ${API}/assets/a1/comments`]: (r) =>
      options.onCreate?.(r) ??
      json(
        comment({
          id: "c7",
          parentId: bodyOf(r).parentId ?? null,
          version: bodyOf(r).version ?? 2,
        }),
        201,
      ),
    [`POST ${API}/assets/s1/comments`]: (r) =>
      json(comment({ id: "c8", assetId: "s1", version: bodyOf(r).version }), 201),
    [`GET ${API}/comments/c1`]: () => json(comment()),
    [`GET ${API}/comments/unbekannt`]: () =>
      json({ error: { code: "not_found", message: "Kommentar nicht gefunden" } }, 404),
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

test("--help sagt, wo die Thread-IDs stehen: in kiste feedback und kiste show --json, nicht im Text von kiste show", async () => {
  const help = (await kiste(["comment", "--help"])).stdout.replace(/\s+/g, " ");
  expect(help).toContain(
    'Thread ids are in the output of "kiste feedback" and of "kiste show --json"',
  );
  expect(help).toContain('plain "kiste show" does not print them');
});

describe("comment <project/asset> <text>", () => {
  test("kommentiert die aktuelle Version: Referenz über by-ref, dann der Kommentar ohne Version (der Server nimmt die aktuelle)", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "space/anker", "Der Rost ist **zu** orange"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Commented on space/anker v2 (comment c7).\n");
    expect(result.stderr).toBe("");
    expect(ids(requests)).toEqual([`GET ${API}/assets/by-ref`, `POST ${API}/assets/a1/comments`]);
    expect(bodyOf(requests[1])).toEqual({ body: "Der Rost ist **zu** orange" });
    expect(requests[1]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("ein Text, der mit `-` beginnt, geht hinter `--`", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "space/anker", "--", "- zu dunkel\n- zu groß"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(bodyOf(requests[1])).toEqual({ body: "- zu dunkel\n- zu groß" });
    const reply = await kiste(["comment", "--reply", "c1", "--", "-1"], { env, fetch });
    expect(reply.code).toBe(0);
    expect(bodyOf(requests.at(-1))).toEqual({ body: "-1", parentId: "c1" });
  });

  test("--version n kommentiert diese Version; --json gibt den Kommentar aus", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "space/anker", "alt", "--version", "1", "--json"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(bodyOf(requests[1])).toEqual({ body: "alt", version: 1 });
    expect(JSON.parse(result.stdout)).toMatchObject({ id: "c7", version: 1, state: "open" });
    expect(result.stderr).toBe("");
  });

  test("ein Kandidaten-Set braucht die Nummer des Kandidaten: ohne sie ein Fehler vor dem Senden, mit ihr geht es durch", async () => {
    const { fetch, requests } = commentServer();
    const missing = await kiste(["comment", "space/lauf-1", "Schön"], { env, fetch });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain(
      "space/lauf-1 has no current version (it is a candidate set). Pass --version <n>.",
    );
    expect(ids(requests)).toEqual([`GET ${API}/assets/by-ref`]);

    const ok = await kiste(["comment", "space/lauf-1", "Schön", "--version", "3"], { env, fetch });
    expect(ok.code).toBe(0);
    expect(ok.stdout).toBe("Commented on space/lauf-1 candidate #3 (comment c8).\n");
    expect(bodyOf(requests.at(-1))).toEqual({ body: "Schön", version: 3 });
  });

  test("ein unbekanntes Asset und eine unbekannte Version: Exit 1 mit klarer Meldung", async () => {
    const { fetch } = commentServer({
      onCreate: () =>
        json({ error: { code: "not_found", message: "Version nicht gefunden" } }, 404),
    });
    const asset = await kiste(["comment", "space/gibtsnicht", "x"], { env, fetch });
    expect(asset.code).toBe(1);
    expect(asset.stderr).toContain("Asset space/gibtsnicht not found");
    const version = await kiste(["comment", "space/anker", "x", "--version", "9"], { env, fetch });
    expect(version.code).toBe(1);
    expect(version.stderr).toBe("kiste: Version 9 of space/anker not found.\n");
  });
});

describe("comment --reply <id> <text>", () => {
  test("antwortet im Thread: das Asset kommt vom Kommentar, die Antwort trägt parentId und keine Version", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "--reply", "c1", "Mache ich."], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Replied to thread c1 on version 2 (comment c7).\n");
    expect(ids(requests)).toEqual([`GET ${API}/comments/c1`, `POST ${API}/assets/a1/comments`]);
    expect(bodyOf(requests[1])).toEqual({ body: "Mache ich.", parentId: "c1" });

    const machine = await kiste(["comment", "--reply", "c1", "Mache ich.", "--json"], {
      env,
      fetch,
    });
    expect(JSON.parse(machine.stdout)).toMatchObject({ id: "c7", parentId: "c1" });
  });

  test("ein unbekannter Thread: Exit 1, nichts gepostet", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "--reply", "unbekannt", "x"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("kiste: Comment unbekannt not found.\n");
    expect(ids(requests)).toEqual([`GET ${API}/comments/unbekannt`]);
  });
});

describe("comment --resolve <id>", () => {
  test("erledigt den Thread, ohne Body, wenn keine Version genannt ist", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "--resolve", "c1"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Resolved comment c1 on version 2.\n");
    expect(ids(requests)).toEqual([`POST ${API}/comments/c1/resolve`]);
    expect(requests[0]?.body.length).toBe(0);
  });

  test("--fixed-in n reicht die Version durch, ohne sie zu prüfen (das tut der Server)", async () => {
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

    // Eine Version, die der Server ablehnt, kommt mit seiner Meldung an.
    const refused = commentServer({
      onResolve: () => json({ error: { code: "invalid", message: "Version fehlt" } }, 422),
    });
    const rejected = await kiste(["comment", "--resolve", "c1", "--fixed-in", "99"], {
      env,
      fetch: refused.fetch,
    });
    expect(rejected.code).toBe(1);
    expect(rejected.stderr).toBe(`kiste: ${SERVER} answered HTTP 422: Version fehlt\n`);
  });

  test("--fixed-in älter als die kommentierte Version: verständliche Meldung statt des Satzes vom Server", async () => {
    const older = commentServer({
      onResolve: () =>
        json(
          {
            error: {
              code: "fixed_in_before_comment",
              message: "Version 1 ist älter als die kommentierte Version 2",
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
    // Mit --json bleibt der Code des Servers, damit Skripte darauf reagieren können.
    const machine = await kiste([...args, "--json"], { env, fetch: older.fetch });
    expect(machine.code).toBe(1);
    expect(JSON.parse(machine.stdout).error.code).toBe("fixed_in_before_comment");
  });

  test("ein Kommentar an einem Kandidaten: neutral „version“ (der Kommentar sagt nicht, ob sein Asset ein Set ist), nie „v“", async () => {
    const { fetch } = commentServer({
      onResolve: () => json(comment({ assetId: "s1", version: 4, state: "resolved" })),
    });
    const result = await kiste(["comment", "--resolve", "c1"], { env, fetch });
    expect(result.stdout).toBe("Resolved comment c1 on version 4.\n");
  });

  test("ein unbekannter Thread: Exit 1", async () => {
    const { fetch } = commentServer();
    const result = await kiste(["comment", "--resolve", "unbekannt"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("kiste: Comment unbekannt not found.\n");
  });
});

describe("comment: Aufruffehler (Exit 2), bevor etwas gesendet wird", () => {
  test.each([
    [["comment"], "comment takes the asset"],
    [["comment", "space/anker"], "Give the comment text as one argument"],
    [["comment", "space/anker", "zwei", "Wörter"], "Give the comment text as one argument"],
    [["comment", "space/anker", "   "], "must not be empty"],
    [["comment", "anker", "x"], 'Expected an asset reference like "project/asset"'],
    [["comment", "space/anker", "x", "--version", "0"], "--version must be a whole number"],
    [["comment", "space/anker", "x", "--fixed-in", "2"], "--fixed-in only goes with --resolve"],
    [["comment", "space/anker", "x", "--reply", "c1"], "Give the comment text"],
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
    [["comment", "space/anker", "x".repeat(COMMENT_MAX_LENGTH + 1)], "too long"],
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

test("der Server zitiert das Token in einer Fehlermeldung: es steht in keiner Ausgabe", async () => {
  const { fetch } = commentServer({
    onCreate: () => json({ error: { code: "boom", message: `kaputt: Bearer ${TOKEN}` } }, 500),
  });
  for (const extra of [[], ["--json"]]) {
    const result = await kiste(["comment", "space/anker", "x", ...extra], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).toContain("HTTP 500");
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
  }
});

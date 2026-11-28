import { describe, expect, test } from "vitest";
import { ASSET, json, kiste, recordingFetch, SERVER, TOKEN, VERSION } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

function statusServer(options: { forbidden?: boolean } = {}) {
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: (r) =>
      r.query.get("ref") === "space/anker"
        ? json(ASSET)
        : json({ error: { code: "not_found", message: "Asset nicht gefunden" } }, 404),
    [`POST ${API}/assets/a1/versions/2/status`]: (r) =>
      options.forbidden
        ? json(
            {
              error: {
                code: "agent_status_forbidden",
                message:
                  "Agenten setzen nur draft oder review; Freigeben und Verwerfen bleibt Menschen vorbehalten",
              },
            },
            403,
          )
        : json({ ...VERSION, status: JSON.parse(r.body.toString()).status }),
    [`POST ${API}/assets/a1/versions/1/status`]: (r) =>
      json({ ...VERSION, number: 1, status: JSON.parse(r.body.toString()).status }),
  });
}

describe("status", () => {
  test("setzt den Status der aktuellen Version, mit Begründung", async () => {
    const { fetch, requests } = statusServer();
    const result = await kiste(["status", "space/anker", "approved", "--reason", "sieht gut aus"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Status of space/anker version 2 is now approved (sieht gut aus).\n",
    );
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET ${API}/assets/by-ref`,
      `POST ${API}/assets/a1/versions/2/status`,
    ]);
    expect(JSON.parse(requests[1]?.body.toString() ?? "")).toEqual({
      status: "approved",
      reason: "sieht gut aus",
    });
  });

  test("--version wählt eine andere Version; die Option darf zwischen den Argumenten stehen", async () => {
    const { fetch, requests } = statusServer();
    const result = await kiste(["status", "space/anker", "--version", "1", "review"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Status of space/anker version 1 is now review.\n");
    expect(requests.at(-1)?.path).toBe(`${API}/assets/a1/versions/1/status`);
    expect(JSON.parse(requests.at(-1)?.body.toString() ?? "")).toEqual({ status: "review" });
  });

  test("--json: die Version, wie die API sie liefert", async () => {
    const result = await kiste(["status", "space/anker", "draft", "--json"], {
      env,
      fetch: statusServer().fetch,
    });
    expect(JSON.parse(result.stdout)).toEqual({ ...VERSION, status: "draft" });
    expect(result.stderr).toBe("");
  });

  test("403 für Agenten bei approved und rejected: eine verständliche Meldung, nicht der deutsche Satz", async () => {
    const { fetch } = statusServer({ forbidden: true });
    for (const wanted of ["approved", "rejected"]) {
      const result = await kiste(["status", "space/anker", wanted], { env, fetch });
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe(
        "kiste: Agents may only set the status draft or review, and not on a version a human approved or rejected. Approving or rejecting is up to a human; to change an approved or rejected version, upload a new one. (HTTP 403)\n",
      );
    }
    const machine = await kiste(["status", "space/anker", "approved", "--json"], { env, fetch });
    expect(JSON.parse(machine.stdout).error).toEqual({
      code: "agent_status_forbidden",
      message:
        "Agents may only set the status draft or review, and not on a version a human approved or rejected. Approving or rejecting is up to a human; to change an approved or rejected version, upload a new one. (HTTP 403)",
      serverCode: "agent_status_forbidden",
    });
    expect(machine.stderr).toBe("");
  });

  test("ein anderes 403 bleibt ein allgemeines „Not allowed“ mit dem Satz des Servers", async () => {
    const { fetch } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ASSET),
      [`POST ${API}/assets/a1/versions/2/status`]: () =>
        json({ error: { code: "forbidden", message: "Token ohne Schreibrecht" } }, 403),
    });
    const result = await kiste(["status", "space/anker", "draft"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("kiste: Not allowed (HTTP 403): Token ohne Schreibrecht\n");
  });

  test("--json nennt den Code des Servers als serverCode: insufficient_scope heißt sonst nur forbidden", async () => {
    const { fetch } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ASSET),
      [`POST ${API}/assets/a1/versions/2/status`]: () =>
        json(
          { error: { code: "insufficient_scope", message: "Dem Token fehlt der Scope „write“" } },
          403,
        ),
    });
    const machine = await kiste(["status", "space/anker", "draft", "--json"], { env, fetch });
    expect(machine.code).toBe(1);
    expect(JSON.parse(machine.stdout)).toEqual({
      error: {
        code: "forbidden",
        message: "Not allowed (HTTP 403): Dem Token fehlt der Scope „write“",
        serverCode: "insufficient_scope",
      },
    });
    // Menschen sehen dieselbe Meldung wie bisher, ohne den Code.
    const human = await kiste(["status", "space/anker", "draft"], { env, fetch });
    expect(human.stderr).toBe("kiste: Not allowed (HTTP 403): Dem Token fehlt der Scope „write“\n");

    // Auch nach einer eigenen Meldung der CLI (hier für 404) bleibt der Code des Servers.
    const missing = await kiste(["status", "space/gibtsnicht", "draft", "--json"], {
      env,
      fetch: statusServer().fetch,
    });
    expect(JSON.parse(missing.stdout).error).toMatchObject({
      code: "not_found",
      serverCode: "not_found",
    });
  });

  test("409 already_rejected: eine verständliche Meldung statt „HTTP 409“, --json nennt den Code", async () => {
    const { fetch, requests } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ASSET),
      [`POST ${API}/assets/a1/versions/2/status`]: () =>
        json(
          {
            error: {
              code: "already_rejected",
              message: "Die Version ist schon verworfen, mit einer anderen Begründung",
              details: { reason: "zu dunkel", by: null, at: "2026-10-01T10:00:00.000Z" },
            },
          },
          409,
        ),
    });
    const text =
      "The version was already rejected with a different reason; the first reason stays. Repeat the command with the same --reason, or without one, to confirm it. (HTTP 409)";
    const result = await kiste(["status", "space/anker", "rejected", "--reason", "zu hell"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(`kiste: ${text}\n`);
    expect(JSON.parse(requests[1]?.body.toString() ?? "")).toEqual({
      status: "rejected",
      reason: "zu hell",
    });

    const machine = await kiste(
      ["status", "space/anker", "rejected", "--reason", "zu hell", "--json"],
      { env, fetch },
    );
    expect(machine.code).toBe(1);
    expect(JSON.parse(machine.stdout)).toEqual({
      error: { code: "already_rejected", message: text, serverCode: "already_rejected" },
    });
    expect(machine.stderr).toBe("");
  });

  test("403 insufficient_role: die Rolle erklärt, nicht der deutsche Satz", async () => {
    const { fetch } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ASSET),
      [`POST ${API}/assets/a1/versions/2/status`]: () =>
        json(
          {
            error: {
              code: "insufficient_role",
              message: "Dafür braucht es die Rolle Bearbeiter",
              details: { required: "editor", role: "viewer" },
            },
          },
          403,
        ),
    });
    const result = await kiste(["status", "space/anker", "review"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      "kiste: Your role in this project does not allow this. Ask a project admin for a higher role; an API token acts as editor at most. (HTTP 403)\n",
    );
  });

  test("unbekanntes Asset, unbekannte Version, Asset ohne aktuelle Version", async () => {
    const { fetch } = statusServer();
    const unknown = await kiste(["status", "space/gibtsnicht", "draft"], { env, fetch });
    expect(unknown.stderr).toContain("Asset space/gibtsnicht not found");
    const noVersion = await kiste(["status", "space/anker", "draft", "--version", "7"], {
      env,
      fetch,
    });
    expect(noVersion.code).toBe(1);
    expect(noVersion.stderr).toContain("Version 7 of space/anker not found");

    const set = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () =>
        json({ ...ASSET, kind: "candidate_set", currentVersion: null }),
    });
    const empty = await kiste(["status", "space/anker", "draft"], { env, fetch: set.fetch });
    expect(empty.code).toBe(1);
    expect(empty.stderr).toContain("has no current version");
    expect(set.requests).toHaveLength(1);
  });

  test.each([
    [["status"], /two arguments/],
    [["status", "space/anker"], /two arguments/],
    [["status", "space/anker", "draft", "x"], /two arguments/],
    [["status", "anker", "draft"], /project\/asset/],
    [
      ["status", "space/anker", "fertig"],
      /status must be one of draft, review, approved, rejected, not "fertig"/,
    ],
    [
      ["status", "space/anker", "draft", "--version", "0"],
      /--version must be a whole number from 1 or more/,
    ],
  ])("Aufruffehler %j: Exit 2, ohne Anfrage", async (argv, message) => {
    const { fetch, requests } = statusServer();
    const result = await kiste(argv, { env, fetch });
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(message);
    expect(requests).toEqual([]);
  });
});

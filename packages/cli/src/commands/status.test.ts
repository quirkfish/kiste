import { describe, expect, test } from "vitest";
import { ASSET, json, kiste, recordingFetch, SERVER, TOKEN, VERSION } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

function statusServer(options: { forbidden?: boolean } = {}) {
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: (r) =>
      r.query.get("ref") === "space/anchor"
        ? json(ASSET)
        : json({ error: { code: "not_found", message: "Asset not found" } }, 404),
    [`POST ${API}/assets/a1/versions/2/status`]: (r) =>
      options.forbidden
        ? json(
            {
              error: {
                code: "agent_status_forbidden",
                message:
                  "Agents may only set draft or review; approving and rejecting is up to humans",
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
  test("sets the status of the current version, with a reason", async () => {
    const { fetch, requests } = statusServer();
    const result = await kiste(["status", "space/anchor", "approved", "--reason", "looks good"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Status of space/anchor version 2 is now approved (looks good).\n");
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET ${API}/assets/by-ref`,
      `POST ${API}/assets/a1/versions/2/status`,
    ]);
    expect(JSON.parse(requests[1]?.body.toString() ?? "")).toEqual({
      status: "approved",
      reason: "looks good",
    });
  });

  test("--version picks another version; the option may stand between the arguments", async () => {
    const { fetch, requests } = statusServer();
    const result = await kiste(["status", "space/anchor", "--version", "1", "review"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Status of space/anchor version 1 is now review.\n");
    expect(requests.at(-1)?.path).toBe(`${API}/assets/a1/versions/1/status`);
    expect(JSON.parse(requests.at(-1)?.body.toString() ?? "")).toEqual({ status: "review" });
  });

  test("--json: the version as the API returns it", async () => {
    const result = await kiste(["status", "space/anchor", "draft", "--json"], {
      env,
      fetch: statusServer().fetch,
    });
    expect(JSON.parse(result.stdout)).toEqual({ ...VERSION, status: "draft" });
    expect(result.stderr).toBe("");
  });

  test("403 for agents on approved and rejected: an understandable message, not the server's sentence", async () => {
    const { fetch } = statusServer({ forbidden: true });
    for (const wanted of ["approved", "rejected"]) {
      const result = await kiste(["status", "space/anchor", wanted], { env, fetch });
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe(
        "kiste: Agents may only set the status draft or review, and not on a version a human approved or rejected. Approving or rejecting is up to a human; to change an approved or rejected version, upload a new one. (HTTP 403)\n",
      );
    }
    const machine = await kiste(["status", "space/anchor", "approved", "--json"], { env, fetch });
    expect(JSON.parse(machine.stdout).error).toEqual({
      code: "agent_status_forbidden",
      message:
        "Agents may only set the status draft or review, and not on a version a human approved or rejected. Approving or rejecting is up to a human; to change an approved or rejected version, upload a new one. (HTTP 403)",
      serverCode: "agent_status_forbidden",
    });
    expect(machine.stderr).toBe("");
  });

  test("another 403 stays a general “Not allowed” with the server's sentence", async () => {
    const { fetch } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ASSET),
      [`POST ${API}/assets/a1/versions/2/status`]: () =>
        json({ error: { code: "forbidden", message: "Token without write access" } }, 403),
    });
    const result = await kiste(["status", "space/anchor", "draft"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("kiste: Not allowed (HTTP 403): Token without write access\n");
  });

  test("--json names the server's code as serverCode: insufficient_scope would otherwise only say forbidden", async () => {
    const { fetch } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ASSET),
      [`POST ${API}/assets/a1/versions/2/status`]: () =>
        json(
          { error: { code: "insufficient_scope", message: "The token lacks the scope 'write'" } },
          403,
        ),
    });
    const machine = await kiste(["status", "space/anchor", "draft", "--json"], { env, fetch });
    expect(machine.code).toBe(1);
    expect(JSON.parse(machine.stdout)).toEqual({
      error: {
        code: "forbidden",
        message: "Not allowed (HTTP 403): The token lacks the scope 'write'",
        serverCode: "insufficient_scope",
      },
    });
    // Humans see the same message as before, without the code.
    const human = await kiste(["status", "space/anchor", "draft"], { env, fetch });
    expect(human.stderr).toBe("kiste: Not allowed (HTTP 403): The token lacks the scope 'write'\n");

    // Even after a message of the CLI's own (here for 404) the server's code stays.
    const missing = await kiste(["status", "space/does-not-exist", "draft", "--json"], {
      env,
      fetch: statusServer().fetch,
    });
    expect(JSON.parse(missing.stdout).error).toMatchObject({
      code: "not_found",
      serverCode: "not_found",
    });
  });

  test("409 already_rejected: an understandable message instead of “HTTP 409”, --json names the code", async () => {
    const { fetch, requests } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ASSET),
      [`POST ${API}/assets/a1/versions/2/status`]: () =>
        json(
          {
            error: {
              code: "already_rejected",
              message: "The version is already rejected with a different reason",
              details: { reason: "too dark", by: null, at: "2026-10-01T10:00:00.000Z" },
            },
          },
          409,
        ),
    });
    const text =
      "The version was already rejected with a different reason; the first reason stays. Repeat the command with the same --reason, or without one, to confirm it. (HTTP 409)";
    const result = await kiste(["status", "space/anchor", "rejected", "--reason", "too bright"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(`kiste: ${text}\n`);
    expect(JSON.parse(requests[1]?.body.toString() ?? "")).toEqual({
      status: "rejected",
      reason: "too bright",
    });

    const machine = await kiste(
      ["status", "space/anchor", "rejected", "--reason", "too bright", "--json"],
      { env, fetch },
    );
    expect(machine.code).toBe(1);
    expect(JSON.parse(machine.stdout)).toEqual({
      error: { code: "already_rejected", message: text, serverCode: "already_rejected" },
    });
    expect(machine.stderr).toBe("");
  });

  test("403 insufficient_role: the role explained, not the server's sentence", async () => {
    const { fetch } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ASSET),
      [`POST ${API}/assets/a1/versions/2/status`]: () =>
        json(
          {
            error: {
              code: "insufficient_role",
              message: "This requires the role editor",
              details: { required: "editor", role: "viewer" },
            },
          },
          403,
        ),
    });
    const result = await kiste(["status", "space/anchor", "review"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      "kiste: Your role in this project does not allow this. Ask a project admin for a higher role; an API token acts as editor at most. (HTTP 403)\n",
    );
  });

  test("unknown asset, unknown version, asset without a current version", async () => {
    const { fetch } = statusServer();
    const unknown = await kiste(["status", "space/does-not-exist", "draft"], { env, fetch });
    expect(unknown.stderr).toContain("Asset space/does-not-exist not found");
    const noVersion = await kiste(["status", "space/anchor", "draft", "--version", "7"], {
      env,
      fetch,
    });
    expect(noVersion.code).toBe(1);
    expect(noVersion.stderr).toContain("Version 7 of space/anchor not found");

    const set = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () =>
        json({ ...ASSET, kind: "candidate_set", currentVersion: null }),
    });
    const empty = await kiste(["status", "space/anchor", "draft"], { env, fetch: set.fetch });
    expect(empty.code).toBe(1);
    expect(empty.stderr).toContain("has no current version");
    expect(set.requests).toHaveLength(1);
  });

  test.each([
    [["status"], /two arguments/],
    [["status", "space/anchor"], /two arguments/],
    [["status", "space/anchor", "draft", "x"], /two arguments/],
    [["status", "anchor", "draft"], /project\/asset/],
    [
      ["status", "space/anchor", "done"],
      /status must be one of draft, review, approved, rejected, not "done"/,
    ],
    [
      ["status", "space/anchor", "draft", "--version", "0"],
      /--version must be a whole number from 1 or more/,
    ],
  ])("usage error %j: exit 2, without a request", async (argv, message) => {
    const { fetch, requests } = statusServer();
    const result = await kiste(argv, { env, fetch });
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(message);
    expect(requests).toEqual([]);
  });
});

import { STATUS_REASON_MAX_LENGTH } from "@kiste/core";
import { describe, expect, test } from "vitest";
import { HINTS } from "../mcp-tools.ts";
import { TEST_PUBLIC_URL, testApp } from "../testing.ts";

/** Anchor with two versions (version 2 is current) and Cabin with one. */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Moonbase" });
  const sha = await t.upload("png", "image/png");
  const version = { files: [{ path: "a.png", sha256: sha, role: "main" }] };
  const { body: anchor } = await t.api("POST", "/assets", {
    project: "moonbase",
    name: "Anchor",
    version,
  });
  await t.api("POST", `/assets/${anchor.id}/versions`, version);
  const { body: cabin } = await t.api("POST", "/assets", {
    project: "moonbase",
    name: "Cabin",
    version,
  });
  const setStatus = (assetId: string, n: number, body: unknown) =>
    t.api("POST", `/assets/${assetId}/versions/${n}/status`, body);
  /** Sets `updated_at` far back so an activity becomes visible for sure. */
  const resetActivity = (assetId: string) =>
    t.db.$client.prepare("UPDATE assets SET updated_at = 1000 WHERE id = ?").run(assetId);
  const updatedAt = async (assetId: string) =>
    new Date((await t.api("GET", `/assets/${assetId}`)).body.updatedAt).getTime();
  return { ...t, anchor, cabin, setStatus, resetActivity, updatedAt, version };
}

describe("setting the status", () => {
  test("status with a reason; the version, the asset and the history show it", async () => {
    const { api, anchor, setStatus } = await setup();

    const res = await setStatus(anchor.id, 2, { status: "rejected", reason: "  Too dark  " });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ number: 2, status: "rejected" });
    expect((await api("GET", `/assets/${anchor.id}`)).body).toMatchObject({
      status: "rejected",
      currentVersion: 2,
    });
    expect((await api("GET", `/assets/${anchor.id}/versions/2`)).body.status).toBe("rejected");
    expect(
      (await api("GET", "/search?status=rejected")).body.items.map((a: { id: string }) => a.id),
    ).toEqual([anchor.id]);

    const history = await api("GET", `/assets/${anchor.id}/versions/2/status-history`);
    expect(history.status).toBe(200);
    expect(history.body.items).toHaveLength(1);
    expect(history.body.items[0]).toMatchObject({
      assetId: anchor.id,
      versionId: res.body.id,
      version: 2,
      from: "draft",
      to: "rejected",
      reason: "Too dark",
      actor: null, // the admin token has no user
    });
    expect(history.body.items[0].createdAt).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  test("every change to another status is allowed; without a reason `reason: null`", async () => {
    const { api, anchor, setStatus } = await setup();
    for (const status of ["review", "approved", "draft", "rejected", "approved"]) {
      expect((await setStatus(anchor.id, 2, { status })).body.status).toBe(status);
    }
    const { items } = (await api("GET", `/assets/${anchor.id}/versions/2/status-history`)).body;
    expect(items.map((c: { from: string; to: string }) => `${c.from}>${c.to}`)).toEqual([
      "draft>review",
      "review>approved",
      "approved>draft",
      "draft>rejected",
      "rejected>approved",
    ]);
    expect(items.every((c: { reason: unknown }) => c.reason === null)).toBe(true);
  });

  test("the same status: 200 with the unchanged version, no entry, no activity", async () => {
    const { api, anchor, setStatus, resetActivity, updatedAt } = await setup();
    const before = (await api("GET", `/assets/${anchor.id}/versions/2`)).body;
    resetActivity(anchor.id);

    const same = await setStatus(anchor.id, 2, { status: "draft", reason: "nichts" });
    expect(same.status).toBe(200);
    expect(same.body).toEqual(before);
    expect((await api("GET", `/assets/${anchor.id}/status-history`)).body.items).toEqual([]);
    expect(await updatedAt(anchor.id)).toBe(1000);
  });

  test("a status change counts as activity of the asset, even for an older version", async () => {
    const { anchor, cabin, setStatus, resetActivity, updatedAt } = await setup();
    resetActivity(anchor.id);
    resetActivity(cabin.id);
    await setStatus(anchor.id, 1, { status: "review" });
    expect(await updatedAt(anchor.id)).toBeGreaterThan(1000);
    expect(await updatedAt(cabin.id)).toBe(1000);
  });

  test("actor: user and agent with names, the admin token without", async () => {
    const { api, anchor, user, agent, token } = await setup();
    const anna = user("anna", { projects: { moonbase: "editor" } });
    // Agents work with tokens; an agent's session would have no reach (ADR 0016).
    const botAgent = agent("comfy-bot");
    const bot = token(botAgent.id);

    expect(
      (await anna.request("POST", `/assets/${anchor.id}/versions/2/status`, { status: "review" }))
        .status,
    ).toBe(200);
    expect(
      (
        await bot.request("POST", `/assets/${anchor.id}/versions/2/status`, {
          status: "draft",
          reason: "Not finished yet",
        })
      ).status,
    ).toBe(200);
    await api("POST", `/assets/${anchor.id}/versions/2/status`, { status: "approved" });

    // Users see the history too; activity from everyone signed in.
    const { items } = (await anna.request("GET", `/assets/${anchor.id}/versions/2/status-history`))
      .body;
    expect(items.map((c: { actor: unknown }) => c.actor)).toEqual([
      { id: anna.id, handle: "anna", name: "anna", kind: "human" },
      { id: botAgent.id, handle: "comfy-bot", name: "comfy-bot", kind: "agent" },
      null,
    ]);
  });

  test("history per version and per asset, oldest first", async () => {
    const { api, anchor, cabin, setStatus } = await setup();
    await setStatus(anchor.id, 2, { status: "review" });
    await setStatus(anchor.id, 1, { status: "rejected", reason: "old" });
    await setStatus(anchor.id, 2, { status: "approved" });
    await setStatus(cabin.id, 1, { status: "approved" });

    const perAsset = (await api("GET", `/assets/${anchor.id}/status-history`)).body.items;
    expect(perAsset.map((c: { version: number; to: string }) => [c.version, c.to])).toEqual([
      [2, "review"],
      [1, "rejected"],
      [2, "approved"],
    ]);
    const v1 = (await api("GET", `/assets/${anchor.id}/versions/1/status-history`)).body.items;
    expect(v1.map((c: { reason: string }) => c.reason)).toEqual(["old"]);
    expect((await api("GET", `/assets/${cabin.id}/status-history`)).body.items).toHaveLength(1);
  });

  test("invalid inputs → 400 validation_failed, nothing changes", async () => {
    const { api, anchor, setStatus } = await setup();
    for (const body of [
      {},
      { reason: "without status" },
      { status: "finished" },
      { status: "approved", reason: 5 },
      { status: "approved", reason: "x".repeat(STATUS_REASON_MAX_LENGTH + 1) },
      { status: "approved", reasons: "Tippfehler" },
    ]) {
      const res = await setStatus(anchor.id, 2, body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("validation_failed");
    }
    expect((await api("GET", `/assets/${anchor.id}/versions/2`)).body.status).toBe("draft");
    expect((await api("GET", `/assets/${anchor.id}/status-history`)).body.items).toEqual([]);
  });

  test("reason: exactly 2,000 characters pass, only spaces count as none", async () => {
    const { api, anchor, setStatus } = await setup();
    // "ä" is deliberately non-ASCII: the limit counts characters, not bytes.
    const longest = "ä".repeat(STATUS_REASON_MAX_LENGTH);
    expect((await setStatus(anchor.id, 2, { status: "rejected", reason: longest })).status).toBe(
      200,
    );
    expect((await setStatus(anchor.id, 2, { status: "review", reason: "   " })).status).toBe(200);
    const { items } = (await api("GET", `/assets/${anchor.id}/status-history`)).body;
    expect(items.map((c: { reason: string | null }) => c.reason)).toEqual([longest, null]);
  });

  test("unknown asset or unknown version → 404", async () => {
    const { api, anchor, setStatus } = await setup();
    expect((await setStatus(anchor.id, 9, { status: "approved" })).status).toBe(404);
    expect((await setStatus("does-not-exist", 1, { status: "approved" })).status).toBe(404);
    expect((await api("GET", `/assets/${anchor.id}/versions/9/status-history`)).status).toBe(404);
    expect((await api("GET", "/assets/does-not-exist/versions/1/status-history")).status).toBe(404);
    expect((await api("GET", "/assets/does-not-exist/status-history")).status).toBe(404);
  });

  test("without sign-in 401; with a cookie only from the own origin (CSRF)", async () => {
    const { app, anchor, user } = await setup();
    const path = `/api/v1/assets/${anchor.id}/versions/2/status`;
    const post = (headers: Record<string, string>) =>
      app.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ status: "approved" }),
      });
    const anna = user("anna", { projects: { moonbase: "editor" } });

    expect((await post({})).status).toBe(401);
    expect((await app.request(`${path}-history`)).status).toBe(401);
    expect((await app.request(`/api/v1/assets/${anchor.id}/status-history`)).status).toBe(401);
    expect((await post({ Cookie: anna.cookie, Origin: "http://evil.example" })).status).toBe(403);
    expect((await post({ Cookie: anna.cookie })).status).toBe(403);
    expect((await anna.request("GET", `/assets/${anchor.id}/versions/2`)).body.status).toBe(
      "draft",
    );

    expect((await post({ Cookie: anna.cookie, Origin: TEST_PUBLIC_URL })).status).toBe(200);
  });
});

describe("second rejection", () => {
  /** Reasons of the history rows of Anchor v2 that lead to `rejected`. */
  const rejections = async (s: Awaited<ReturnType<typeof setup>>) =>
    (await s.api("GET", `/assets/${s.anchor.id}/versions/2/status-history`)).body.items
      .filter((c: { to: string }) => c.to === "rejected")
      .map((c: { reason: string | null }) => c.reason);

  test("with a different reason: 409 already_rejected with the existing rejection, the first reason stays", async () => {
    const s = await setup();
    const anna = s.user("anna", { projects: { moonbase: "editor" } });
    const bo = s.user("bo", { projects: { moonbase: "editor" } });
    const first = await anna.request("POST", `/assets/${s.anchor.id}/versions/2/status`, {
      status: "rejected",
      reason: "Too dark",
    });
    expect(first.status).toBe(200);
    const [history] = (await s.api("GET", `/assets/${s.anchor.id}/versions/2/status-history`)).body
      .items;

    const second = await bo.request("POST", `/assets/${s.anchor.id}/versions/2/status`, {
      status: "rejected",
      reason: "Wrong color",
    });
    expect(second.status).toBe(409);
    expect(second.body.error).toEqual({
      code: "already_rejected",
      message: expect.any(String),
      details: {
        reason: "Too dark",
        by: { id: anna.id, handle: "anna", name: "anna", kind: "human" },
        at: history.createdAt,
      },
    });
    expect(await rejections(s)).toEqual(["Too dark"]);
    expect((await s.api("GET", `/assets/${s.anchor.id}/versions/2`)).body.status).toBe("rejected");
  });

  test("the same or an empty reason: 200 without a new history row (safe repetition)", async () => {
    const s = await setup();
    await s.setStatus(s.anchor.id, 2, { status: "rejected", reason: "Too dark" });
    s.resetActivity(s.anchor.id);
    for (const body of [
      { status: "rejected", reason: "Too dark" },
      { status: "rejected", reason: "  Too dark " },
      { status: "rejected" },
      { status: "rejected", reason: "   " },
    ]) {
      const res = await s.setStatus(s.anchor.id, 2, body);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("rejected");
    }
    expect(await rejections(s)).toEqual(["Too dark"]);
    expect(await s.updatedAt(s.anchor.id)).toBe(1000);
  });

  test("first rejection without a reason, second with one: 409, `details.reason` null", async () => {
    const s = await setup();
    await s.setStatus(s.anchor.id, 2, { status: "rejected" });
    const res = await s.setStatus(s.anchor.id, 2, {
      status: "rejected",
      reason: "After all: too dark",
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: "already_rejected",
      details: { reason: null, by: null, at: expect.stringMatching(/^\d{4}-/) },
    });
    expect(await rejections(s)).toEqual([null]);
  });

  test("rejected before the history (no history row): 409 only with a non-empty reason", async () => {
    const s = await setup();
    s.db.$client
      .prepare("UPDATE versions SET status = 'rejected' WHERE asset_id = ? AND number = 2")
      .run(s.anchor.id);
    expect((await s.setStatus(s.anchor.id, 2, { status: "rejected" })).status).toBe(200);
    const res = await s.setStatus(s.anchor.id, 2, { status: "rejected", reason: "Too dark" });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ reason: null, by: null, at: null });
    expect(await rejections(s)).toEqual([]);
  });

  test("every other change stays unchanged, even with a reason", async () => {
    const s = await setup();
    await s.setStatus(s.anchor.id, 2, { status: "rejected", reason: "Too dark" });
    expect((await s.setStatus(s.anchor.id, 2, { status: "review", reason: "new" })).status).toBe(
      200,
    );
    expect((await s.setStatus(s.anchor.id, 2, { status: "review", reason: "anders" })).status).toBe(
      200,
    );
    // After a change away, the next rejection is a new one, with its own reason.
    expect(
      (await s.setStatus(s.anchor.id, 2, { status: "rejected", reason: "Wrong color" })).status,
    ).toBe(200);
    expect(await rejections(s)).toEqual(["Too dark", "Wrong color"]);
  });

  test("two concurrent rejections with different reasons: exactly one wins, the other 409", async () => {
    const s = await setup();
    const anna = s.user("anna", { projects: { moonbase: "editor" } });
    const bo = s.user("bo", { projects: { moonbase: "editor" } });
    const reject = (who: typeof anna, reason: string) =>
      who.request("POST", `/assets/${s.anchor.id}/versions/2/status`, {
        status: "rejected",
        reason,
      });
    const results = await Promise.all([reject(anna, "Too dark"), reject(bo, "Wrong color")]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const lost = results.find((r) => r.status === 409);
    const kept = await rejections(s);
    expect(kept).toHaveLength(1);
    // Whoever loses learns the other's reason; no reason gets lost silently.
    expect(lost?.body.error.details.reason).toBe(kept[0]);
  });

  test("an agent still gets 403 agent_status_forbidden for `rejected`, even on an already rejected version", async () => {
    const s = await setup();
    await s.setStatus(s.anchor.id, 2, { status: "rejected", reason: "Too dark" });
    const bot = s.token(s.agent("comfy-bot").id);
    for (const reason of [undefined, "Too dark", "anders"]) {
      const res = await bot.request("POST", `/assets/${s.anchor.id}/versions/2/status`, {
        status: "rejected",
        reason,
      });
      expect([res.status, res.body.error.code]).toEqual([403, "agent_status_forbidden"]);
    }
  });

  test("errors without `details` keep their format", async () => {
    const s = await setup();
    const res = await s.setStatus(s.anchor.id, 9, { status: "approved" });
    expect(res.status).toBe(404);
    expect(Object.keys(res.body.error).sort()).toEqual(["code", "message"]);
  });

  test("MCP tools have a hint for `already_rejected`, and the OpenAPI contract names the 409", async () => {
    expect(HINTS.already_rejected).toContain("error.details");
    const { app } = await setup();
    const spec = (await (await app.request("/api/v1/openapi.json")).json()) as {
      paths: Record<string, { post: { responses: Record<string, { description: string }> } }>;
    };
    const responses = spec.paths["/assets/{id}/versions/{n}/status"]?.post.responses;
    expect(responses?.["409"]?.description).toContain("already_rejected");
  });
});

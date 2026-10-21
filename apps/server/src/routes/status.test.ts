import { STATUS_REASON_MAX_LENGTH } from "@kiste/core";
import { describe, expect, test } from "vitest";
import { HINTS } from "../mcp-tools.ts";
import { TEST_PUBLIC_URL, testApp } from "../testing.ts";

/** Anker mit zwei Versionen (Version 2 ist aktuell) und Kabine mit einer. */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Space Boys" });
  const sha = await t.upload("png", "image/png");
  const version = { files: [{ path: "a.png", sha256: sha, role: "main" }] };
  const { body: anker } = await t.api("POST", "/assets", {
    project: "space-boys",
    name: "Anker",
    version,
  });
  await t.api("POST", `/assets/${anker.id}/versions`, version);
  const { body: kabine } = await t.api("POST", "/assets", {
    project: "space-boys",
    name: "Kabine",
    version,
  });
  const setStatus = (assetId: string, n: number, body: unknown) =>
    t.api("POST", `/assets/${assetId}/versions/${n}/status`, body);
  /** Setzt `updated_at` weit zurück, damit eine Aktivität sicher sichtbar wird. */
  const resetActivity = (assetId: string) =>
    t.db.$client.prepare("UPDATE assets SET updated_at = 1000 WHERE id = ?").run(assetId);
  const updatedAt = async (assetId: string) =>
    new Date((await t.api("GET", `/assets/${assetId}`)).body.updatedAt).getTime();
  return { ...t, anker, kabine, setStatus, resetActivity, updatedAt, version };
}

describe("Status setzen", () => {
  test("Status mit Begründung; die Version, das Asset und der Verlauf zeigen ihn", async () => {
    const { api, anker, setStatus } = await setup();

    const res = await setStatus(anker.id, 2, { status: "rejected", reason: "  Zu dunkel  " });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ number: 2, status: "rejected" });
    expect((await api("GET", `/assets/${anker.id}`)).body).toMatchObject({
      status: "rejected",
      currentVersion: 2,
    });
    expect((await api("GET", `/assets/${anker.id}/versions/2`)).body.status).toBe("rejected");
    expect(
      (await api("GET", "/search?status=rejected")).body.items.map((a: { id: string }) => a.id),
    ).toEqual([anker.id]);

    const history = await api("GET", `/assets/${anker.id}/versions/2/status-history`);
    expect(history.status).toBe(200);
    expect(history.body.items).toHaveLength(1);
    expect(history.body.items[0]).toMatchObject({
      assetId: anker.id,
      versionId: res.body.id,
      version: 2,
      from: "draft",
      to: "rejected",
      reason: "Zu dunkel",
      actor: null, // das Admin-Token hat keinen Benutzer
    });
    expect(history.body.items[0].createdAt).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  test("jeder Wechsel zu einem anderen Status ist erlaubt; ohne Begründung `reason: null`", async () => {
    const { api, anker, setStatus } = await setup();
    for (const status of ["review", "approved", "draft", "rejected", "approved"]) {
      expect((await setStatus(anker.id, 2, { status })).body.status).toBe(status);
    }
    const { items } = (await api("GET", `/assets/${anker.id}/versions/2/status-history`)).body;
    expect(items.map((c: { from: string; to: string }) => `${c.from}>${c.to}`)).toEqual([
      "draft>review",
      "review>approved",
      "approved>draft",
      "draft>rejected",
      "rejected>approved",
    ]);
    expect(items.every((c: { reason: unknown }) => c.reason === null)).toBe(true);
  });

  test("gleicher Status: 200 mit der unveränderten Version, kein Eintrag, keine Aktivität", async () => {
    const { api, anker, setStatus, resetActivity, updatedAt } = await setup();
    const before = (await api("GET", `/assets/${anker.id}/versions/2`)).body;
    resetActivity(anker.id);

    const same = await setStatus(anker.id, 2, { status: "draft", reason: "nichts" });
    expect(same.status).toBe(200);
    expect(same.body).toEqual(before);
    expect((await api("GET", `/assets/${anker.id}/status-history`)).body.items).toEqual([]);
    expect(await updatedAt(anker.id)).toBe(1000);
  });

  test("Statuswechsel zählt als Aktivität des Assets, auch bei einer älteren Version", async () => {
    const { anker, kabine, setStatus, resetActivity, updatedAt } = await setup();
    resetActivity(anker.id);
    resetActivity(kabine.id);
    await setStatus(anker.id, 1, { status: "review" });
    expect(await updatedAt(anker.id)).toBeGreaterThan(1000);
    expect(await updatedAt(kabine.id)).toBe(1000);
  });

  test("Akteur: Benutzer und Agent mit Namen, das Admin-Token ohne", async () => {
    const { api, anker, user, agent, token } = await setup();
    const anna = user("anna", { projects: { "space-boys": "editor" } });
    // Agenten arbeiten mit Token; eine Session eines Agenten hätte keine Reichweite (ADR 0016).
    const botAgent = agent("comfy-bot");
    const bot = token(botAgent.id);

    expect(
      (await anna.request("POST", `/assets/${anker.id}/versions/2/status`, { status: "review" }))
        .status,
    ).toBe(200);
    expect(
      (
        await bot.request("POST", `/assets/${anker.id}/versions/2/status`, {
          status: "draft",
          reason: "Noch nicht fertig",
        })
      ).status,
    ).toBe(200);
    await api("POST", `/assets/${anker.id}/versions/2/status`, { status: "approved" });

    // Auch Benutzer sehen den Verlauf; Aktivität von jedem Angemeldeten.
    const { items } = (await anna.request("GET", `/assets/${anker.id}/versions/2/status-history`))
      .body;
    expect(items.map((c: { actor: unknown }) => c.actor)).toEqual([
      { id: anna.id, handle: "anna", name: "anna", kind: "human" },
      { id: botAgent.id, handle: "comfy-bot", name: "comfy-bot", kind: "agent" },
      null,
    ]);
  });

  test("Verlauf je Version und je Asset, älteste zuerst", async () => {
    const { api, anker, kabine, setStatus } = await setup();
    await setStatus(anker.id, 2, { status: "review" });
    await setStatus(anker.id, 1, { status: "rejected", reason: "alt" });
    await setStatus(anker.id, 2, { status: "approved" });
    await setStatus(kabine.id, 1, { status: "approved" });

    const perAsset = (await api("GET", `/assets/${anker.id}/status-history`)).body.items;
    expect(perAsset.map((c: { version: number; to: string }) => [c.version, c.to])).toEqual([
      [2, "review"],
      [1, "rejected"],
      [2, "approved"],
    ]);
    const v1 = (await api("GET", `/assets/${anker.id}/versions/1/status-history`)).body.items;
    expect(v1.map((c: { reason: string }) => c.reason)).toEqual(["alt"]);
    expect((await api("GET", `/assets/${kabine.id}/status-history`)).body.items).toHaveLength(1);
  });

  test("ungültige Eingaben → 400 validation_failed, nichts ändert sich", async () => {
    const { api, anker, setStatus } = await setup();
    for (const body of [
      {},
      { reason: "ohne Status" },
      { status: "fertig" },
      { status: "approved", reason: 5 },
      { status: "approved", reason: "x".repeat(STATUS_REASON_MAX_LENGTH + 1) },
      { status: "approved", reasons: "Tippfehler" },
    ]) {
      const res = await setStatus(anker.id, 2, body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("validation_failed");
    }
    expect((await api("GET", `/assets/${anker.id}/versions/2`)).body.status).toBe("draft");
    expect((await api("GET", `/assets/${anker.id}/status-history`)).body.items).toEqual([]);
  });

  test("Begründung: genau 2.000 Zeichen gehen durch, nur Leerzeichen gelten als keine", async () => {
    const { api, anker, setStatus } = await setup();
    const longest = "ä".repeat(STATUS_REASON_MAX_LENGTH);
    expect((await setStatus(anker.id, 2, { status: "rejected", reason: longest })).status).toBe(
      200,
    );
    expect((await setStatus(anker.id, 2, { status: "review", reason: "   " })).status).toBe(200);
    const { items } = (await api("GET", `/assets/${anker.id}/status-history`)).body;
    expect(items.map((c: { reason: string | null }) => c.reason)).toEqual([longest, null]);
  });

  test("unbekanntes Asset oder unbekannte Version → 404", async () => {
    const { api, anker, setStatus } = await setup();
    expect((await setStatus(anker.id, 9, { status: "approved" })).status).toBe(404);
    expect((await setStatus("gibts-nicht", 1, { status: "approved" })).status).toBe(404);
    expect((await api("GET", `/assets/${anker.id}/versions/9/status-history`)).status).toBe(404);
    expect((await api("GET", "/assets/gibts-nicht/versions/1/status-history")).status).toBe(404);
    expect((await api("GET", "/assets/gibts-nicht/status-history")).status).toBe(404);
  });

  test("ohne Anmeldung 401; mit Cookie nur vom eigenen Origin (CSRF)", async () => {
    const { app, anker, user } = await setup();
    const path = `/api/v1/assets/${anker.id}/versions/2/status`;
    const post = (headers: Record<string, string>) =>
      app.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ status: "approved" }),
      });
    const anna = user("anna", { projects: { "space-boys": "editor" } });

    expect((await post({})).status).toBe(401);
    expect((await app.request(`${path}-history`)).status).toBe(401);
    expect((await app.request(`/api/v1/assets/${anker.id}/status-history`)).status).toBe(401);
    expect((await post({ Cookie: anna.cookie, Origin: "http://evil.example" })).status).toBe(403);
    expect((await post({ Cookie: anna.cookie })).status).toBe(403);
    expect((await anna.request("GET", `/assets/${anker.id}/versions/2`)).body.status).toBe("draft");

    expect((await post({ Cookie: anna.cookie, Origin: TEST_PUBLIC_URL })).status).toBe(200);
  });
});

describe("Zweite Verwerfung (#185, #91-3)", () => {
  /** Begründungen der Verlaufszeilen von Anker v2, die zu `rejected` führen. */
  const rejections = async (s: Awaited<ReturnType<typeof setup>>) =>
    (await s.api("GET", `/assets/${s.anker.id}/versions/2/status-history`)).body.items
      .filter((c: { to: string }) => c.to === "rejected")
      .map((c: { reason: string | null }) => c.reason);

  test("mit abweichender Begründung: 409 already_rejected mit der bestehenden Verwerfung, die erste Begründung bleibt", async () => {
    const s = await setup();
    const anna = s.user("anna", { projects: { "space-boys": "editor" } });
    const bo = s.user("bo", { projects: { "space-boys": "editor" } });
    const first = await anna.request("POST", `/assets/${s.anker.id}/versions/2/status`, {
      status: "rejected",
      reason: "Zu dunkel",
    });
    expect(first.status).toBe(200);
    const [history] = (await s.api("GET", `/assets/${s.anker.id}/versions/2/status-history`)).body
      .items;

    const second = await bo.request("POST", `/assets/${s.anker.id}/versions/2/status`, {
      status: "rejected",
      reason: "Falsche Farbe",
    });
    expect(second.status).toBe(409);
    expect(second.body.error).toEqual({
      code: "already_rejected",
      message: expect.any(String),
      details: {
        reason: "Zu dunkel",
        by: { id: anna.id, handle: "anna", name: "anna", kind: "human" },
        at: history.createdAt,
      },
    });
    expect(await rejections(s)).toEqual(["Zu dunkel"]);
    expect((await s.api("GET", `/assets/${s.anker.id}/versions/2`)).body.status).toBe("rejected");
  });

  test("gleiche oder leere Begründung: 200 ohne neue Verlaufszeile (sicheres Wiederholen)", async () => {
    const s = await setup();
    await s.setStatus(s.anker.id, 2, { status: "rejected", reason: "Zu dunkel" });
    s.resetActivity(s.anker.id);
    for (const body of [
      { status: "rejected", reason: "Zu dunkel" },
      { status: "rejected", reason: "  Zu dunkel " },
      { status: "rejected" },
      { status: "rejected", reason: "   " },
    ]) {
      const res = await s.setStatus(s.anker.id, 2, body);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("rejected");
    }
    expect(await rejections(s)).toEqual(["Zu dunkel"]);
    expect(await s.updatedAt(s.anker.id)).toBe(1000);
  });

  test("erste Verwerfung ohne Begründung, zweite mit: 409, `details.reason` null", async () => {
    const s = await setup();
    await s.setStatus(s.anker.id, 2, { status: "rejected" });
    const res = await s.setStatus(s.anker.id, 2, { status: "rejected", reason: "Doch: zu dunkel" });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: "already_rejected",
      details: { reason: null, by: null, at: expect.stringMatching(/^\d{4}-/) },
    });
    expect(await rejections(s)).toEqual([null]);
  });

  test("verworfen vor dem Verlauf (keine Verlaufszeile): 409 nur bei nicht leerer Begründung", async () => {
    const s = await setup();
    s.db.$client
      .prepare("UPDATE versions SET status = 'rejected' WHERE asset_id = ? AND number = 2")
      .run(s.anker.id);
    expect((await s.setStatus(s.anker.id, 2, { status: "rejected" })).status).toBe(200);
    const res = await s.setStatus(s.anker.id, 2, { status: "rejected", reason: "Zu dunkel" });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ reason: null, by: null, at: null });
    expect(await rejections(s)).toEqual([]);
  });

  test("jeder andere Wechsel bleibt unverändert, auch mit Begründung", async () => {
    const s = await setup();
    await s.setStatus(s.anker.id, 2, { status: "rejected", reason: "Zu dunkel" });
    expect((await s.setStatus(s.anker.id, 2, { status: "review", reason: "neu" })).status).toBe(
      200,
    );
    expect((await s.setStatus(s.anker.id, 2, { status: "review", reason: "anders" })).status).toBe(
      200,
    );
    // Nach einem Wechsel weg ist die nächste Verwerfung eine neue, mit eigener Begründung.
    expect(
      (await s.setStatus(s.anker.id, 2, { status: "rejected", reason: "Falsche Farbe" })).status,
    ).toBe(200);
    expect(await rejections(s)).toEqual(["Zu dunkel", "Falsche Farbe"]);
  });

  test("zwei gleichzeitige Verwerfungen mit verschiedenen Begründungen: genau eine gewinnt, die andere 409", async () => {
    const s = await setup();
    const anna = s.user("anna", { projects: { "space-boys": "editor" } });
    const bo = s.user("bo", { projects: { "space-boys": "editor" } });
    const reject = (who: typeof anna, reason: string) =>
      who.request("POST", `/assets/${s.anker.id}/versions/2/status`, {
        status: "rejected",
        reason,
      });
    const results = await Promise.all([reject(anna, "Zu dunkel"), reject(bo, "Falsche Farbe")]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const lost = results.find((r) => r.status === 409);
    const kept = await rejections(s);
    expect(kept).toHaveLength(1);
    // Wer verliert, erfährt die Begründung der anderen; keine Begründung geht still verloren.
    expect(lost?.body.error.details.reason).toBe(kept[0]);
  });

  test("ein Agent bekommt bei `rejected` weiter 403 agent_status_forbidden, auch bei schon verworfener Version", async () => {
    const s = await setup();
    await s.setStatus(s.anker.id, 2, { status: "rejected", reason: "Zu dunkel" });
    const bot = s.token(s.agent("comfy-bot").id);
    for (const reason of [undefined, "Zu dunkel", "anders"]) {
      const res = await bot.request("POST", `/assets/${s.anker.id}/versions/2/status`, {
        status: "rejected",
        reason,
      });
      expect([res.status, res.body.error.code]).toEqual([403, "agent_status_forbidden"]);
    }
  });

  test("Fehler ohne `details` behalten ihr Format", async () => {
    const s = await setup();
    const res = await s.setStatus(s.anker.id, 9, { status: "approved" });
    expect(res.status).toBe(404);
    expect(Object.keys(res.body.error).sort()).toEqual(["code", "message"]);
  });

  test("MCP-Werkzeuge haben einen Hinweis für `already_rejected`, und der OpenAPI-Vertrag nennt den 409", async () => {
    expect(HINTS.already_rejected).toContain("error.details");
    const { app } = await setup();
    const spec = (await (await app.request("/api/v1/openapi.json")).json()) as {
      paths: Record<string, { post: { responses: Record<string, { description: string }> } }>;
    };
    const responses = spec.paths["/assets/{id}/versions/{n}/status"]?.post.responses;
    expect(responses?.["409"]?.description).toContain("already_rejected");
  });
});

import { STATUS_REASON_MAX_LENGTH } from "@kiste/core";
import { describe, expect, test } from "vitest";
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

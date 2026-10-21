import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

// biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
type Client = { request: (method: string, path: string) => Promise<{ status: number; body: any }> };

/** Die Handles aus `GET /users` (Status 200 vorausgesetzt). */
async function handles(client: Client, query = "") {
  const { status, body } = await client.request("GET", `/users${query}`);
  expect(status, JSON.stringify(body)).toBe(200);
  return body.items.map((u: { handle: string }) => u.handle);
}

/**
 * Projekte A und B; anna in A, ben in A und B, cleo nur in B, dora ohne Mitgliedschaft, eva deaktiviert in A, der
 * globale Admin rainer ohne Mitgliedschaft; zwei Agenten.
 */
async function setup() {
  const t = testApp();
  const a = (await t.api("POST", "/projects", { name: "A" })).body;
  const b = (await t.api("POST", "/projects", { name: "B" })).body;
  const anna = t.user("anna", { projects: { a: "viewer" } });
  const ben = t.user("ben", { projects: { a: "editor", b: "commenter" } });
  const cleo = t.user("cleo", { projects: { b: "project_admin" } });
  const dora = t.user("dora");
  const eva = t.user("eva", { projects: { a: "editor" } });
  t.db.$client.prepare("UPDATE users SET disabled_at = 1 WHERE id = ?").run(eva.id);
  const rainer = t.user("rainer", { isAdmin: true });
  const bot = t.agent("comfy-bot");
  const idle = t.agent("idle-bot");
  return { ...t, a, b, anna, ben, cleo, dora, eva, rainer, bot, idle };
}

describe("GET /users", () => {
  test("Agenten tragen `lastActiveAt` aus der letzten Token-Nutzung (für Admins), Menschen das Feld nicht", async () => {
    const t = testApp();
    t.agent("idle-bot");
    const bot = t.agent("comfy-bot");
    const anna = t.user("anna"); // ohne Mitgliedschaft: Der Admin sieht sie trotzdem.

    const byHandle = async () => {
      const { status, body } = await t.api("GET", "/users");
      expect(status).toBe(200);
      return new Map<string, Record<string, unknown>>(
        body.items.map((u: { handle: string }) => [u.handle, u]),
      );
    };
    const before = await byHandle();
    expect(before.get("comfy-bot")).toMatchObject({ kind: "agent", lastActiveAt: null });
    expect(before.get("idle-bot")).toMatchObject({ lastActiveAt: null });

    const start = Date.now();
    expect((await t.token(bot.id).request("GET", "/projects")).status).toBe(200);
    const after = await byHandle();
    const active = after.get("comfy-bot")?.lastActiveAt;
    expect(typeof active).toBe("string");
    expect(new Date(active as string).getTime()).toBeGreaterThanOrEqual(start);
    expect(new Date(active as string).getTime()).toBeLessThanOrEqual(Date.now());
    expect(after.get("idle-bot")?.lastActiveAt).toBeNull();
    // Bei Menschen fehlt das Feld ganz.
    expect(after.get("anna")).toEqual({ id: anna.id, handle: "anna", name: "anna", kind: "human" });
  });

  test("Menschen sehen einander nur mit gemeinsamem Projekt, sich selbst immer, Agenten immer", async () => {
    const s = await setup();
    expect(await handles(s.anna)).toEqual(["anna", "ben", "comfy-bot", "idle-bot"]);
    expect(await handles(s.cleo)).toEqual(["ben", "cleo", "comfy-bot", "idle-bot"]);
    expect(await handles(s.ben)).toEqual(["anna", "ben", "cleo", "comfy-bot", "idle-bot"]);
    // Ohne Mitgliedschaft: nur sich und die Agenten. Die deaktivierte eva fehlt überall.
    expect(await handles(s.dora)).toEqual(["comfy-bot", "dora", "idle-bot"]);
  });

  test("globale Admins (Session, Admin-Token) sehen alle aktiven Menschen und `lastActiveAt`; sonst fehlt das Feld", async () => {
    const s = await setup();
    const everyone = ["anna", "ben", "cleo", "comfy-bot", "dora", "idle-bot", "rainer"];
    expect(await handles(s.rainer)).toEqual(everyone);
    expect(await handles({ request: s.api })).toEqual(everyone);
    for (const client of [s.rainer, { request: s.api }]) {
      const { body } = await client.request("GET", "/users");
      const agents = body.items.filter((u: { kind: string }) => u.kind === "agent");
      for (const agent of agents) expect(agent).toHaveProperty("lastActiveAt", null);
    }
    // Das Token eines globalen Admins ist kein Admin: Mitglieder irgendeines Projekts plus er selbst, ohne `lastActiveAt`.
    const adminToken = s.token(s.rainer.id);
    expect(await handles(adminToken)).toEqual([
      "anna",
      "ben",
      "cleo",
      "comfy-bot",
      "idle-bot",
      "rainer",
    ]);
    for (const client of [adminToken, s.anna, s.dora, s.token(s.bot.id)]) {
      const { body } = await client.request("GET", "/users");
      for (const user of body.items) expect(user).not.toHaveProperty("lastActiveAt");
    }
  });

  test("Tokens: Mensch nur Projekte aus Token und Mitgliedschaft, Agent seine Projektliste, ohne Liste jedes Projekt", async () => {
    const s = await setup();
    // ben ist in A und B; sein Token auf B sieht nur die Mitglieder von B.
    expect(await handles(s.token(s.ben.id, { projects: [s.b.id] }))).toEqual([
      "ben",
      "cleo",
      "comfy-bot",
      "idle-bot",
    ]);
    // annas Token auf B: Sie ist dort nicht Mitglied, die Schnittmenge ist leer.
    expect(await handles(s.token(s.anna.id, { projects: [s.b.id] }))).toEqual([
      "anna",
      "comfy-bot",
      "idle-bot",
    ]);
    expect(await handles(s.token(s.bot.id, { projects: [s.a.id] }))).toEqual([
      "anna",
      "ben",
      "comfy-bot",
      "idle-bot",
    ]);
    expect(await handles(s.token(s.bot.id))).toEqual([
      "anna",
      "ben",
      "cleo",
      "comfy-bot",
      "idle-bot",
    ]);
  });

  test("`?project=`: nur Mitglieder plus Agenten; unsichtbar und unbekannt dieselbe 404; Deaktivierte fehlen", async () => {
    const s = await setup();
    expect(await handles(s.ben, "?project=b")).toEqual(["ben", "cleo", "comfy-bot", "idle-bot"]);
    expect(await handles(s.ben, `?project=${s.a.id}`)).toEqual([
      "anna",
      "ben",
      "comfy-bot",
      "idle-bot",
    ]);
    // Der Admin ist nicht Mitglied von A und fehlt dort, auch in seiner eigenen Anfrage.
    expect(await handles(s.rainer, "?project=a")).toEqual(["anna", "ben", "comfy-bot", "idle-bot"]);
    expect(await handles(s.token(s.bot.id), "?project=a&prefix=b")).toEqual(["ben"]);

    const hidden = await s.anna.request("GET", "/users?project=b");
    const unknown = await s.anna.request("GET", "/users?project=gibts-nicht");
    expect(hidden.status).toBe(404);
    expect(hidden).toEqual(unknown);
    expect((await s.dora.request("GET", "/users?project=a")).status).toBe(404);
  });

  test("Präfix: „ömer“ findet „Ömer Yılmaz“; Handle-Präfix, `@` und `limit` wie bisher", async () => {
    const t = testApp();
    t.user("oemer");
    t.db.$client.prepare("UPDATE users SET name = 'Ömer Yılmaz' WHERE handle = 'oemer'").run();
    t.user("anna");
    t.agent("comfy-bot");
    const admin = { request: t.api };
    expect(await handles(admin, `?prefix=${encodeURIComponent("ömer")}`)).toEqual(["oemer"]);
    expect(await handles(admin, `?prefix=${encodeURIComponent("@ÖMER")}`)).toEqual(["oemer"]);
    expect(await handles(admin, "?prefix=AN")).toEqual(["anna"]);
    expect(await handles(admin, `?prefix=${encodeURIComponent("@co")}`)).toEqual(["comfy-bot"]);
    expect(await handles(admin, "?limit=2")).toEqual(["anna", "comfy-bot"]);
  });
});

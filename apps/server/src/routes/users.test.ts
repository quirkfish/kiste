import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

describe("GET /users", () => {
  test("Agenten tragen `lastActiveAt` aus der letzten Token-Nutzung, Menschen das Feld nicht", async () => {
    const t = testApp();
    t.agent("idle-bot");
    const bot = t.agent("comfy-bot");
    const anna = t.user("anna"); // ohne Mitgliedschaft: Es gibt kein Projekt, sie steht nur in der Liste.

    const handles = async () => {
      const { status, body } = await t.api("GET", "/users");
      expect(status).toBe(200);
      return new Map<string, Record<string, unknown>>(
        body.items.map((u: { handle: string }) => [u.handle, u]),
      );
    };
    const before = await handles();
    expect(before.get("comfy-bot")).toMatchObject({ kind: "agent", lastActiveAt: null });
    expect(before.get("idle-bot")).toMatchObject({ lastActiveAt: null });

    const start = Date.now();
    expect((await t.token(bot.id).request("GET", "/projects")).status).toBe(200);
    const after = await handles();
    const active = after.get("comfy-bot")?.lastActiveAt;
    expect(typeof active).toBe("string");
    expect(new Date(active as string).getTime()).toBeGreaterThanOrEqual(start);
    expect(new Date(active as string).getTime()).toBeLessThanOrEqual(Date.now());
    expect(after.get("idle-bot")?.lastActiveAt).toBeNull();
    // Bei Menschen fehlt das Feld ganz.
    expect(after.get("anna")).toEqual({ id: anna.id, handle: "anna", name: "anna", kind: "human" });
  });
});

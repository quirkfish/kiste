// Deeply nested metadata (S-18 of #8): refused on input, and a row that already has it no longer breaks lists.
import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { testApp } from "./testing.ts";

/** `{ "a": { "a": … 1 … } }` with `depth` objects. */
const nested = (depth: number): Record<string, unknown> => {
  let value: Record<string, unknown> = { leaf: 1 };
  for (let i = 1; i < depth; i++) value = { a: value };
  return value;
};

describe("nesting of metadata and provenance", () => {
  test("deeper than 32 levels is 422; 32 levels are fine", async () => {
    const t = testApp();
    const project = (await t.api("POST", "/projects", { name: "P" })).body;
    const asset = (await t.api("POST", "/assets", { project: project.id, name: "A" })).body;
    const files = [{ path: "a.txt", sha256: await t.upload("x", "text/plain"), role: "main" }];
    for (const body of [
      { files, metadata: nested(1100) },
      { files, provenance: nested(33) },
    ]) {
      const res = await t.api("POST", `/assets/${asset.id}/versions`, body);
      expect(res.status).toBe(422);
      expect(res.body.error.message).toMatch(/nested deeper than 32/);
    }
    const ok = await t.api("POST", `/assets/${asset.id}/versions`, { files, metadata: nested(32) });
    expect(ok.status).toBe(201);
    const patch = await t.api("PATCH", `/assets/${asset.id}/versions/1`, { metadata: nested(40) });
    expect(patch.status).toBe(422);
    const set = await t.api("POST", `/projects/${project.id}/candidate-sets`, {
      name: "S",
      provenance: nested(40),
    });
    expect(set.status).toBe(422);
  });

  test("a row stored before the limit (1100 levels) no longer breaks search, lists and anchored comments", async () => {
    const t = testApp();
    const project = (await t.api("POST", "/projects", { name: "P" })).body;
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#f80" } })
      .png()
      .toBuffer();
    const files = [{ path: "a.png", sha256: await t.upload(png, "image/png"), role: "main" }];
    const asset = (await t.api("POST", "/assets", { project: project.id, name: "A" })).body;
    expect((await t.api("POST", `/assets/${asset.id}/versions`, { files })).status).toBe(201);
    const pin = await t.api("POST", `/assets/${asset.id}/comments`, {
      body: "here",
      anchor: { kind: "point", x: 0.5, y: 0.5 },
    });
    expect(pin.status).toBe(201);
    t.db.$client
      .prepare("UPDATE versions SET metadata = ? WHERE asset_id = ?")
      .run(JSON.stringify(nested(1100)), asset.id);

    expect((await t.api("GET", `/search?project=${project.id}`)).status).toBe(200);
    expect((await t.api("GET", `/assets?project=${project.id}`)).status).toBe(200);
    expect((await t.api("GET", `/assets/${asset.id}/comments`)).status).toBe(200);
  });

  test("a search cursor whose value is an object is 400/422, not 500", async () => {
    const t = testApp();
    const cursor = Buffer.from(JSON.stringify([{ a: 1 }, "x"])).toString("base64url");
    const res = await t.api("GET", `/search?cursor=${cursor}`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });
});

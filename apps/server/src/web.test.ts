import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { expect, test } from "vitest";
import { createApp } from "./app.ts";

const webDir = mkdtempSync(join(tmpdir(), "kiste-web-"));
writeFileSync(join(webDir, "index.html"), "<!doctype html><title>Kiste</title>");
mkdirSync(join(webDir, "assets"));
writeFileSync(join(webDir, "assets", "app-abc123.js"), "console.log(1)");

const app = createApp({
  logger: pino({ level: "silent" }),
  adminTokenHash: createHash("sha256").update("test-token-0123456789").digest(),
  webDir,
});

test.each(["/", "/projekte/space-boys"])("%s liefert index.html", async (path) => {
  const res = await app.request(path);
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("<title>Kiste</title>");
  expect(res.headers.get("cache-control")).toBe("no-cache");
});

test("Assets werden lange gecacht", async () => {
  const res = await app.request("/assets/app-abc123.js");
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toContain("immutable");
});

test("unbekannte API-Pfade bleiben JSON-404", async () => {
  const res = await app.request("/api/v1/gibt-es-nicht", {
    headers: { Authorization: "Bearer test-token-0123456789" },
  });
  expect(res.status).toBe(404);
  expect(await res.json()).toMatchObject({ error: { code: "not_found" } });
});

test("API geht vor Web", async () => {
  const res = await app.request("/api/v1/health");
  expect(await res.json()).toMatchObject({ status: "ok" });
});

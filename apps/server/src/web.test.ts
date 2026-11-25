import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { pino } from "pino";
import { expect, test } from "vitest";
import { APP_SHELL_CSP } from "./app.ts";
import { TEST_TOKEN, testApp } from "./testing.ts";

const webDir = mkdtempSync(join(tmpdir(), "kiste-web-"));
writeFileSync(join(webDir, "index.html"), "<!doctype html><title>Kiste</title>");
mkdirSync(join(webDir, "assets"));
writeFileSync(join(webDir, "assets", "app-abc123.js"), "console.log(1)");
writeFileSync(join(webDir, "theme.js"), "document.documentElement.className = 'dark'");

const { app, upload } = testApp({ webDir });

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

test("Ein fehlender Teil des Bundles ist 404, nicht die App-Shell, und wird nicht gecacht", async () => {
  const res = await app.request("/assets/viewer-alt999.js");
  expect(res.status).toBe(404);
  expect(res.headers.get("content-type")).not.toContain("text/html");
  expect(res.headers.get("cache-control")).toBe("no-cache");
});

test("Strikte CSP: nur eigene Quellen, keine Inline-Skripte oder -Stile", () => {
  const directives = new Map(
    APP_SHELL_CSP.split("; ").map((d) => {
      const [name = "", ...sources] = d.split(" ");
      return [name, sources.join(" ")];
    }),
  );
  expect(directives.get("default-src")).toBe("'self'");
  expect(directives.get("script-src")).toBe("'self'");
  expect(directives.get("style-src")).toBe("'self'");
  // Die einzige Lockerung (ADR 0007): <style>-Elemente, die Radix-Dialoge zur Laufzeit anhängen.
  expect(directives.get("style-src-elem")).toBe("'self' 'unsafe-inline'");
  expect(directives.has("style-src-attr")).toBe(false);
  // Zweite Lockerung (ADR 0007): eingebettete glTF-Daten (.gltf mit `data:`-Buffer, Texturen als `blob:`).
  expect(directives.get("connect-src")).toBe("'self' data: blob:");
  expect(directives.get("object-src")).toBe("'none'");
  expect(directives.get("frame-ancestors")).toBe("'none'");
  expect(directives.get("base-uri")).toBe("'none'");
  expect(APP_SHELL_CSP.replace("'unsafe-inline'", "")).not.toMatch(/unsafe-|\*|https?:/);
  expect(APP_SHELL_CSP.match(/unsafe-inline/g)).toHaveLength(1);
  // Die ganze Policy wie in ADR 0007, Wort für Wort: Jede Änderung (auch eine neue Direktive oder eine andere
  // Reihenfolge) fällt hier auf und braucht einen Nachtrag zum ADR.
  expect(APP_SHELL_CSP).toBe(
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "style-src-elem 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "connect-src 'self' data: blob:",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'self'",
    ].join("; "),
  );
});

// index.html, eine Datei unter /assets/, eine Datei im Wurzelverzeichnis und der SPA-Fallback.
test.each(["/", "/index.html", "/assets/app-abc123.js", "/theme.js", "/projekte/space-boys"])(
  "%s trägt die Sicherheits-Header der App-Shell",
  async (path) => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe(APP_SHELL_CSP);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
  },
);

test.each(["/api/v1/health", "/api/v1/openapi.json", "/api/v1/gibt-es-nicht"])(
  "%s (API) trägt keine Header der App-Shell",
  async (path) => {
    const res = await app.request(path, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(res.headers.get("content-security-policy")).toBeNull();
    expect(res.headers.get("referrer-policy")).toBeNull();
    expect(res.headers.get("cache-control")).toBeNull();
  },
);

test("Dateiantworten behalten ihre eigene, strengere CSP", async () => {
  const svg = await upload(
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    "image/svg+xml",
  );
  const res = await app.request(`/api/v1/blobs/${svg}`, {
    headers: { Authorization: `Bearer ${TEST_TOKEN}` },
  });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-security-policy")).toBe(
    "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
  );
  expect(res.headers.get("referrer-policy")).toBeNull();
});

test("unbekannte API-Pfade bleiben JSON-404", async () => {
  const res = await app.request("/api/v1/gibt-es-nicht", {
    headers: { Authorization: `Bearer ${TEST_TOKEN}` },
  });
  expect(res.status).toBe(404);
  expect(await res.json()).toMatchObject({ error: { code: "not_found" } });
});

test("API geht vor Web", async () => {
  const res = await app.request("/api/v1/health");
  expect(await res.json()).toMatchObject({ status: "ok" });
});

// Gast-Seite (ADR 0019): eine Shell-Adresse wie jede, dazu kein Suchindex; das Token steht nie im Log.
const GUEST_TOKEN = "Gast-Token-Shell-0123456789abcdefghijklmnopq";

test.each(["/s", `/s/${GUEST_TOKEN}`, `/s/${GUEST_TOKEN}/weiter`])(
  "%s trägt X-Robots-Tag bei unveränderten Shell-Headern",
  async (path) => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<title>Kiste</title>");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(res.headers.get("content-security-policy")).toBe(APP_SHELL_CSP);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
    expect(res.headers.get("cache-control")).toBe("no-cache");
  },
);

test.each([
  "/",
  "/index.html",
  "/assets/app-abc123.js",
  "/theme.js",
  "/sx",
  "/projekte/s",
  "/login",
])("%s trägt kein X-Robots-Tag", async (path) => {
  const res = await app.request(path);
  expect(res.status).toBe(200);
  expect(res.headers.get("x-robots-tag")).toBeNull();
});

test("das Token der Gast-Seite steht nicht im Request-Log", async () => {
  let log = "";
  const sink = new Writable({
    write(chunk, _encoding, done) {
      log += chunk;
      done();
    },
  });
  const logged = testApp({ webDir, logger: pino({ level: "trace" }, sink) });
  for (const path of [`/s/${GUEST_TOKEN}`, `/s/${GUEST_TOKEN}/weiter`, `//s/${GUEST_TOKEN}`]) {
    await logged.app.request(path);
  }
  await logged.app.request(`/s/${GUEST_TOKEN}`, { method: "HEAD" });
  expect(log).not.toContain(GUEST_TOKEN.slice(0, 12));
  const paths = log
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { path: string }).path);
  expect(paths).toEqual([
    "/s/[redacted]",
    "/s/[redacted]/weiter",
    "//s/[redacted]",
    "/s/[redacted]",
  ]);
});

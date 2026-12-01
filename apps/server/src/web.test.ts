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

test.each(["/", "/projekte/moonbase"])("%s serves index.html", async (path) => {
  const res = await app.request(path);
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("<title>Kiste</title>");
  expect(res.headers.get("cache-control")).toBe("no-cache");
});

test("assets are cached for a long time", async () => {
  const res = await app.request("/assets/app-abc123.js");
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toContain("immutable");
});

test("a missing part of the bundle is 404, not the app shell, and is not cached", async () => {
  const res = await app.request("/assets/viewer-alt999.js");
  expect(res.status).toBe(404);
  expect(res.headers.get("content-type")).not.toContain("text/html");
  expect(res.headers.get("cache-control")).toBe("no-cache");
});

test("strict CSP: own sources only, no inline scripts or styles", () => {
  const directives = new Map(
    APP_SHELL_CSP.split("; ").map((d) => {
      const [name = "", ...sources] = d.split(" ");
      return [name, sources.join(" ")];
    }),
  );
  expect(directives.get("default-src")).toBe("'self'");
  expect(directives.get("script-src")).toBe("'self'");
  expect(directives.get("style-src")).toBe("'self'");
  // The only relaxation (ADR 0007): <style> elements that Radix dialogs append at runtime.
  expect(directives.get("style-src-elem")).toBe("'self' 'unsafe-inline'");
  expect(directives.has("style-src-attr")).toBe(false);
  // Second relaxation (ADR 0007): embedded glTF data (.gltf with `data:` buffers, textures as `blob:`).
  expect(directives.get("connect-src")).toBe("'self' data: blob:");
  expect(directives.get("object-src")).toBe("'none'");
  expect(directives.get("frame-ancestors")).toBe("'none'");
  expect(directives.get("base-uri")).toBe("'none'");
  expect(APP_SHELL_CSP.replace("'unsafe-inline'", "")).not.toMatch(/unsafe-|\*|https?:/);
  expect(APP_SHELL_CSP.match(/unsafe-inline/g)).toHaveLength(1);
  // The whole policy as in ADR 0007, word for word: any change (even a new directive or a different order) shows up
  // here and needs an addendum to the ADR.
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

// index.html, a file under /assets/, a file in the root directory and the SPA fallback.
test.each(["/", "/index.html", "/assets/app-abc123.js", "/theme.js", "/projekte/moonbase"])(
  "%s carries the security headers of the app shell",
  async (path) => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe(APP_SHELL_CSP);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
  },
);

test.each(["/api/v1/health", "/api/v1/openapi.json", "/api/v1/does-not-exist"])(
  "%s (API) carries no app shell headers",
  async (path) => {
    const res = await app.request(path, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(res.headers.get("content-security-policy")).toBeNull();
    expect(res.headers.get("referrer-policy")).toBeNull();
    expect(res.headers.get("cache-control")).toBeNull();
  },
);

test("file responses keep their own, stricter CSP", async () => {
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

test("unknown API paths stay JSON 404", async () => {
  const res = await app.request("/api/v1/does-not-exist", {
    headers: { Authorization: `Bearer ${TEST_TOKEN}` },
  });
  expect(res.status).toBe(404);
  expect(await res.json()).toMatchObject({ error: { code: "not_found" } });
});

test("API comes before web", async () => {
  const res = await app.request("/api/v1/health");
  expect(await res.json()).toMatchObject({ status: "ok" });
});

// Guest page (ADR 0019): a shell address like any other, plus no search index; the token never appears in the log.
const GUEST_TOKEN = "Guest-Token-Shell-0123456789abcdefghijklmnopq";

test.each(["/s", `/s/${GUEST_TOKEN}`, `/s/${GUEST_TOKEN}/next`])(
  "%s carries X-Robots-Tag with unchanged shell headers",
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
])("%s carries no X-Robots-Tag", async (path) => {
  const res = await app.request(path);
  expect(res.status).toBe(200);
  expect(res.headers.get("x-robots-tag")).toBeNull();
});

test("the token of the guest page does not appear in the request log", async () => {
  let log = "";
  const sink = new Writable({
    write(chunk, _encoding, done) {
      log += chunk;
      done();
    },
  });
  const logged = testApp({ webDir, logger: pino({ level: "trace" }, sink) });
  for (const path of [`/s/${GUEST_TOKEN}`, `/s/${GUEST_TOKEN}/next`, `//s/${GUEST_TOKEN}`]) {
    await logged.app.request(path);
  }
  await logged.app.request(`/s/${GUEST_TOKEN}`, { method: "HEAD" });
  expect(log).not.toContain(GUEST_TOKEN.slice(0, 12));
  const paths = log
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { path: string }).path);
  expect(paths).toEqual(["/s/[redacted]", "/s/[redacted]/next", "//s/[redacted]", "/s/[redacted]"]);
});

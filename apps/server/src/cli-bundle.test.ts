import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { testApp } from "./testing.ts";

const dir = mkdtempSync(join(tmpdir(), "kiste-cli-bundle-"));
const apps: ReturnType<typeof testApp>[] = [];
afterAll(() => {
  for (const t of apps) {
    t.db.$client.close();
    rmSync(dirname(t.dataDir), { recursive: true, force: true });
  }
  rmSync(dir, { recursive: true, force: true });
});

/** `testApp` whose data directory is removed after the tests. */
function appWith(options: Parameters<typeof testApp>[0]) {
  const t = testApp(options);
  apps.push(t);
  return t;
}

const BUNDLE = '#!/usr/bin/env node\nconsole.log("kiste");\n';
const bundle = join(dir, "kiste.mjs");
writeFileSync(bundle, BUNDLE);
const webDir = join(dir, "web");
mkdirSync(webDir);
writeFileSync(join(webDir, "index.html"), "<!doctype html><title>Kiste</title>");

test("serves the CLI without sign-in, as a script, without sniffing and without caching", async () => {
  const { app } = appWith({ cliBundle: bundle });
  const res = await app.request("/cli/kiste.mjs");
  expect(res.status).toBe(200);
  expect(await res.text()).toBe(BUNDLE);
  expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("cache-control")).toBe("no-cache");
});

test("HEAD returns the headers without content", async () => {
  const { app } = appWith({ cliBundle: bundle });
  const res = await app.request("/cli/kiste.mjs", { method: "HEAD" });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect(await res.text()).toBe("");
});

test("comes before the SPA fallback and does not carry the app shell headers", async () => {
  const { app } = appWith({ cliBundle: bundle, webDir });
  const res = await app.request("/cli/kiste.mjs");
  expect(res.status).toBe(200);
  expect(await res.text()).toBe(BUNDLE);
  expect(res.headers.get("content-security-policy")).toBeNull();
  // Other paths under /cli/ still belong to the web app.
  expect(await (await app.request("/cli/other.mjs")).text()).toContain("<title>Kiste</title>");
});

test.each([
  ["file missing (not built)", join(dir, "does-not-exist.mjs")],
  ["path is a directory", webDir],
  ["no path configured", undefined],
])("%s: 404 with JSON, never the web app as HTML", async (_name, cliBundle) => {
  for (const withWeb of [false, true]) {
    const { app } = appWith({ cliBundle, webDir: withWeb ? webDir : undefined });
    const res = await app.request("/cli/kiste.mjs");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toMatchObject({ error: { code: "not_found" } });
  }
});

test("reads the file on every request: a rebuild takes effect without restart", async () => {
  const path = join(dir, "new.mjs");
  const { app } = appWith({ cliBundle: path });
  expect((await app.request("/cli/kiste.mjs")).status).toBe(404);
  writeFileSync(path, "// one");
  expect(await (await app.request("/cli/kiste.mjs")).text()).toBe("// one");
  writeFileSync(path, "// two");
  expect(await (await app.request("/cli/kiste.mjs")).text()).toBe("// two");
});

test("GET only: other methods do not get the file", async () => {
  const { app } = appWith({ cliBundle: bundle });
  const res = await app.request("/cli/kiste.mjs", { method: "POST" });
  expect(res.status).toBe(404);
});

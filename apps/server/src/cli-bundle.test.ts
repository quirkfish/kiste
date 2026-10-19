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

/** `testApp`, dessen Datenverzeichnis nach den Tests verschwindet. */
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

test("liefert die CLI ohne Anmeldung, als Skript, ohne Rätselraten und ohne Zwischenspeicher", async () => {
  const { app } = appWith({ cliBundle: bundle });
  const res = await app.request("/cli/kiste.mjs");
  expect(res.status).toBe(200);
  expect(await res.text()).toBe(BUNDLE);
  expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("cache-control")).toBe("no-cache");
});

test("HEAD liefert die Header ohne Inhalt", async () => {
  const { app } = appWith({ cliBundle: bundle });
  const res = await app.request("/cli/kiste.mjs", { method: "HEAD" });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  expect(await res.text()).toBe("");
});

test("geht vor dem SPA-Fallback und trägt nicht die Header der App-Shell", async () => {
  const { app } = appWith({ cliBundle: bundle, webDir });
  const res = await app.request("/cli/kiste.mjs");
  expect(res.status).toBe(200);
  expect(await res.text()).toBe(BUNDLE);
  expect(res.headers.get("content-security-policy")).toBeNull();
  // Andere Pfade unter /cli/ gehören weiter der Web-App.
  expect(await (await app.request("/cli/anderes.mjs")).text()).toContain("<title>Kiste</title>");
});

test.each([
  ["Datei fehlt (nicht gebaut)", join(dir, "gibt-es-nicht.mjs")],
  ["Pfad ist ein Ordner", webDir],
  ["kein Pfad konfiguriert", undefined],
])("%s: 404 mit JSON, nie die Web-App als HTML", async (_name, cliBundle) => {
  for (const withWeb of [false, true]) {
    const { app } = appWith({ cliBundle, webDir: withWeb ? webDir : undefined });
    const res = await app.request("/cli/kiste.mjs");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toMatchObject({ error: { code: "not_found" } });
  }
});

test("liest die Datei bei jeder Anfrage: ein Neubau gilt ohne Neustart", async () => {
  const path = join(dir, "neu.mjs");
  const { app } = appWith({ cliBundle: path });
  expect((await app.request("/cli/kiste.mjs")).status).toBe(404);
  writeFileSync(path, "// eins");
  expect(await (await app.request("/cli/kiste.mjs")).text()).toBe("// eins");
  writeFileSync(path, "// zwei");
  expect(await (await app.request("/cli/kiste.mjs")).text()).toBe("// zwei");
});

test("nur GET: andere Methoden bekommen die Datei nicht", async () => {
  const { app } = appWith({ cliBundle: bundle });
  const res = await app.request("/cli/kiste.mjs", { method: "POST" });
  expect(res.status).toBe(404);
});

// Vorsignierte URLs über echtes HTTP, so wie `curl -T` sie nutzt: eine Datei über dem 50-MB-Limit von PUT /blobs,
// gestreamt, ohne Token und mit `Expect: 100-continue`; danach der Download über eine Download-URL mit Range.
import { createHash } from "node:crypto";
import { createReadStream, mkdtempSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { serve } from "@hono/node-server";
import { createKisteClient, unwrap } from "@kiste/api";
import { afterAll, beforeAll, expect, test } from "vitest";
import { TEST_TOKEN, testApp } from "./testing.ts";

/** Knapp über 51 MB, kein Vielfaches der Abschnittsgröße. */
const SIZE = 51 * 1024 * 1024 + 123;

let server: ReturnType<typeof serve>;
let baseUrl: string;
let t: ReturnType<typeof testApp>;
// Testverzeichnis für die erzeugte Datei; es wird wie das Datenverzeichnis danach gelöscht.
const dir = mkdtempSync(join(tmpdir(), "kiste-presigned-"));

beforeAll(async () => {
  // Die App braucht ihre eigene Adresse (KISTE_PUBLIC_URL), die erst nach dem Start feststeht.
  server = serve({ fetch: (req, env) => t.app.fetch(req, env), port: 0, hostname: "127.0.0.1" });
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t = testApp({ publicUrl: baseUrl });
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  t.db.$client.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(dirname(t.dataDir), { recursive: true, force: true });
});

/** Schreibt `size` Bytes in Abschnitten von 1 MiB (nie die ganze Datei im Speicher) und liefert den SHA-256. */
async function generate(path: string, size: number) {
  const hash = createHash("sha256");
  const file = await open(path, "w");
  const chunk = Buffer.alloc(1024 * 1024);
  for (let written = 0, i = 0; written < size; i++) {
    for (let j = 0; j < chunk.length; j += 4) chunk.writeUInt32LE((i * 2654435761 + j) >>> 0, j);
    const part = chunk.subarray(0, Math.min(chunk.length, size - written));
    hash.update(part);
    await file.write(part);
    written += part.length;
  }
  await file.close();
  return hash.digest("hex");
}

/** Wie `curl -T <datei> <url>`: PUT mit Content-Length und `Expect: 100-continue`, ohne Token und Content-Type. */
function curlUpload(url: string, path: string, size: number) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(url, {
      method: "PUT",
      headers: { "Content-Length": String(size), Expect: "100-continue" },
    });
    req.on("continue", () => createReadStream(path).pipe(req));
    req.on("response", (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (data: string) => {
        body += data;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
  });
}

// Zeitlimit großzügig: Der CI-Runner auf dem NAS schreibt und hasht die 51 MB deutlich langsamer als ein Laptop.
const TIMEOUT_MS = 120_000;

test("Datei über 50 MB per vorsignierter URL wie mit `curl -T`; Download-URL mit Range", {
  timeout: TIMEOUT_MS,
}, async () => {
  const kiste = createKisteClient({ baseUrl, token: TEST_TOKEN });
  const project = unwrap(await kiste.api.POST("/projects", { body: { name: "Space Boys" } }));
  const asset = unwrap(
    await kiste.api.POST("/assets", { body: { project: project.slug, name: "Szene" } }),
  );
  const file = join(dir, "szene.bin");
  const sha256 = await generate(file, SIZE);

  const intent = await kiste.createUploadIntent({
    target: { kind: "version", assetId: asset.id },
    path: "szene.bin",
  });
  expect(intent.url.startsWith(`${baseUrl}/api/v1/upload-intents/${intent.id}?sig=`)).toBe(true);
  const uploaded = await curlUpload(intent.url, file, SIZE);
  expect(uploaded.status, uploaded.body).toBe(201);
  expect(JSON.parse(uploaded.body).files).toEqual([
    { path: "szene.bin", sha256, role: "main", size: SIZE, mime: "application/octet-stream" },
  ]);
  // Zweite Nutzung: 403, bevor der Body gelesen wird.
  const again = await fetch(intent.url, { method: "PUT", body: "x" });
  expect([again.status, ((await again.json()) as { error: { code: string } }).error.code]).toEqual([
    403,
    "url_used",
  ]);

  const download = await kiste.createDownloadUrl({
    assetId: asset.id,
    version: 1,
    path: "szene.bin",
  });
  const tail = await fetch(download.url, { headers: { Range: `bytes=${SIZE - 1000}-` } });
  expect(tail.status).toBe(206);
  expect(tail.headers.get("content-range")).toBe(`bytes ${SIZE - 1000}-${SIZE - 1}/${SIZE}`);
  const handle = await open(file);
  const expected = Buffer.alloc(1000);
  await handle.read(expected, 0, 1000, SIZE - 1000);
  await handle.close();
  expect(Buffer.from(await tail.arrayBuffer()).equals(expected)).toBe(true);

  const whole = await fetch(download.url);
  expect(whole.headers.get("content-length")).toBe(String(SIZE));
  const hash = createHash("sha256");
  for await (const chunk of whole.body ?? []) hash.update(chunk);
  expect(hash.digest("hex")).toBe(sha256);
});

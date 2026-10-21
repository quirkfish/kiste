// Schreibt die OpenAPI-Spezifikation in eine Datei, ohne den Server zu starten.
// Aufruf: node apps/server/src/dump-openapi.ts <ziel.json>  (siehe `pnpm api:generate`)
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "@kiste/core/db";
import { createLocalBlobStore } from "@kiste/core/storage";
import { pino } from "pino";
import { createApp } from "./app.ts";

const target = process.argv[2];
if (!target) {
  console.error("Aufruf: node dump-openapi.ts <ziel.json>");
  process.exit(1);
}

const dir = mkdtempSync(join(tmpdir(), "kiste-openapi-"));
const db = openDb(dir);
const app = createApp({
  logger: pino({ level: "silent" }),
  db,
  blobs: createLocalBlobStore(join(dir, "blobs")),
  uploadDir: join(dir, "uploads"),
  adminTokenHash: Buffer.alloc(32),
  publicUrl: "http://localhost:3000",
  // Die Datenbank wird gleich geschlossen; ein Aufräumlauf nach der Antwort träfe sie geschlossen an.
  auditPrune: false,
});
const spec = await (await app.request("/api/v1/openapi.json")).json();
writeFileSync(target, `${JSON.stringify(spec, null, 2)}\n`);
db.$client.close();
rmSync(dir, { recursive: true, force: true });
process.exit(0);

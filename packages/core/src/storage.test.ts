import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { beforeEach, describe, expect, test } from "vitest";
import { type BlobStore, createLocalBlobStore } from "./storage.ts";

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** Alle Dateien unterhalb von dir, relativ. */
const files = async (dir: string) =>
  (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1));

let root: string;
let store: BlobStore;

beforeEach(() => {
  root = join(mkdtempSync(join(tmpdir(), "kiste-blobs-")), "blobs");
  store = createLocalBlobStore(root);
});

describe("LocalBlobStore", () => {
  test("speichert unter ab/cd/<sha256> und liest wieder", async () => {
    const { sha256: sha, size } = await store.put(Readable.from(["Hallo ", "Kiste"]));
    expect(sha).toBe(sha256("Hallo Kiste"));
    expect(size).toBe(11);
    expect(await files(root)).toEqual([join(sha.slice(0, 2), sha.slice(2, 4), sha)]);
    expect(await text(await store.get(sha))).toBe("Hallo Kiste");
    expect(await store.stat(sha)).toEqual({ size: 11 });
  });

  test("liefert Bytebereiche (end inklusive)", async () => {
    const { sha256: sha } = await store.put(Readable.from(["0123456789"]));
    expect(await text(await store.get(sha, { start: 2, end: 5 }))).toBe("2345");
    expect(await text(await store.get(sha, { start: 7 }))).toBe("789");
  });

  test("gleicher Inhalt, auch parallel, ergibt genau einen Blob", async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, () => store.put(Readable.from([Buffer.alloc(1_000_000, 7)]))),
    );
    expect(new Set(results.map((r) => r.sha256)).size).toBe(1);
    expect(await files(root)).toHaveLength(1);
  });

  test("abgebrochener Schreibvorgang hinterlässt nichts", async () => {
    // Bricht ab, sobald der Store liest (nach den 64 KiB im Puffer): ein Timer könnte auf einem langsamen Runner vor
    // `put` zuschlagen, dann gäbe es noch keinen Zuhörer für `error`.
    const broken = new Readable({
      read() {
        this.destroy(new Error("Verbindung abgebrochen"));
      },
    });
    broken.push(Buffer.alloc(64 * 1024, 1));
    await expect(store.put(broken)).rejects.toThrow("Verbindung abgebrochen");
    expect(await files(root)).toEqual([]);
  });

  test("ungültige Hashes werden abgelehnt (kein Pfad-Trick)", async () => {
    await expect(store.has("../../etc/passwd")).rejects.toMatchObject({ code: "invalid" });
    await expect(store.get("a".repeat(64))).rejects.toMatchObject({ code: "not_found" });
    expect(await store.has("a".repeat(64))).toBe(false);
  });

  test("stage: erst commit legt den Blob ab; discard verwirft ihn, nach commit tut es nichts", async () => {
    const staged = await store.stage(Readable.from(["zwei Schritte"]));
    expect(staged).toMatchObject({ sha256: sha256("zwei Schritte"), size: 13 });
    expect(await store.has(staged.sha256)).toBe(false);
    staged.commit();
    expect(await text(await store.get(staged.sha256))).toBe("zwei Schritte");
    await staged.discard();
    expect(await store.has(staged.sha256)).toBe(true);
    expect(readdirSync(join(root, ".tmp"))).toEqual([]);

    // Gleicher Inhalt noch einmal: commit verwirft die eigene Kopie, der Blob bleibt.
    const again = await store.stage(Readable.from(["zwei Schritte"]));
    again.commit();
    expect(await files(root)).toEqual([
      join(again.sha256.slice(0, 2), again.sha256.slice(2, 4), again.sha256),
    ]);

    const dropped = await store.stage(Readable.from(["verworfen"]));
    await dropped.discard();
    expect(await store.has(dropped.sha256)).toBe(false);
    expect(await files(root)).toHaveLength(1);
  });

  test("stage: abgebrochener Schreibvorgang hinterlässt nichts", async () => {
    // Bricht ab, sobald der Store liest (nach den 64 KiB im Puffer): ein Timer könnte auf einem langsamen Runner vor
    // `put` zuschlagen, dann gäbe es noch keinen Zuhörer für `error`.
    const broken = new Readable({
      read() {
        this.destroy(new Error("Verbindung abgebrochen"));
      },
    });
    broken.push(Buffer.alloc(64 * 1024, 1));
    await expect(store.stage(broken)).rejects.toThrow("Verbindung abgebrochen");
    expect(await files(root)).toEqual([]);
  });

  test("delete entfernt den Blob", async () => {
    const { sha256: sha } = await store.put(Readable.from(["weg"]));
    await store.delete(sha);
    expect(await store.has(sha)).toBe(false);
    await store.delete(sha); // zweites Mal ohne Fehler
  });

  test("Reste aus einem früheren Lauf werden beim Start entfernt", async () => {
    await store.put(Readable.from(["x"]));
    const leftover = join(root, ".tmp", "halb");
    await import("node:fs/promises").then((fs) => fs.writeFile(leftover, "halb"));
    const again = createLocalBlobStore(root);
    await again.put(Readable.from(["y"]));
    expect(readdirSync(join(root, ".tmp"))).toEqual([]);
  });

  test("128 MB bei konstantem Speicherverbrauch", { timeout: 60_000 }, async () => {
    const chunk = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < chunk.length; i++) chunk[i] = (i * 31) % 251;
    const chunks = 128;
    const expected = createHash("sha256");
    for (let i = 0; i < chunks; i++) expected.update(chunk);

    const usage = () => {
      const m = process.memoryUsage();
      return m.heapUsed + m.arrayBuffers;
    };
    const before = usage();
    let peak = before;
    const timer = setInterval(() => {
      peak = Math.max(peak, usage());
    }, 2);
    // Jeder Abschnitt ist ein neuer Puffer, damit Sammeln im Speicher auffiele.
    const source = Readable.from(
      (function* () {
        for (let i = 0; i < chunks; i++) yield Buffer.from(chunk);
      })(),
    );

    const result = await store.put(source);
    peak = Math.max(peak, usage());
    clearInterval(timer);

    expect(result).toEqual({ sha256: expected.digest("hex"), size: chunks * chunk.length });
    expect(peak - before).toBeLessThan(64 * 1024 * 1024);
  });
});

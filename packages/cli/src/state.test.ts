import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  createUploadStore,
  stateFilePath,
  UPLOAD_STATE_MAX_AGE_MS,
  type UploadKey,
} from "./state.ts";
import { tempDir } from "./testing.ts";

const posix = process.platform !== "win32";

describe("stateFilePath", () => {
  test("XDG_STATE_HOME hat Vorrang", () => {
    expect(stateFilePath({ XDG_STATE_HOME: "/xdg" }, "linux", "/home/me")).toBe(
      "/xdg/kiste/uploads.json",
    );
  });
  test("sonst ~/.local/state", () => {
    expect(stateFilePath({}, "linux", "/home/me")).toBe("/home/me/.local/state/kiste/uploads.json");
    expect(stateFilePath({}, "darwin", "/Users/me")).toBe(
      "/Users/me/.local/state/kiste/uploads.json",
    );
  });
  test("ein relativer XDG_STATE_HOME zählt nicht (XDG-Spezifikation)", () => {
    expect(stateFilePath({ XDG_STATE_HOME: "rel" }, "linux", "/home/me")).toBe(
      "/home/me/.local/state/kiste/uploads.json",
    );
  });
  test("Windows: %LOCALAPPDATA%\\kiste\\uploads.json", () => {
    expect(
      stateFilePath({ LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }, "win32", "C:\\Users\\me"),
    ).toBe("C:\\Users\\me\\AppData\\Local\\kiste\\uploads.json");
    expect(stateFilePath({}, "win32", "C:\\Users\\me")).toBe(
      "C:\\Users\\me\\AppData\\Local\\kiste\\uploads.json",
    );
  });
  test("ohne Home und ohne XDG gibt es keinen Pfad", () => {
    expect(stateFilePath({}, "linux", undefined)).toBeUndefined();
    expect(stateFilePath({}, "win32", undefined)).toBeUndefined();
  });
});

describe("createUploadStore", () => {
  const key: UploadKey = {
    server: "http://kiste.test",
    path: "/daten/schiff.blend",
    size: 60_000_000,
    mtimeMs: 1_760_000_000_123.5,
  };
  const file = () => join(tempDir(), "state", "kiste", "uploads.json");

  test("merkt sich die Adresse je Datei; Server, Pfad, Größe und Änderungszeit müssen alle passen", async () => {
    const store = createUploadStore(file());
    expect(await store.find(key)).toBeUndefined();
    await store.save(key, "/uploads/u1");
    expect(await store.find(key)).toBe("/uploads/u1");
    for (const other of [
      { ...key, server: "http://anders.test" },
      { ...key, path: "/daten/anders.blend" },
      { ...key, size: key.size + 1 },
      { ...key, mtimeMs: key.mtimeMs + 1 },
    ]) {
      expect(await store.find(other)).toBeUndefined();
    }
  });

  test("speichert über Läufe hinweg, ersetzt den Stand derselben Datei und lässt andere Dateien in Ruhe", async () => {
    const path = file();
    const second = { ...key, path: "/daten/zweite.blend" };
    await createUploadStore(path).save(key, "/uploads/u1");
    await createUploadStore(path).save(second, "/uploads/u2");
    await createUploadStore(path).save(key, "/uploads/u3");
    const store = createUploadStore(path);
    expect(await store.find(key)).toBe("/uploads/u3");
    expect(await store.find(second)).toBe("/uploads/u2");
    expect(JSON.parse(readFileSync(path, "utf8")).uploads).toHaveLength(2);
  });

  test("ein Stand zu einer früheren Fassung derselben Datei ist überholt: Speichern und Vergessen räumen ihn ab", async () => {
    const path = file();
    const store = createUploadStore(path);
    await store.save(key, "/uploads/alt");
    const changed = { ...key, size: key.size + 1 };
    // Die Datei ist eine andere geworden: Der alte Stand passt nicht mehr, und er soll nicht liegen bleiben.
    expect(await store.find(changed)).toBeUndefined();
    await store.save(changed, "/uploads/neu");
    expect(await store.find(key)).toBeUndefined();
    expect(JSON.parse(readFileSync(path, "utf8")).uploads).toHaveLength(1);
    await store.save(key, "/uploads/wieder-alt");
    await store.forget(changed);
    expect(existsSync(path)).toBe(false);
  });

  test("vergessen: der Eintrag ist weg, die anderen bleiben; ohne Einträge bleibt keine Datei", async () => {
    const path = file();
    const second = { ...key, path: "/daten/zweite.blend" };
    const store = createUploadStore(path);
    await store.save(key, "/uploads/u1");
    await store.save(second, "/uploads/u2");
    await store.forget(key);
    expect(await store.find(key)).toBeUndefined();
    expect(await store.find(second)).toBe("/uploads/u2");
    await store.forget(second);
    expect(existsSync(path)).toBe(false);
    // Etwas Unbekanntes zu vergessen ist kein Fehler und legt nichts an.
    await store.forget(key);
    expect(existsSync(path)).toBe(false);
  });

  // Windows kennt keine POSIX-Rechte.
  test.skipIf(!posix)(
    "die Datei ist 0600, das Verzeichnis 0700, und es bleibt keine Temp-Datei",
    async () => {
      const path = file();
      await createUploadStore(path).save(key, "/uploads/u1");
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
      expect(readdirSync(dirname(path))).toEqual(["uploads.json"]);
    },
  );

  test("der Inhalt: Server, Pfad, Größe, Änderungszeit, Adresse, Zeitpunkt, sonst nichts", async () => {
    const path = file();
    await createUploadStore(path, () => Date.parse("2026-10-19T12:00:00Z")).save(
      key,
      "/uploads/u1",
    );
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      uploads: [{ ...key, url: "/uploads/u1", savedAt: "2026-10-19T12:00:00.000Z" }],
    });
  });

  test("ein Eintrag, der älter ist als die Frist des Servers (7 Tage), gilt nicht mehr und verschwindet beim Schreiben", async () => {
    const path = file();
    const t0 = Date.parse("2026-10-19T12:00:00Z");
    await createUploadStore(path, () => t0).save(key, "/uploads/alt");
    const nearly = createUploadStore(path, () => t0 + UPLOAD_STATE_MAX_AGE_MS - 1);
    expect(await nearly.find(key)).toBe("/uploads/alt");
    const later = createUploadStore(path, () => t0 + UPLOAD_STATE_MAX_AGE_MS);
    expect(await later.find(key)).toBeUndefined();
    await later.save({ ...key, path: "/daten/neu.blend" }, "/uploads/neu");
    expect(JSON.parse(readFileSync(path, "utf8")).uploads).toHaveLength(1);
  });

  test("eine kaputte, fremde oder unlesbare Datei ist ein leerer Stand und wird beim Schreiben ersetzt", async () => {
    const path = file();
    const store = createUploadStore(path);
    await store.save(key, "/uploads/u1");
    for (const content of ["{nope", "[]", '{"uploads": 3}', '{"uploads": [1, {"url": 2}, null]}']) {
      writeFileSync(path, content);
      expect(await createUploadStore(path).find(key)).toBeUndefined();
    }
    writeFileSync(path, "{nope");
    await createUploadStore(path).save(key, "/uploads/u2");
    expect(await createUploadStore(path).find(key)).toBe("/uploads/u2");
  });

  test("ohne Pfad (kein Home) und bei Fehlern beim Schreiben wirft nichts, es gibt nur keinen Stand", async () => {
    const none = createUploadStore(undefined);
    await none.save(key, "/uploads/u1");
    expect(await none.find(key)).toBeUndefined();
    await none.forget(key);

    // Das „Verzeichnis“ der Datei ist eine Datei: Schreiben scheitert.
    const blocked = join(tempDir(), "blockiert");
    writeFileSync(blocked, "x");
    const store = createUploadStore(join(blocked, "uploads.json"));
    await expect(store.save(key, "/uploads/u1")).resolves.toBeUndefined();
    expect(await store.find(key)).toBeUndefined();
    await expect(store.settled()).resolves.toBeUndefined();
  });

  test("Zugriffe laufen nacheinander, auch wenn sie ohne zu warten angestoßen werden", async () => {
    const path = file();
    const store = createUploadStore(path);
    const keys = Array.from({ length: 8 }, (_, i) => ({ ...key, path: `/daten/datei-${i}.bin` }));
    for (const [i, k] of keys.entries()) void store.save(k, `/uploads/u${i}`);
    void store.forget(keys[3] as UploadKey);
    await store.settled();
    const found = await Promise.all(keys.map((k) => store.find(k)));
    expect(found).toEqual(keys.map((_, i) => (i === 3 ? undefined : `/uploads/u${i}`)));
  });
});

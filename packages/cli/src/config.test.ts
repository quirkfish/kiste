import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { configFilePath, loadConfig, saveConfig } from "./config.ts";
import { tempDir } from "./testing.ts";

const posix = process.platform !== "win32";

describe("configFilePath", () => {
  test("XDG_CONFIG_HOME hat Vorrang", () => {
    expect(configFilePath({ XDG_CONFIG_HOME: "/xdg" }, "linux", "/home/me")).toBe(
      "/xdg/kiste/config.json",
    );
  });
  test("sonst ~/.config", () => {
    expect(configFilePath({}, "linux", "/home/me")).toBe("/home/me/.config/kiste/config.json");
    expect(configFilePath({}, "darwin", "/Users/me")).toBe("/Users/me/.config/kiste/config.json");
  });
  test("ein relativer XDG_CONFIG_HOME zählt nicht (XDG-Spezifikation)", () => {
    expect(configFilePath({ XDG_CONFIG_HOME: "rel" }, "linux", "/home/me")).toBe(
      "/home/me/.config/kiste/config.json",
    );
  });
  test("Windows: %APPDATA%\\kiste\\config.json", () => {
    expect(
      configFilePath({ APPDATA: "C:\\Users\\me\\AppData\\Roaming" }, "win32", "C:\\Users\\me"),
    ).toBe("C:\\Users\\me\\AppData\\Roaming\\kiste\\config.json");
    expect(configFilePath({}, "win32", "C:\\Users\\me")).toBe(
      "C:\\Users\\me\\AppData\\Roaming\\kiste\\config.json",
    );
  });
  test("ohne Home und ohne XDG gibt es keinen Pfad", () => {
    expect(configFilePath({}, "linux", undefined)).toBeUndefined();
    expect(configFilePath({}, "win32", undefined)).toBeUndefined();
  });
});

describe("saveConfig", () => {
  const login = { server: "http://kiste.test", token: "kiste_geheim-0123456789" };

  test("schreibt Server und Token; Datei 0600, Verzeichnis 0700", async () => {
    const path = join(tempDir(), "kiste", "config.json");
    await saveConfig(path, login);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(login);
    if (posix) {
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(join(path, "..")).mode & 0o777).toBe(0o700);
    }
  });

  // Windows kennt keine POSIX-Rechte.
  test.skipIf(!posix)(
    "ersetzt eine Datei mit weiteren Rechten und zieht ein offenes Verzeichnis zu",
    async () => {
      const dir = join(tempDir(), "kiste");
      const path = join(dir, "config.json");
      mkdirSync(dir, { mode: 0o755 });
      writeFileSync(path, "{}", { mode: 0o644 });
      chmodSync(path, 0o644);
      await saveConfig(path, login);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    },
  );

  test("lässt keine Temp-Datei zurück, auch beim zweiten Mal nicht", async () => {
    const dir = join(tempDir(), "kiste");
    await saveConfig(join(dir, "config.json"), login);
    await saveConfig(join(dir, "config.json"), { ...login, token: "kiste_anderes-0123456789" });
    expect(readdirSync(dir)).toEqual(["config.json"]);
  });

  test("scheitert das Schreiben, bleibt die alte Datei und keine Temp-Datei, die Meldung nennt das Token nicht", async () => {
    const dir = join(tempDir(), "kiste");
    const path = join(dir, "config.json");
    await saveConfig(path, login);
    // Ein Ordner an der Stelle der Datei: `rename` scheitert.
    const blocked = join(dir, "sub", "config.json");
    mkdirSync(blocked, { recursive: true });
    const err = await saveConfig(blocked, { ...login, token: "kiste_neu-0123456789" }).catch(
      (e) => e,
    );
    expect(err).toMatchObject({ code: "config" });
    expect(err.message).not.toContain("kiste_neu-0123456789");
    expect(readdirSync(join(dir, "sub"))).toEqual(["config.json"]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(login);
  });

  test("ohne Verzeichnis (kein Home) ein verständlicher Fehler", async () => {
    await expect(saveConfig(undefined, login)).rejects.toMatchObject({ code: "config" });
  });
});

describe("loadConfig", () => {
  test("fehlt die Datei, gibt es keine Anmeldung", async () => {
    expect(await loadConfig(join(tempDir(), "kiste", "config.json"))).toBeUndefined();
    expect(await loadConfig(undefined)).toBeUndefined();
  });

  test("liest zurück, was saveConfig schrieb", async () => {
    const path = join(tempDir(), "kiste", "config.json");
    await saveConfig(path, { server: "http://a", token: "b" });
    expect(await loadConfig(path)).toEqual({ server: "http://a", token: "b" });
  });

  test("kaputtes JSON: Meldung ohne Inhalt der Datei (JSON.parse zitiert ihn)", async () => {
    const path = join(tempDir(), "config.json");
    writeFileSync(path, '{"server":"http://a","token":"kiste_geheim-0123456789",');
    const err = await loadConfig(path).catch((e) => e);
    expect(err).toMatchObject({ code: "config" });
    expect(err.message).toContain(path);
    expect(err.message).not.toContain("kiste_geheim");
  });

  test.each(["[]", "42", "null", '"text"'])("unerwartetes Format %s", async (content) => {
    const path = join(tempDir(), "config.json");
    writeFileSync(path, content);
    await expect(loadConfig(path)).rejects.toMatchObject({ code: "config" });
  });

  test("nicht lesbar (hier: ein Ordner) ist ein Konfigurationsfehler", async () => {
    await expect(loadConfig(tempDir())).rejects.toMatchObject({ code: "config" });
  });
});

import { describe, expect, test } from "vitest";
import { loadConfig } from "./config.ts";

describe("loadConfig", () => {
  test("Defaults ohne Umgebungsvariablen", () => {
    const config = loadConfig({});
    expect(config.port).toBe(3000);
    expect(config.logLevel).toBe("info");
    expect(config.publicUrl).toBe("http://localhost:3000");
    expect(config.dataDir).toMatch(/data$/);
  });

  test("übernimmt gültige Werte", () => {
    const config = loadConfig({ KISTE_PORT: "8080", KISTE_PUBLIC_URL: "https://kiste.example" });
    expect(config.port).toBe(8080);
    expect(config.publicUrl).toBe("https://kiste.example");
  });

  test.each([
    ["KISTE_PORT", "abc"],
    ["KISTE_PORT", "70000"],
    ["KISTE_LOG_LEVEL", "laut"],
    ["KISTE_PUBLIC_URL", "ftp://x"],
    ["KISTE_ADMIN_TOKEN", "zu-kurz"],
  ])("%s=%s bricht mit Meldung ab", (key, value) => {
    expect(() => loadConfig({ [key]: value })).toThrow(
      new RegExp(`Ungültige Konfiguration[\\s\\S]*${key}`),
    );
  });
});

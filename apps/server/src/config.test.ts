import { describe, expect, test } from "vitest";
import { loadConfig } from "./config.ts";

describe("loadConfig", () => {
  test("Defaults ohne Umgebungsvariablen", () => {
    const config = loadConfig({});
    expect(config.port).toBe(3000);
    expect(config.logLevel).toBe("info");
    expect(config.publicUrl).toBe("http://localhost:3000");
    expect(config.dataDir).toMatch(/data$/);
    expect(config.maxUploadBytes).toBe(4 * 1024 ** 3);
    expect(config.auditRetention).toEqual({ eventsDays: 0, accessDays: 90 });
  });

  test.each([
    ["0", "0", { eventsDays: 0, accessDays: 0 }],
    ["30", "7", { eventsDays: 30, accessDays: 7 }],
    ["36500", "36500", { eventsDays: 36500, accessDays: 36500 }],
  ])("Aufbewahrung %s/%s Tage", (events, access, expected) => {
    const config = loadConfig({
      KISTE_AUDIT_RETENTION_DAYS: events,
      KISTE_AUDIT_ACCESS_RETENTION_DAYS: access,
    });
    expect(config.auditRetention).toEqual(expected);
  });

  test("übernimmt gültige Werte", () => {
    const config = loadConfig({
      KISTE_PORT: "8080",
      KISTE_PUBLIC_URL: "https://kiste.example",
      KISTE_MAX_UPLOAD_BYTES: "1048576",
    });
    expect(config.port).toBe(8080);
    expect(config.publicUrl).toBe("https://kiste.example");
    expect(config.maxUploadBytes).toBe(1024 * 1024);
  });

  test.each([
    ["KISTE_PORT", "abc"],
    ["KISTE_PORT", "70000"],
    ["KISTE_LOG_LEVEL", "laut"],
    ["KISTE_PUBLIC_URL", "ftp://x"],
    ["KISTE_ADMIN_TOKEN", "zu-kurz"],
    ["KISTE_MAX_UPLOAD_BYTES", "0"],
    ["KISTE_MAX_UPLOAD_BYTES", "4GB"],
    ...["KISTE_AUDIT_RETENTION_DAYS", "KISTE_AUDIT_ACCESS_RETENTION_DAYS"].flatMap((key) => [
      [key, "-1"],
      [key, "1.5"],
      [key, "36501"],
      [key, "neunzig"],
    ]),
  ])("%s=%s bricht mit Meldung ab", (key, value) => {
    expect(() => loadConfig({ [key]: value })).toThrow(
      new RegExp(`Ungültige Konfiguration[\\s\\S]*${key}`),
    );
  });
});

import { describe, expect, test } from "vitest";
import { configWarnings, loadConfig } from "./config.ts";

describe("loadConfig", () => {
  test("defaults without environment variables", () => {
    const config = loadConfig({});
    expect(config.port).toBe(3000);
    expect(config.logLevel).toBe("info");
    expect(config.publicUrl).toBeUndefined();
    expect(config.dataDir).toMatch(/data$/);
    expect(config.maxUploadBytes).toBe(4 * 1024 ** 3);
    expect(config.auditRetention).toEqual({ eventsDays: 0, accessDays: 90 });
  });

  test.each([
    ["0", "0", { eventsDays: 0, accessDays: 0 }],
    ["30", "7", { eventsDays: 30, accessDays: 7 }],
    ["36500", "36500", { eventsDays: 36500, accessDays: 36500 }],
  ])("retention %s/%s days", (events, access, expected) => {
    const config = loadConfig({
      KISTE_AUDIT_RETENTION_DAYS: events,
      KISTE_AUDIT_ACCESS_RETENTION_DAYS: access,
    });
    expect(config.auditRetention).toEqual(expected);
  });

  test("accepts valid values", () => {
    const config = loadConfig({
      KISTE_PORT: "8080",
      KISTE_PUBLIC_URL: "https://kiste.example",
      KISTE_MAX_UPLOAD_BYTES: "1048576",
    });
    expect(config.port).toBe(8080);
    expect(config.publicUrl).toBe("https://kiste.example");
    expect(config.maxUploadBytes).toBe(1024 * 1024);
  });

  test("an empty variable counts as not set, as Compose passes an empty line in .env", () => {
    const names = [
      "PORT",
      "PUBLIC_URL",
      "ADMIN_TOKEN",
      "LOG_LEVEL",
      "MAX_UPLOAD_BYTES",
      "TRASH_DAYS",
    ];
    const empty = Object.fromEntries(names.map((name) => [`KISTE_${name}`, ""]));
    // Not 0 days: that would mean never deleting anything from the trash.
    expect(loadConfig(empty)).toEqual(loadConfig({}));
  });

  test.each([
    ["HTTPS://Kiste.Example", "https://kiste.example"],
    ["https://kiste.example/", "https://kiste.example"],
    ["https://kiste.example/sub/", "https://kiste.example/sub"],
  ])("KISTE_PUBLIC_URL %s is normalized to %s", (value, expected) => {
    expect(loadConfig({ KISTE_PUBLIC_URL: value }).publicUrl).toBe(expected);
  });

  test.each([
    [{}, 0],
    [{ KISTE_PUBLIC_URL: "http://kiste.lan" }, 1],
    [{ KISTE_PUBLIC_URL: "HTTP://kiste.lan" }, 1],
    [{ KISTE_PUBLIC_URL: "http://localhost:3000" }, 0],
    [{ KISTE_PUBLIC_URL: "https://kiste.example" }, 0],
  ])("startup warnings for %j: %i", (env, count) => {
    expect(configWarnings(loadConfig(env))).toHaveLength(count);
  });

  test.each([
    ["KISTE_PORT", "abc"],
    ["KISTE_PORT", "70000"],
    ["KISTE_LOG_LEVEL", "loud"],
    ["KISTE_PUBLIC_URL", "ftp://x"],
    ["KISTE_ADMIN_TOKEN", "too-short"],
    ["KISTE_MAX_UPLOAD_BYTES", "0"],
    ["KISTE_MAX_UPLOAD_BYTES", "4GB"],
    ...["KISTE_AUDIT_RETENTION_DAYS", "KISTE_AUDIT_ACCESS_RETENTION_DAYS"].flatMap((key) => [
      [key, "-1"],
      [key, "1.5"],
      [key, "36501"],
      [key, "ninety"],
    ]),
  ])("%s=%s aborts with a message", (key, value) => {
    expect(() => loadConfig({ [key]: value })).toThrow(
      new RegExp(`Invalid configuration[\\s\\S]*${key}`),
    );
  });
});

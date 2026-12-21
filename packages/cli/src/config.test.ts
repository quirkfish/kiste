import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { configFilePath, loadConfig, saveConfig, withLogin } from "./config.ts";
import { tempDir } from "./testing.ts";

const posix = process.platform !== "win32";

describe("configFilePath", () => {
  test("XDG_CONFIG_HOME takes precedence", () => {
    expect(configFilePath({ XDG_CONFIG_HOME: "/xdg" }, "linux", "/home/me")).toBe(
      "/xdg/kiste/config.json",
    );
  });
  test("otherwise ~/.config", () => {
    expect(configFilePath({}, "linux", "/home/me")).toBe("/home/me/.config/kiste/config.json");
    expect(configFilePath({}, "darwin", "/Users/me")).toBe("/Users/me/.config/kiste/config.json");
  });
  test("a relative XDG_CONFIG_HOME does not count (XDG specification)", () => {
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
  test("without a home and without XDG there is no path", () => {
    expect(configFilePath({}, "linux", undefined)).toBeUndefined();
    expect(configFilePath({}, "win32", undefined)).toBeUndefined();
  });
});

describe("saveConfig", () => {
  const login = withLogin(undefined, "http://kiste.test", "kiste_secret-0123456789");
  const other = (token: string) => withLogin(undefined, "http://kiste.test", token);

  test("writes the token per server and the current server; file 0600, directory 0700", async () => {
    const path = join(tempDir(), "kiste", "config.json");
    await saveConfig(path, login);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      current: "http://kiste.test",
      servers: { "http://kiste.test": { token: "kiste_secret-0123456789" } },
    });
    if (posix) {
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(join(path, "..")).mode & 0o777).toBe(0o700);
    }
  });

  // Windows has no POSIX permissions.
  test.skipIf(!posix)(
    "replaces a file with wider permissions and closes an open directory",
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

  test("leaves no temp file behind, not even the second time", async () => {
    const dir = join(tempDir(), "kiste");
    await saveConfig(join(dir, "config.json"), login);
    await saveConfig(join(dir, "config.json"), other("kiste_other-0123456789"));
    expect(readdirSync(dir)).toEqual(["config.json"]);
  });

  test("if writing fails, the old file stays and no temp file, and the message does not name the token", async () => {
    const dir = join(tempDir(), "kiste");
    const path = join(dir, "config.json");
    await saveConfig(path, login);
    // A folder in place of the file: `rename` fails.
    const blocked = join(dir, "sub", "config.json");
    mkdirSync(blocked, { recursive: true });
    const err = await saveConfig(blocked, other("kiste_new-0123456789")).catch((e) => e);
    expect(err).toMatchObject({ code: "config" });
    expect(err.message).not.toContain("kiste_new-0123456789");
    expect(readdirSync(join(dir, "sub"))).toEqual(["config.json"]);
    expect(await loadConfig(path)).toEqual(login);
  });

  test("without a directory (no home) an understandable error", async () => {
    await expect(saveConfig(undefined, login)).rejects.toMatchObject({ code: "config" });
  });
});

describe("loadConfig", () => {
  test("without the file there is no login", async () => {
    expect(await loadConfig(join(tempDir(), "kiste", "config.json"))).toBeUndefined();
    expect(await loadConfig(undefined)).toBeUndefined();
  });

  test("reads back what saveConfig wrote; a login for a second server keeps the first", async () => {
    const path = join(tempDir(), "kiste", "config.json");
    await saveConfig(path, withLogin(withLogin(undefined, "http://a", "t-a"), "http://b", "t-b"));
    expect(await loadConfig(path)).toEqual({
      current: "http://b",
      servers: { "http://a": { token: "t-a" }, "http://b": { token: "t-b" } },
    });
  });

  // Before ADR 0031 the file held one login: `{ server, token }`.
  test("the old format becomes the login for its server", async () => {
    const path = join(tempDir(), "config.json");
    writeFileSync(path, JSON.stringify({ server: "http://A.test/", token: "t" }));
    expect(await loadConfig(path)).toEqual({
      current: "http://a.test",
      servers: { "http://a.test": { token: "t" } },
    });
  });

  test.each([
    [{ token: "t" }],
    [{ server: "not a url", token: "t" }],
    [{ server: 42, token: "t" }],
  ])("the old format without a valid server keeps its token out: %j", async (content) => {
    const path = join(tempDir(), "config.json");
    writeFileSync(path, JSON.stringify(content));
    expect(await loadConfig(path)).toEqual({
      current: undefined,
      servers: {},
      orphanedToken: true,
    });
  });

  test.each([
    { servers: [] },
    { servers: { "http://a.test/": { token: "t" } } },
    { servers: { "not a url": { token: "t" } } },
    { servers: { "http://a.test": { token: 1 } } },
    { servers: { "http://a.test": null } },
  ])("a server list that is not well-formed: %j", async (content) => {
    const path = join(tempDir(), "config.json");
    writeFileSync(path, JSON.stringify(content));
    await expect(loadConfig(path)).rejects.toMatchObject({ code: "config" });
  });

  test("broken JSON: message without the file's content (JSON.parse quotes it)", async () => {
    const path = join(tempDir(), "config.json");
    writeFileSync(path, '{"server":"http://a","token":"kiste_secret-0123456789",');
    const err = await loadConfig(path).catch((e) => e);
    expect(err).toMatchObject({ code: "config" });
    expect(err.message).toContain(path);
    expect(err.message).not.toContain("kiste_secret");
  });

  test.each(["[]", "42", "null", '"text"'])("unexpected format %s", async (content) => {
    const path = join(tempDir(), "config.json");
    writeFileSync(path, content);
    await expect(loadConfig(path)).rejects.toMatchObject({ code: "config" });
  });

  test("not readable (here: a folder) is a config error", async () => {
    await expect(loadConfig(tempDir())).rejects.toMatchObject({ code: "config" });
  });
});

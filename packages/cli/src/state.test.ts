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
  test("XDG_STATE_HOME takes precedence", () => {
    expect(stateFilePath({ XDG_STATE_HOME: "/xdg" }, "linux", "/home/me")).toBe(
      "/xdg/kiste/uploads.json",
    );
  });
  test("otherwise ~/.local/state", () => {
    expect(stateFilePath({}, "linux", "/home/me")).toBe("/home/me/.local/state/kiste/uploads.json");
    expect(stateFilePath({}, "darwin", "/Users/me")).toBe(
      "/Users/me/.local/state/kiste/uploads.json",
    );
  });
  test("a relative XDG_STATE_HOME does not count (XDG specification)", () => {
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
  test("without a home and without XDG there is no path", () => {
    expect(stateFilePath({}, "linux", undefined)).toBeUndefined();
    expect(stateFilePath({}, "win32", undefined)).toBeUndefined();
  });
});

describe("createUploadStore", () => {
  const key: UploadKey = {
    server: "http://kiste.test",
    path: "/data/ship.blend",
    size: 60_000_000,
    mtimeMs: 1_760_000_000_123.5,
  };
  const file = () => join(tempDir(), "state", "kiste", "uploads.json");

  test("remembers the URL per file; server, path, size and modification time must all match", async () => {
    const store = createUploadStore(file());
    expect(await store.find(key)).toBeUndefined();
    await store.save(key, "/uploads/u1");
    expect(await store.find(key)).toBe("/uploads/u1");
    for (const other of [
      { ...key, server: "http://anders.test" },
      { ...key, path: "/data/other.blend" },
      { ...key, size: key.size + 1 },
      { ...key, mtimeMs: key.mtimeMs + 1 },
    ]) {
      expect(await store.find(other)).toBeUndefined();
    }
  });

  test("saves across runs, replaces the state of the same file and leaves other files alone", async () => {
    const path = file();
    const second = { ...key, path: "/data/second.blend" };
    await createUploadStore(path).save(key, "/uploads/u1");
    await createUploadStore(path).save(second, "/uploads/u2");
    await createUploadStore(path).save(key, "/uploads/u3");
    const store = createUploadStore(path);
    expect(await store.find(key)).toBe("/uploads/u3");
    expect(await store.find(second)).toBe("/uploads/u2");
    expect(JSON.parse(readFileSync(path, "utf8")).uploads).toHaveLength(2);
  });

  test("a state for an earlier version of the same file is outdated: saving and forgetting clear it away", async () => {
    const path = file();
    const store = createUploadStore(path);
    await store.save(key, "/uploads/old");
    const changed = { ...key, size: key.size + 1 };
    // The file has changed: the old state no longer fits, and it should not be left lying around.
    expect(await store.find(changed)).toBeUndefined();
    await store.save(changed, "/uploads/new");
    expect(await store.find(key)).toBeUndefined();
    expect(JSON.parse(readFileSync(path, "utf8")).uploads).toHaveLength(1);
    await store.save(key, "/uploads/old-again");
    await store.forget(changed);
    expect(existsSync(path)).toBe(false);
  });

  test("forget: the entry is gone, the others stay; without entries no file remains", async () => {
    const path = file();
    const second = { ...key, path: "/data/second.blend" };
    const store = createUploadStore(path);
    await store.save(key, "/uploads/u1");
    await store.save(second, "/uploads/u2");
    await store.forget(key);
    expect(await store.find(key)).toBeUndefined();
    expect(await store.find(second)).toBe("/uploads/u2");
    await store.forget(second);
    expect(existsSync(path)).toBe(false);
    // Forgetting something unknown is not an error and creates nothing.
    await store.forget(key);
    expect(existsSync(path)).toBe(false);
  });

  // Windows has no POSIX permissions.
  test.skipIf(!posix)(
    "the file is 0600, the directory 0700, and no temp file remains",
    async () => {
      const path = file();
      await createUploadStore(path).save(key, "/uploads/u1");
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
      expect(readdirSync(dirname(path))).toEqual(["uploads.json"]);
    },
  );

  test("the content: server, path, size, modification time, URL, timestamp, nothing else", async () => {
    const path = file();
    await createUploadStore(path, () => Date.parse("2026-10-19T12:00:00Z")).save(
      key,
      "/uploads/u1",
    );
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      uploads: [{ ...key, url: "/uploads/u1", savedAt: "2026-10-19T12:00:00.000Z" }],
    });
  });

  test("an entry older than the server's limit (7 days) no longer applies and disappears on writing", async () => {
    const path = file();
    const t0 = Date.parse("2026-10-19T12:00:00Z");
    await createUploadStore(path, () => t0).save(key, "/uploads/old");
    const nearly = createUploadStore(path, () => t0 + UPLOAD_STATE_MAX_AGE_MS - 1);
    expect(await nearly.find(key)).toBe("/uploads/old");
    const later = createUploadStore(path, () => t0 + UPLOAD_STATE_MAX_AGE_MS);
    expect(await later.find(key)).toBeUndefined();
    await later.save({ ...key, path: "/data/new.blend" }, "/uploads/new");
    expect(JSON.parse(readFileSync(path, "utf8")).uploads).toHaveLength(1);
  });

  test("a broken, foreign or unreadable file is an empty state and is replaced on writing", async () => {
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

  test("without a path (no home) and on write errors nothing throws, there is just no state", async () => {
    const none = createUploadStore(undefined);
    await none.save(key, "/uploads/u1");
    expect(await none.find(key)).toBeUndefined();
    await none.forget(key);

    // The file's "directory" is a file: writing fails.
    const blocked = join(tempDir(), "blocked");
    writeFileSync(blocked, "x");
    const store = createUploadStore(join(blocked, "uploads.json"));
    await expect(store.save(key, "/uploads/u1")).resolves.toBeUndefined();
    expect(await store.find(key)).toBeUndefined();
    await expect(store.settled()).resolves.toBeUndefined();
  });

  test("accesses run one after another, even if they are triggered without waiting", async () => {
    const path = file();
    const store = createUploadStore(path);
    const keys = Array.from({ length: 8 }, (_, i) => ({ ...key, path: `/data/file-${i}.bin` }));
    for (const [i, k] of keys.entries()) void store.save(k, `/uploads/u${i}`);
    void store.forget(keys[3] as UploadKey);
    await store.settled();
    const found = await Promise.all(keys.map((k) => store.find(k)));
    expect(found).toEqual(keys.map((_, i) => (i === 3 ? undefined : `/uploads/u${i}`)));
  });
});

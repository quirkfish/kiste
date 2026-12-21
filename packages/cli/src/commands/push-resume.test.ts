// `push` resumes the upload of large files across several runs: the URL of the tus upload is in the state file
// (`state.ts`) as long as the file is unchanged. The tus server is an in-memory fake, the file a sparse file just over
// 50 MB (creating it costs nothing, reading it yields zeros).
import { existsSync, readFileSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DIRECT_UPLOAD_LIMIT } from "@quirkfish/kiste-api";
import { describe, expect, test } from "vitest";
import {
  ASSET,
  json,
  kiste,
  type Recorded,
  recordingFetch,
  SERVER,
  TOKEN,
  TUS_BLOB_SHA,
  tempDir,
  tusRoutes,
  VERSION,
  withFakeTime,
} from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";
const MIB = 1024 * 1024;
/** Just over the limit: tus, in 8 MiB chunks (six whole ones and a remainder). */
const BIG = DIRECT_UPLOAD_LIMIT + 1;
const CHUNK = 8 * MIB;

/** An in-memory tus server (`tusRoutes`), plus the asset `space/anchor` with version creation. */
function tusServer() {
  const { routes, uploads, hooks } = tusRoutes();
  const server = recordingFetch({
    [`GET ${API}/assets/by-ref`]: () => json(ASSET),
    ...routes,
    [`POST ${API}/assets/a1/versions`]: () => json({ ...VERSION, number: 3 }, 201),
  });
  return { ...server, uploads, hooks };
}

/** A sparse file of size `size`. */
function bigFile(dir: string, name = "ship.bin", size = BIG) {
  const path = join(dir, name);
  writeFileSync(path, "");
  truncateSync(path, size);
  return path;
}

const uploadRequests = (requests: Recorded[], from = 0) =>
  requests.slice(from).filter((r) => r.path.startsWith(`${API}/uploads`));
const patchOffsets = (requests: Recorded[], from = 0) =>
  uploadRequests(requests, from)
    .filter((r) => r.method === "PATCH")
    .map((r) => Number(r.headers.get("upload-offset")));

// Every run pushes about 50 MB through the fake, several runs per test; 60 s instead of Vitest's 5 s, because the CI
// runner is slow.
describe("push: resuming large files across several runs", { timeout: 60_000 }, () => {
  /** A first run that ends with Ctrl+C after the second chunk (the server has 16 MiB). */
  async function interrupted(server: ReturnType<typeof tusServer>, dir: string, file: string) {
    const controller = new AbortController();
    server.hooks.onPatch = (n) => {
      if (n === 2) controller.abort();
    };
    const result = await kiste(["push", file, "--asset", "space/anchor"], {
      dir,
      env,
      fetch: server.fetch,
      signal: controller.signal,
    });
    server.hooks.onPatch = () => {};
    return result;
  }

  test("after Ctrl+C the next run continues at the server's offset instead of from the beginning", async () => {
    const dir = tempDir();
    const file = bigFile(dir);
    const server = tusServer();

    const first = await interrupted(server, dir, file);
    expect(first.code).toBe(1);
    expect(first.stderr).toContain("kiste: Cancelled");
    expect(first.stateFile && existsSync(first.stateFile)).toBe(true);
    const state = JSON.parse(readFileSync(first.stateFile ?? "", "utf8"));
    expect(state).toEqual({
      uploads: [
        {
          server: SERVER,
          path: file,
          size: BIG,
          mtimeMs: expect.any(Number),
          url: "/uploads/u1",
          savedAt: expect.any(String),
        },
      ],
    });
    // The token is nowhere in the file.
    expect(readFileSync(first.stateFile ?? "", "utf8")).not.toContain(TOKEN);
    expect(server.uploads.get("u1")?.offset).toBe(2 * CHUNK);
    const before = server.requests.length;

    const second = await kiste(["push", file, "--asset", "space/anchor"], {
      dir,
      env,
      fetch: server.fetch,
    });
    expect(second.code).toBe(0);
    expect(second.stderr).toContain("Resuming the earlier upload of ship.bin");
    expect(second.stdout).toContain("as version 3");
    // No new upload, no byte before 16 MiB again: HEAD, then the remaining chunks from offset 16 MiB.
    const methods = uploadRequests(server.requests, before).map((r) => r.method);
    expect(methods).not.toContain("POST");
    expect(methods[0]).toBe("HEAD");
    expect(patchOffsets(server.requests, before)).toEqual([
      2 * CHUNK,
      3 * CHUNK,
      4 * CHUNK,
      5 * CHUNK,
      6 * CHUNK,
    ]);
    expect(server.uploads.get("u1")?.offset).toBe(BIG);
    expect(server.uploads.size).toBe(1);
    // Done: nothing is left behind.
    expect(existsSync(second.stateFile ?? "")).toBe(false);
  });

  test("without an answer from the server (an outage longer than the retries) the state stays, a new run resumes", async () => {
    const dir = tempDir();
    const file = bigFile(dir);
    const server = tusServer();
    server.hooks.onPatch = (n) => {
      if (n === 3) server.hooks.down = true;
    };
    const failed = await withFakeTime(() =>
      kiste(["push", file, "--asset", "space/anchor", "--json"], { dir, env, fetch: server.fetch }),
    );
    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.stdout).error.code).toBe("network");
    expect(JSON.parse(readFileSync(failed.stateFile ?? "", "utf8")).uploads).toHaveLength(1);
    expect(server.uploads.get("u1")?.offset).toBe(3 * CHUNK);

    server.hooks.down = false;
    const before = server.requests.length;
    const again = await kiste(["push", file, "--asset", "space/anchor"], {
      dir,
      env,
      fetch: server.fetch,
    });
    expect(again.code).toBe(0);
    expect(patchOffsets(server.requests, before)[0]).toBe(3 * CHUNK);
    expect(uploadRequests(server.requests, before).map((r) => r.method)).not.toContain("POST");
  });

  describe("a changed file starts from the beginning", () => {
    test.each([
      [
        "different modification time",
        (file: string) => utimesSync(file, new Date(), new Date(Date.now() + 60_000)),
      ],
      ["different size", (file: string) => truncateSync(file, BIG + MIB)],
    ])("%s", async (_, change) => {
      const dir = tempDir();
      const file = bigFile(dir);
      const server = tusServer();
      expect((await interrupted(server, dir, file)).code).toBe(1);
      change(file);
      const before = server.requests.length;

      const result = await kiste(["push", file, "--asset", "space/anchor"], {
        dir,
        env,
        fetch: server.fetch,
      });
      expect(result.code).toBe(0);
      expect(result.stderr).not.toContain("Resuming");
      // A new upload, from offset 0; the old one stays on the server (it expires there).
      const methods = uploadRequests(server.requests, before).map((r) => r.method);
      expect(methods[0]).toBe("POST");
      expect(methods).not.toContain("HEAD");
      expect(patchOffsets(server.requests, before)[0]).toBe(0);
      expect(server.uploads.size).toBe(2);
      expect(existsSync(result.stateFile ?? "")).toBe(false);
    });
  });

  test("another server does not know the state", async () => {
    const dir = tempDir();
    const file = bigFile(dir);
    const server = tusServer();
    expect((await interrupted(server, dir, file)).code).toBe(1);
    const before = server.requests.length;
    // The same fake under another URL (the request URLs differ there).
    const result = await kiste(["push", file, "--asset", "space/anchor"], {
      dir,
      env: { KISTE_SERVER: "http://anders.test:3000", KISTE_TOKEN: TOKEN },
      fetch: server.fetch,
    });
    expect(result.code).toBe(0);
    expect(uploadRequests(server.requests, before)[0]?.method).toBe("POST");
  });

  test("if the server forgot the URL (404), a new upload starts and the state points to it", async () => {
    const dir = tempDir();
    const file = bigFile(dir);
    const server = tusServer();
    expect((await interrupted(server, dir, file)).code).toBe(1);
    server.uploads.clear();
    const before = server.requests.length;

    const result = await kiste(["push", file, "--asset", "space/anchor"], {
      dir,
      env,
      fetch: server.fetch,
    });
    expect(result.code).toBe(0);
    expect(
      uploadRequests(server.requests, before)
        .map((r) => r.method)
        .slice(0, 2),
    ).toEqual(["HEAD", "POST"]);
    expect(patchOffsets(server.requests, before)[0]).toBe(0);
    expect(server.uploads.get("u2")?.offset).toBe(BIG);
    expect(existsSync(result.stateFile ?? "")).toBe(false);
  });

  test("if the server rejects the URL (403), the run fails, forgets the state, and the next one starts from the beginning", async () => {
    const dir = tempDir();
    const file = bigFile(dir);
    const server = tusServer();
    expect((await interrupted(server, dir, file)).code).toBe(1);
    server.hooks.headStatus = 403;

    const rejected = await kiste(["push", file, "--asset", "space/anchor"], {
      dir,
      env,
      fetch: server.fetch,
    });
    expect(rejected.code).toBe(1);
    expect(rejected.stderr).toContain(
      "Not allowed (HTTP 403): No. The earlier upload of ship.bin could not be continued; the next run starts it from the beginning.",
    );
    expect(existsSync(rejected.stateFile ?? "")).toBe(false);

    server.hooks.headStatus = undefined;
    const before = server.requests.length;
    const fresh = await kiste(["push", file, "--asset", "space/anchor"], {
      dir,
      env,
      fetch: server.fetch,
    });
    expect(fresh.code).toBe(0);
    expect(fresh.stderr).not.toContain("Resuming");
    expect(uploadRequests(server.requests, before)[0]?.method).toBe("POST");
    expect(patchOffsets(server.requests, before)[0]).toBe(0);
  });

  test("a large rendition resumes too, separately from the main file", async () => {
    const dir = tempDir();
    const main = join(dir, "modell.blend");
    writeFileSync(main, "BLENDER");
    const preview = bigFile(dir, "preview.glb");
    const server = tusServer();
    const controller = new AbortController();
    server.hooks.onPatch = (n) => {
      if (n === 2) controller.abort();
    };
    const argv = ["push", main, "--asset", "space/anchor", "--rendition", `preview-glb=${preview}`];
    const first = await kiste(argv, { dir, env, fetch: server.fetch, signal: controller.signal });
    expect(first.code).toBe(1);
    expect(JSON.parse(readFileSync(first.stateFile ?? "", "utf8")).uploads).toMatchObject([
      { path: preview, size: BIG },
    ]);
    server.hooks.onPatch = () => {};
    const before = server.requests.length;

    const second = await kiste(argv, { dir, env, fetch: server.fetch });
    expect(second.code).toBe(0);
    expect(second.stderr).toContain("Resuming the earlier upload of preview.glb");
    expect(patchOffsets(server.requests, before)[0]).toBe(2 * CHUNK);
    expect(existsSync(second.stateFile ?? "")).toBe(false);
  });

  test("a file up to 50 MB goes in one PUT: no state, no file", async () => {
    const dir = tempDir();
    const small = join(dir, "small.bin");
    writeFileSync(small, "small");
    const { fetch, requests } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ASSET),
      [`PUT ${API}/blobs`]: () =>
        json({ sha256: TUS_BLOB_SHA, size: 5, mime: "application/octet-stream" }, 201),
      [`POST ${API}/assets/a1/versions`]: () => json({ ...VERSION, number: 3 }, 201),
    });
    const result = await kiste(["push", small, "--asset", "space/anchor"], { dir, env, fetch });
    expect(result.code).toBe(0);
    expect(requests.some((r) => r.path.startsWith(`${API}/uploads`))).toBe(false);
    expect(existsSync(result.stateFile ?? "")).toBe(false);
  });

  test("without a home (no place for the file) the upload still runs", async () => {
    const dir = tempDir();
    const file = bigFile(dir);
    const server = tusServer();
    const result = await kiste(["push", file, "--asset", "space/anchor"], {
      dir,
      env,
      homedir: undefined,
      fetch: server.fetch,
    });
    expect(result.code).toBe(0);
    expect(server.uploads.get("u1")?.offset).toBe(BIG);
  });
});

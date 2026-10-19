// `push` setzt den Upload großer Dateien über mehrere Läufe fort: Die Adresse des tus-Uploads steht in der Zustandsdatei
// (`state.ts`), solange die Datei unverändert ist. Der tus-Server ist eine Attrappe im Speicher, die Datei eine
// Sparse-Datei knapp über 50 MB (das Anlegen kostet nichts, gelesen werden Nullen).
import { existsSync, readFileSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DIRECT_UPLOAD_LIMIT } from "@kiste/api";
import { describe, expect, test } from "vitest";
import {
  ASSET,
  json,
  kiste,
  type Recorded,
  recordingFetch,
  SERVER,
  TOKEN,
  tempDir,
  VERSION,
  withFakeTime,
} from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";
const MIB = 1024 * 1024;
/** Knapp über der Grenze: tus, in 8-MiB-Abschnitten (sechs ganze und ein Rest). */
const BIG = DIRECT_UPLOAD_LIMIT + 1;
const CHUNK = 8 * MIB;
const BLOB_SHA = "b".repeat(64);

/** Ein tus-Server im Speicher; `hooks` greifen nach dem n-ten angenommenen Abschnitt bzw. lassen Anfragen scheitern. */
function tusServer() {
  const uploads = new Map<string, { offset: number; length: number }>();
  const hooks = {
    onPatch: (_n: number) => {},
    /** Die Verbindung ist weg: HEAD und PATCH scheitern wie bei abgerissener Leitung. */
    down: false,
    /** Antwortet auf HEAD mit diesem Status (der Server lehnt die Adresse ab). */
    headStatus: undefined as number | undefined,
  };
  let created = 0;
  let patches = 0;
  const idOf = (request: Recorded) => request.path.split("/").pop() ?? "";
  const server = recordingFetch({
    [`GET ${API}/assets/by-ref`]: () => json(ASSET),
    [`POST ${API}/uploads`]: (r) => {
      const id = `u${++created}`;
      uploads.set(id, { offset: 0, length: Number(r.headers.get("upload-length")) });
      return new Response(null, { status: 201, headers: { location: `${API}/uploads/${id}` } });
    },
    [`HEAD ${API}/uploads/*`]: (r) => {
      if (hooks.down) throw new TypeError("fetch failed");
      if (hooks.headStatus) {
        return json({ error: { code: "forbidden", message: "Nein" } }, hooks.headStatus);
      }
      const upload = uploads.get(idOf(r));
      if (!upload) return json({ error: { code: "not_found", message: "weg" } }, 404);
      return new Response(null, {
        headers: { "upload-offset": String(upload.offset), "upload-length": String(upload.length) },
      });
    },
    [`PATCH ${API}/uploads/*`]: (r) => {
      if (hooks.down) throw new TypeError("fetch failed");
      const upload = uploads.get(idOf(r));
      if (!upload) return json({ error: { code: "not_found", message: "weg" } }, 404);
      if (Number(r.headers.get("upload-offset")) !== upload.offset)
        return new Response(null, { status: 409 });
      upload.offset += r.body.length;
      hooks.onPatch(++patches);
      return new Response(null, {
        status: 204,
        headers: {
          "upload-offset": String(upload.offset),
          ...(upload.offset === upload.length ? { "kiste-blob-sha256": BLOB_SHA } : {}),
        },
      });
    },
    [`PUT ${API}/blobs`]: (r) =>
      json({ sha256: "c".repeat(64), size: r.body.length, mime: "application/octet-stream" }, 201),
    [`POST ${API}/assets/a1/versions`]: () => json({ ...VERSION, number: 3 }, 201),
  });
  return { ...server, uploads, hooks };
}

/** Eine Sparse-Datei der Größe `size`. */
function bigFile(dir: string, name = "schiff.bin", size = BIG) {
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

// Jeder Lauf schiebt rund 50 MB durch die Attrappe, etliche Läufe je Test; 60 s statt der 5 s von Vitest, weil der
// CI-Runner (NAS) langsam ist.
describe("push: große Dateien über mehrere Läufe fortsetzen", { timeout: 60_000 }, () => {
  /** Ein erster Lauf, der nach dem zweiten Abschnitt mit Strg+C endet (der Server hat 16 MiB). */
  async function interrupted(server: ReturnType<typeof tusServer>, dir: string, file: string) {
    const controller = new AbortController();
    server.hooks.onPatch = (n) => {
      if (n === 2) controller.abort();
    };
    const result = await kiste(["push", file, "--asset", "space/anker"], {
      dir,
      env,
      fetch: server.fetch,
      signal: controller.signal,
    });
    server.hooks.onPatch = () => {};
    return result;
  }

  test("nach Strg+C setzt der nächste Lauf beim Stand des Servers fort statt von vorn", async () => {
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
    // Das Token steht nirgends in der Datei.
    expect(readFileSync(first.stateFile ?? "", "utf8")).not.toContain(TOKEN);
    expect(server.uploads.get("u1")?.offset).toBe(2 * CHUNK);
    const before = server.requests.length;

    const second = await kiste(["push", file, "--asset", "space/anker"], {
      dir,
      env,
      fetch: server.fetch,
    });
    expect(second.code).toBe(0);
    expect(second.stderr).toContain("Resuming the earlier upload of schiff.bin");
    expect(second.stdout).toContain("as version 3");
    // Kein neuer Upload, kein Byte vor 16 MiB noch einmal: HEAD, dann die übrigen Abschnitte ab Offset 16 MiB.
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
    // Fertig: nichts bleibt zurück.
    expect(existsSync(second.stateFile ?? "")).toBe(false);
  });

  test("ohne Antwort des Servers (Ausfall länger als das Wiederholen) bleibt der Stand, ein neuer Lauf setzt fort", async () => {
    const dir = tempDir();
    const file = bigFile(dir);
    const server = tusServer();
    server.hooks.onPatch = (n) => {
      if (n === 3) server.hooks.down = true;
    };
    const failed = await withFakeTime(() =>
      kiste(["push", file, "--asset", "space/anker", "--json"], { dir, env, fetch: server.fetch }),
    );
    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.stdout).error.code).toBe("network");
    expect(JSON.parse(readFileSync(failed.stateFile ?? "", "utf8")).uploads).toHaveLength(1);
    expect(server.uploads.get("u1")?.offset).toBe(3 * CHUNK);

    server.hooks.down = false;
    const before = server.requests.length;
    const again = await kiste(["push", file, "--asset", "space/anker"], {
      dir,
      env,
      fetch: server.fetch,
    });
    expect(again.code).toBe(0);
    expect(patchOffsets(server.requests, before)[0]).toBe(3 * CHUNK);
    expect(uploadRequests(server.requests, before).map((r) => r.method)).not.toContain("POST");
  });

  describe("eine veränderte Datei beginnt von vorn", () => {
    test.each([
      [
        "andere Änderungszeit",
        (file: string) => utimesSync(file, new Date(), new Date(Date.now() + 60_000)),
      ],
      ["andere Größe", (file: string) => truncateSync(file, BIG + MIB)],
    ])("%s", async (_, change) => {
      const dir = tempDir();
      const file = bigFile(dir);
      const server = tusServer();
      expect((await interrupted(server, dir, file)).code).toBe(1);
      change(file);
      const before = server.requests.length;

      const result = await kiste(["push", file, "--asset", "space/anker"], {
        dir,
        env,
        fetch: server.fetch,
      });
      expect(result.code).toBe(0);
      expect(result.stderr).not.toContain("Resuming");
      // Ein neuer Upload, ab Offset 0; der alte bleibt auf dem Server liegen (er verfällt dort).
      const methods = uploadRequests(server.requests, before).map((r) => r.method);
      expect(methods[0]).toBe("POST");
      expect(methods).not.toContain("HEAD");
      expect(patchOffsets(server.requests, before)[0]).toBe(0);
      expect(server.uploads.size).toBe(2);
      expect(existsSync(result.stateFile ?? "")).toBe(false);
    });
  });

  test("ein anderer Server kennt den Stand nicht", async () => {
    const dir = tempDir();
    const file = bigFile(dir);
    const server = tusServer();
    expect((await interrupted(server, dir, file)).code).toBe(1);
    const before = server.requests.length;
    // Dieselbe Attrappe unter einer anderen Adresse (die URLs der Anfragen sind dort andere).
    const result = await kiste(["push", file, "--asset", "space/anker"], {
      dir,
      env: { KISTE_SERVER: "http://anders.test:3000", KISTE_TOKEN: TOKEN },
      fetch: server.fetch,
    });
    expect(result.code).toBe(0);
    expect(uploadRequests(server.requests, before)[0]?.method).toBe("POST");
  });

  test("vergisst der Server die Adresse (404), beginnt ein neuer Upload und der Stand zeigt auf ihn", async () => {
    const dir = tempDir();
    const file = bigFile(dir);
    const server = tusServer();
    expect((await interrupted(server, dir, file)).code).toBe(1);
    server.uploads.clear();
    const before = server.requests.length;

    const result = await kiste(["push", file, "--asset", "space/anker"], {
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

  test("lehnt der Server die Adresse ab (403), scheitert der Lauf, vergisst den Stand, und der nächste beginnt von vorn", async () => {
    const dir = tempDir();
    const file = bigFile(dir);
    const server = tusServer();
    expect((await interrupted(server, dir, file)).code).toBe(1);
    server.hooks.headStatus = 403;

    const rejected = await kiste(["push", file, "--asset", "space/anker"], {
      dir,
      env,
      fetch: server.fetch,
    });
    expect(rejected.code).toBe(1);
    expect(rejected.stderr).toContain("Not allowed (HTTP 403)");
    expect(existsSync(rejected.stateFile ?? "")).toBe(false);

    server.hooks.headStatus = undefined;
    const before = server.requests.length;
    const fresh = await kiste(["push", file, "--asset", "space/anker"], {
      dir,
      env,
      fetch: server.fetch,
    });
    expect(fresh.code).toBe(0);
    expect(fresh.stderr).not.toContain("Resuming");
    expect(uploadRequests(server.requests, before)[0]?.method).toBe("POST");
    expect(patchOffsets(server.requests, before)[0]).toBe(0);
  });

  test("auch eine große Rendition setzt fort, getrennt von der Hauptdatei", async () => {
    const dir = tempDir();
    const main = join(dir, "modell.blend");
    writeFileSync(main, "BLENDER");
    const preview = bigFile(dir, "vorschau.glb");
    const server = tusServer();
    const controller = new AbortController();
    server.hooks.onPatch = (n) => {
      if (n === 2) controller.abort();
    };
    const argv = ["push", main, "--asset", "space/anker", "--rendition", `preview-glb=${preview}`];
    const first = await kiste(argv, { dir, env, fetch: server.fetch, signal: controller.signal });
    expect(first.code).toBe(1);
    expect(JSON.parse(readFileSync(first.stateFile ?? "", "utf8")).uploads).toMatchObject([
      { path: preview, size: BIG },
    ]);
    server.hooks.onPatch = () => {};
    const before = server.requests.length;

    const second = await kiste(argv, { dir, env, fetch: server.fetch });
    expect(second.code).toBe(0);
    expect(second.stderr).toContain("Resuming the earlier upload of vorschau.glb");
    expect(patchOffsets(server.requests, before)[0]).toBe(2 * CHUNK);
    expect(existsSync(second.stateFile ?? "")).toBe(false);
  });

  test("eine Datei bis 50 MB geht in einem PUT: kein Stand, keine Datei", async () => {
    const dir = tempDir();
    const small = join(dir, "klein.bin");
    writeFileSync(small, "klein");
    const { fetch, requests } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ASSET),
      [`PUT ${API}/blobs`]: () =>
        json({ sha256: BLOB_SHA, size: 5, mime: "application/octet-stream" }, 201),
      [`POST ${API}/assets/a1/versions`]: () => json({ ...VERSION, number: 3 }, 201),
    });
    const result = await kiste(["push", small, "--asset", "space/anker"], { dir, env, fetch });
    expect(result.code).toBe(0);
    expect(requests.some((r) => r.path.startsWith(`${API}/uploads`))).toBe(false);
    expect(existsSync(result.stateFile ?? "")).toBe(false);
  });

  test("ohne Zuhause (kein Ort für die Datei) läuft der Upload trotzdem", async () => {
    const dir = tempDir();
    const file = bigFile(dir);
    const server = tusServer();
    const result = await kiste(["push", file, "--asset", "space/anker"], {
      dir,
      env,
      homedir: undefined,
      fetch: server.fetch,
    });
    expect(result.code).toBe(0);
    expect(server.uploads.get("u1")?.offset).toBe(BIG);
  });
});

import { createHash } from "node:crypto";
import { KisteNetworkError, KisteProtocolError } from "@kiste/api";
import { afterEach, expect, test, vi } from "vitest";
import { client } from "./api";
import { createResumeStore } from "./lib/resume-store";
import { assetName, createUploader, uploadMime } from "./lib/upload-file";
import type { Upload, UploadHooks, UploadTarget } from "./lib/upload-queue";
import { fakeServer, hit, project } from "./test-utils";

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

const MOON = project("moon-base", { name: "Moon Base" });
const HULL = hit("moon-base", "Hull", { currentVersion: 1 });
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

const file = (content: string, name: string, type = "") =>
  new File([content], name, { type, lastModified: 42 });
const PROJECT: UploadTarget = { kind: "asset", project: "moon-base" };
const hooks = (signal = new AbortController().signal) => {
  const progress: number[] = [];
  const value: UploadHooks = { signal, onProgress: (sent) => progress.push(sent) };
  return { hooks: value, progress };
};
const upload = (f: File, target: UploadTarget, key = "vorgang-1"): Upload => ({
  id: 1,
  key,
  file: f,
  target,
  status: "uploading",
  sent: 0,
});
const bodyOf = (calls: ReturnType<typeof fakeServer>, route: string) =>
  calls.find((c) => c.route === route)?.body;

// Kleine Dateien gehen direkt, große in Abschnitten von 8 Byte; Wartezeiten entfallen.
const TUS = { directLimit: 10, chunkSize: 8, retryDelayMs: 0 };
const runner = (options = TUS, store = createResumeStore({ userId: "u1" })) =>
  createUploader({ client, store, options });

test("assetName: Dateiname ohne Endung", () => {
  expect(assetName("rumpf.glb")).toBe("rumpf");
  expect(assetName("rumpf.v2.glb")).toBe("rumpf.v2");
  expect(assetName("Anker")).toBe("Anker");
  expect(assetName(".gitignore")).toBe(".gitignore");
  expect(assetName(`${"x".repeat(300)}.png`)).toHaveLength(200);
});

test("neues Asset: Blob hochladen, dann Asset mit Version 1 aus dem Dateinamen anlegen", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  const { hooks: h, progress } = hooks();

  const result = await runner()(upload(file("bytes", "Hull.final.png", "image/png"), PROJECT), h);

  expect(result).toEqual({
    assetId: "a-moon-base-hull-final",
    projectSlug: "moon-base",
    slug: "hull-final",
    version: 1,
  });
  // Klein: ein PUT, keine tus-Anfragen; der Typ der Datei geht als Content-Type mit.
  const put = calls.find((c) => c.route === "PUT /blobs");
  expect(put?.headers.get("content-type")).toBe("image/png");
  expect(calls.some((c) => c.route.includes("/uploads"))).toBe(false);
  expect(bodyOf(calls, "POST /assets")).toEqual({
    project: "moon-base",
    name: "Hull.final",
    version: { files: [{ path: "Hull.final.png", sha256: sha("bytes"), role: "main" }] },
  });
  expect(progress).toEqual([0, 5]);
});

test("uploadMime: ohne Typ des Browsers bei Audio der Typ zur Endung, sonst der des Browsers", () => {
  expect(uploadMime(file("x", "Take 1.FLAC"))).toBe("audio/flac");
  expect(uploadMime(file("x", "take.wav", "application/octet-stream"))).toBe("audio/wav");
  expect(uploadMime(file("x", "take.opus"))).toBe("audio/ogg");
  // Was der Browser nennt, bleibt; andere Dateien ohne Typ auch.
  expect(uploadMime(file("x", "take.flac", "audio/x-flac"))).toBeUndefined();
  expect(uploadMime(file("x", "notes.bin"))).toBeUndefined();
});

test("Audio ohne Typ des Browsers geht mit dem Typ zur Endung hoch, direkt wie fortsetzbar", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  await runner()(upload(file("klein", "take.flac"), PROJECT), hooks().hooks);
  expect(calls.find((c) => c.route === "PUT /blobs")?.headers.get("content-type")).toBe(
    "audio/flac",
  );
  await runner()(upload(file("0123456789abcdef", "loop.wav"), PROJECT, "vorgang-2"), hooks().hooks);
  const created = calls.find((c) => c.route === "POST /uploads");
  expect(created?.headers.get("upload-metadata")).toBe(`filetype ${btoa("audio/wav")}`);
});

test("neue Version: Datei als Hauptdatei an das Asset, Notiz getrimmt, leere Notiz entfällt", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [HULL] });
  const target = (note?: string): UploadTarget => ({
    kind: "version",
    asset: { id: HULL.id, name: "Hull", slug: "hull", projectSlug: "moon-base" },
    note,
  });

  const first = await runner()(
    upload(file("v2", "hull-v2.png"), target("  mit Textur \n")),
    hooks().hooks,
  );
  const second = await runner()(upload(file("v3", "hull-v3.png"), target("   ")), hooks().hooks);

  expect([first.version, second.version]).toEqual([1, 2]);
  expect(first).toMatchObject({ assetId: HULL.id, slug: "hull", projectSlug: "moon-base" });
  const posts = calls.filter((c) => c.route === `POST /assets/${HULL.id}/versions`);
  expect(posts.map((c) => c.body)).toEqual([
    { files: [{ path: "hull-v2.png", sha256: sha("v2"), role: "main" }], note: "mit Textur" },
    { files: [{ path: "hull-v3.png", sha256: sha("v3"), role: "main" }] },
  ]);
  expect(calls.some((c) => c.route === "POST /assets")).toBe(false);
});

test("große Datei: fortsetzbar in Abschnitten, Fortschritt je Abschnitt", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  const content = "0123456789abcdefghij"; // 20 Byte: 8 + 8 + 4
  const { hooks: h, progress } = hooks();

  await runner()(upload(file(content, "big.bin"), PROJECT), h);

  expect(calls.filter((c) => c.route.startsWith("PATCH")).length).toBe(3);
  expect(progress).toEqual([0, 8, 16, 20]);
  expect(bodyOf(calls, "POST /assets")).toMatchObject({
    version: { files: [{ sha256: sha(content) }] },
  });
});

/** Nach `after` angenommenen Abschnitten reißt die Verbindung ab, bis `reconnect` gerufen wird. */
function interruptAfter(after: number) {
  const served = globalThis.fetch;
  const state = { down: false, patches: 0 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (state.down) throw new TypeError("fetch failed");
      const response = await served(input, init);
      if (init?.method === "PATCH" && ++state.patches === after) state.down = true;
      return response;
    }),
  );
  return { reconnect: () => (state.down = false) };
}

const patchOffsets = (calls: ReturnType<typeof fakeServer>) =>
  calls.filter((c) => c.route.startsWith("PATCH")).map((c) => c.headers.get("upload-offset"));

test("nach einer Unterbrechung setzt der nächste Versuch an derselben Stelle fort", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  const content = "0123456789abcdefghijklmnopqrstuvwxyz"; // 36 Byte: fünf Abschnitte
  const connection = interruptAfter(2);
  const run = runner();
  const big = file(content, "big.bin");

  // Erster Versuch: zwei Abschnitte kommen an, dann ist die Verbindung länger weg als die Wiederholungen reichen.
  await expect(run(upload(big, PROJECT), hooks().hooks)).rejects.toThrow(KisteNetworkError);
  expect(calls.filter((c) => c.route === "POST /assets")).toHaveLength(0);

  connection.reconnect();
  const { hooks: h, progress } = hooks();
  const result = await run(upload(big, PROJECT), h);

  // Ein einziger tus-Upload, Offsets lückenlos 0, 8, 16, 24, 32: nichts wurde doppelt gesendet.
  expect(calls.filter((c) => c.route === "POST /uploads")).toHaveLength(1);
  expect(patchOffsets(calls)).toEqual(["0", "8", "16", "24", "32"]);
  expect(progress[0]).toBe(0);
  expect(progress.at(-1)).toBe(36);
  // Das Ergebnis ist die vollständige Datei, nicht eine Mischung.
  expect(result.version).toBe(1);
  expect(bodyOf(calls, "POST /assets")).toMatchObject({
    version: { files: [{ sha256: sha(content) }] },
  });
});

test("nach dem Neuladen der Seite setzt die erneut gewählte Datei den Upload fort", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  const content = "0123456789abcdefghijklmnopqrstuvwxyz";
  const connection = interruptAfter(2);
  await expect(runner()(upload(file(content, "big.bin"), PROJECT), hooks().hooks)).rejects.toThrow(
    KisteNetworkError,
  );
  expect(localStorage.length).toBe(1);

  // „Neu geladen“: neuer Runner, neuer Speicher, neues File-Objekt mit gleichem Inhalt, Namen und Datum.
  connection.reconnect();
  const result = await runner()(upload(file(content, "big.bin"), PROJECT), hooks().hooks);

  expect(result.version).toBe(1);
  expect(calls.filter((c) => c.route === "POST /uploads")).toHaveLength(1);
  expect(patchOffsets(calls)).toEqual(["0", "8", "16", "24", "32"]);
  // Nach dem Abschluss ist nichts mehr gemerkt.
  expect(localStorage.length).toBe(0);
});

test("Abbrechen behält den Stand, bis `discard` ihn auf dem Server verwirft und vergisst", async () => {
  const calls = fakeServer({
    loggedIn: true,
    projects: [MOON],
    assets: [],
    uploadsBlocked: new Promise(() => {}), // der erste Abschnitt hängt
  });
  const controller = new AbortController();
  const run = runner();
  const big = upload(file("0123456789abcdefghij", "big.bin"), PROJECT);
  const running = run(big, hooks(controller.signal).hooks);
  const rejected = expect(running).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(localStorage.length).toBe(1));

  controller.abort();
  await rejected;
  // Der Lauf selbst verwirft nichts: Das tut die Warteschlange mit `discard`, wenn der Lauf geendet hat.
  expect(calls.map((c) => c.route)).not.toContain("DELETE /uploads/u1");
  expect(localStorage.length).toBe(1);

  await run.discard(big);
  expect(calls.map((c) => c.route)).toContain("DELETE /uploads/u1");
  expect(localStorage.length).toBe(0);
  expect(calls.some((c) => c.route === "POST /assets")).toBe(false);
});

test("discard eines gescheiterten Uploads: verwirft ihn auf dem Server und lokal; ohne Stand und für kleine Dateien tut es nichts", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  const content = "0123456789abcdefghijklmnopqrstuvwxyz";
  interruptAfter(2);
  const run = runner();
  const big = upload(file(content, "big.bin"), PROJECT);
  await expect(run(big, hooks().hooks)).rejects.toThrow(KisteNetworkError);
  expect(localStorage.length).toBe(1);

  vi.unstubAllGlobals();
  const after = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  await run.discard(big);
  expect(after.map((c) => c.route)).toEqual(["DELETE /uploads/u1"]);
  expect(localStorage.length).toBe(0);

  // Schon verworfen, und eine kleine Datei hat nie einen Stand: keine Anfrage.
  await run.discard(big);
  await run.discard(upload(file("klein", "a.png"), PROJECT));
  expect(after).toHaveLength(1);
  expect(calls.filter((c) => c.route === "POST /uploads")).toHaveLength(1);
});

test("scheitert nur das Anlegen des Assets, sendet der nächste Versuch die Datei nicht noch einmal", async () => {
  const failing = ["POST /assets"];
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [], failing });
  const run = runner();
  const image = file("bytes", "hull.png", "image/png");

  await expect(run(upload(image, PROJECT), hooks().hooks)).rejects.toThrow();
  failing.length = 0;
  const result = await run(upload(image, PROJECT), hooks().hooks);

  expect(result.version).toBe(1);
  expect(calls.filter((c) => c.route === "PUT /blobs")).toHaveLength(1);
  expect(calls.filter((c) => c.route === "POST /assets")).toHaveLength(2);
});

test("das Anlegen trägt den Idempotency-Key des Uploads, bei jedem Versuch denselben", async () => {
  const failing = ["POST /assets"];
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [HULL], failing });
  const run = runner();
  const image = file("bytes", "hull.png", "image/png");

  await expect(run(upload(image, PROJECT, "vorgang-7"), hooks().hooks)).rejects.toThrow();
  failing.length = 0;
  await run(upload(image, PROJECT, "vorgang-7"), hooks().hooks);
  const version: UploadTarget = {
    kind: "version",
    asset: { id: HULL.id, name: "Hull", slug: "hull", projectSlug: "moon-base" },
  };
  await run(upload(image, version, "vorgang-8"), hooks().hooks);

  const keys = calls
    .filter((c) => c.route.startsWith("POST /assets"))
    .map((c) => [c.route.replace(HULL.id, "{id}"), c.headers.get("idempotency-key")]);
  expect(keys).toEqual([
    ["POST /assets", "vorgang-7"],
    ["POST /assets", "vorgang-7"],
    ["POST /assets/{id}/versions", "vorgang-8"],
  ]);
});

test("ein Protokollfehler beim Fortsetzen vergisst den Stand: der nächste Versuch beginnt von vorn", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  const served = globalThis.fetch;
  let broken = true;
  // Der Server bestätigt den letzten Abschnitt ohne Hash (die Antwort ging halb verloren).
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await served(input, init);
      if (!broken || res.headers.get("kiste-blob-sha256") === null) return res;
      const headers = new Headers(res.headers);
      headers.delete("kiste-blob-sha256");
      return new Response(null, { status: res.status, headers });
    }),
  );
  const run = runner();
  const big = file("0123456789abcdefghij", "big.bin");
  await expect(run(upload(big, PROJECT), hooks().hooks)).rejects.toThrow(KisteProtocolError);
  expect(localStorage.length).toBe(0);

  broken = false;
  await run(upload(big, PROJECT), hooks().hooks);
  expect(calls.filter((c) => c.route === "POST /uploads")).toHaveLength(2);
});

test("eine andere Datei mit demselben Namen setzt den Upload der ersten nicht fort", async () => {
  const calls = fakeServer({ loggedIn: true, projects: [MOON], assets: [] });
  const connection = interruptAfter(1);
  const run = runner();
  await expect(
    run(upload(file("AAAAAAAAAAAAAAAAAAAA", "big.bin"), PROJECT), hooks().hooks),
  ).rejects.toThrow(KisteNetworkError);
  connection.reconnect();

  // Gleicher Name, gleiche Größe, gleiche Änderungszeit, aber anderer Inhalt.
  const result = await run(upload(file("BBBBBBBBBBBBBBBBBBBB", "big.bin"), PROJECT), hooks().hooks);

  expect(calls.filter((c) => c.route === "POST /uploads")).toHaveLength(2);
  expect(result.version).toBe(1);
  expect(bodyOf(calls, "POST /assets")).toMatchObject({
    version: { files: [{ sha256: sha("BBBBBBBBBBBBBBBBBBBB") }] },
  });
});

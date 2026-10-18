// tus-Upload gegen einen gefälschten Server: Location und Offsets kommen vom Server und werden geprüft.
import { afterEach, expect, test, vi } from "vitest";
import { createKisteClient } from "./index.ts";

const HASH = "a".repeat(64);
const data = new Blob(["12345678"]);

type Patch = (offset: number) => Record<string, string>;

/** Antwortet auf POST mit `location`, auf PATCH mit `patch(offset)`, auf HEAD mit `head`. */
function fakeServer(patch: Patch, location = "/api/v1/uploads/u1", head = "0") {
  const calls: { method: string; url: string; auth: string | null }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    calls.push({ method, url: String(input), auth: headers.get("authorization") });
    // Schutz gegen Endlosschleifen: lieber rot als hängen.
    if (calls.length > 50) throw new Error("zu viele Anfragen");
    if (method === "POST") return new Response(null, { status: 201, headers: { location } });
    if (method === "HEAD") return new Response(null, { headers: { "upload-offset": head } });
    return new Response(null, {
      status: 204,
      headers: patch(Number(headers.get("upload-offset"))),
    });
  };
  const client = createKisteClient({ baseUrl: "http://nas:3000", token: "geheim", fetch });
  const upload = () => client.uploadBlob(data, { directLimit: 0, chunkSize: 4, retryDelayMs: 0 });
  return { calls, upload };
}

const honest: Patch = (offset) => {
  const next = Math.min(offset + 4, data.size);
  const headers: Record<string, string> = { "upload-offset": String(next) };
  if (next === data.size) headers["kiste-blob-sha256"] = HASH;
  return headers;
};

test("Upload mit absoluter Location auf dem eigenen Server", async () => {
  const { calls, upload } = fakeServer(honest, "http://nas:3000/api/v1/uploads/u1");
  await expect(upload()).resolves.toEqual({
    sha256: HASH,
    size: 8,
    mime: "application/octet-stream",
  });
  expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
    "POST http://nas:3000/api/v1/uploads",
    "PATCH http://nas:3000/api/v1/uploads/u1",
    "PATCH http://nas:3000/api/v1/uploads/u1",
  ]);
});

test.each([
  "https://evil.example/api/v1/uploads/u1",
  "//evil.example/api/v1/uploads/u1",
  "http://nas:3001/api/v1/uploads/u1",
  "/other/uploads/u1",
  "/api/v1evil/u1",
])("fremde Location %s bekommt kein Token", async (location) => {
  const { calls, upload } = fakeServer(honest, location);
  await expect(upload()).rejects.toThrow(/Location/);
  expect(calls).toHaveLength(1);
});

test.each([
  ["fehlt", {}],
  ["keine Zahl", { "upload-offset": "abc" }],
  ["negativ", { "upload-offset": "-4" }],
  ["Bruch", { "upload-offset": "4.5" }],
  ["hinter dem Ende", { "upload-offset": "9" }],
])("ungültiger Offset (%s) bricht ab", async (_, headers) => {
  const { upload } = fakeServer(() => headers, undefined, "0");
  await expect(upload()).rejects.toThrow(/Offset/);
});

test("Offset ohne Fortschritt bricht nach wenigen Versuchen ab", async () => {
  const { calls, upload } = fakeServer((offset) => ({ "upload-offset": String(offset) }));
  await expect(upload()).rejects.toThrow(/Fortschritt/);
  expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(4);
});

test("Hash aus einem Zwischenstand zählt nicht", async () => {
  const { upload } = fakeServer((offset) => ({
    "upload-offset": String(offset + 4),
    ...(offset === 0 ? { "kiste-blob-sha256": HASH } : {}),
  }));
  await expect(upload()).rejects.toThrow(/kein Hash/);
});

// Fortsetzen, Fortschritt, Abbrechen: ein tus-Server im Speicher, der Abschnitte wirklich anhängt.

afterEach(() => vi.useRealTimers());

const bytes = new Blob(["0123456789abcdef"]); // 16 Byte, bei chunkSize 4 vier Abschnitte
const bytesSha = "b".repeat(64);
const tusOptions = { directLimit: 0, chunkSize: 4, retryDelayMs: 0 };

/**
 * tus-Server im Speicher. `onRequest(n)` läuft vor der n-ten Anfrage und kann `down` setzen: Dann scheitert
 * jede Anfrage wie bei abgerissener Verbindung. `onPatch(n)` läuft nach dem n-ten angenommenen Abschnitt.
 */
function memoryTus() {
  const uploads = new Map<string, { offset: number; length: number }>();
  const calls: { method: string; path: string; url: string; offset?: string }[] = [];
  const state = {
    down: false,
    onRequest: (_n: number) => {},
    onPatch: (_n: number) => {},
    patches: 0,
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (init?.signal?.aborted) throw init.signal.reason; // wie fetch: abgebrochen heißt nicht gesendet
    const method = init?.method ?? "GET";
    const url = String(input);
    const path = url.replace("http://nas:3000/api/v1", "");
    const headers = new Headers(init?.headers);
    calls.push({ method, path, url, offset: headers.get("upload-offset") ?? undefined });
    state.onRequest(calls.length);
    if (state.down) throw new TypeError("fetch failed");
    if (path === "/uploads" && method === "POST") {
      const id = `u${uploads.size + 1}`;
      uploads.set(id, { offset: 0, length: Number(headers.get("upload-length")) });
      return new Response(null, { status: 201, headers: { location: `/api/v1/uploads/${id}` } });
    }
    const upload = uploads.get(path.split("/").pop() ?? "");
    if (!upload) return Response.json({ error: { code: "not_found" } }, { status: 404 });
    if (method === "HEAD") {
      const headers = {
        "upload-offset": String(upload.offset),
        "upload-length": String(upload.length),
      };
      return new Response(null, { headers });
    }
    if (method === "DELETE") {
      uploads.delete(path.split("/").pop() ?? "");
      return new Response(null, { status: 204 });
    }
    if (Number(headers.get("upload-offset")) !== upload.offset)
      return new Response(null, { status: 409 });
    upload.offset += init?.body instanceof Blob ? init.body.size : 0;
    state.onPatch(++state.patches);
    const done = upload.offset === upload.length;
    return new Response(null, {
      status: 204,
      headers: {
        "upload-offset": String(upload.offset),
        ...(done ? { "kiste-blob-sha256": bytesSha } : {}),
      },
    });
  };
  const client = createKisteClient({ baseUrl: "http://nas:3000", token: "geheim", fetch });
  return { client, calls, uploads, state, fetchWith: fetch };
}
const summary = (calls: { method: string; path: string; offset?: string }[]) =>
  calls.map((c) => [c.method, c.path, c.offset].filter(Boolean).join(" "));

test("onProgress meldet bei tus jeden bestätigten Abschnitt, bei PUT Anfang und Ende", async () => {
  const { client } = memoryTus();
  const steps: number[] = [];
  await client.uploadBlob(bytes, {
    ...tusOptions,
    onProgress: (sent, total) => steps.push(sent, total),
  });
  expect(steps).toEqual([0, 16, 4, 16, 8, 16, 12, 16, 16, 16]);

  const direct: number[] = [];
  const put = createKisteClient({
    baseUrl: "http://nas:3000",
    fetch: async () => Response.json({ sha256: bytesSha, size: 16, mime: "text/plain" }),
  });
  await put.uploadBlob(bytes, { onProgress: (sent, total) => direct.push(sent, total) });
  expect(direct).toEqual([0, 16, 16, 16]);
});

test("Abbruch beendet den Upload ohne Wiederholen und ohne HEAD", async () => {
  const { client, calls, state } = memoryTus();
  const controller = new AbortController();
  state.onPatch = (n) => {
    if (n === 2) controller.abort();
  };
  await expect(
    client.uploadBlob(bytes, { ...tusOptions, signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(calls.map((c) => c.method)).toEqual(["POST", "PATCH", "PATCH"]);
});

test("Abbruch beendet auch das Warten vor einem Wiederholen", async () => {
  vi.useFakeTimers();
  const { client, calls, state } = memoryTus();
  state.onRequest = (n) => {
    state.down = n >= 2; // schon der erste Abschnitt scheitert
  };
  const controller = new AbortController();
  const upload = client.uploadBlob(bytes, {
    ...tusOptions,
    retryDelayMs: 60_000,
    signal: controller.signal,
  });
  const aborted = expect(upload).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(1000); // mitten in der Wartezeit
  controller.abort();
  await aborted;
  expect(calls.map((c) => c.method)).toEqual(["POST", "PATCH"]);
});

test("nach Verbindungsfehlern wartet der Client 1 s, 2 s, 4 s und setzt per HEAD-Offset fort", async () => {
  vi.useFakeTimers();
  const { client, calls, state } = memoryTus();
  const start = Date.now();
  const times: number[] = [];
  // Die Anfragen 4 bis 6 (der dritte Abschnitt und zwei HEAD) scheitern, die siebte geht durch.
  state.onRequest = (n) => {
    times.push(Date.now() - start);
    state.down = n >= 4 && n <= 6;
  };
  const upload = client.uploadBlob(bytes, { directLimit: 0, chunkSize: 4 });
  const done = expect(upload).resolves.toMatchObject({ sha256: bytesSha });
  await vi.advanceTimersByTimeAsync(10_000);
  await done;
  expect(times).toEqual([0, 0, 0, 0, 1000, 3000, 7000, 7000, 7000]);
  // Nach dem Ausfall geht es bei Offset 8 weiter, nicht von vorn.
  expect(summary(calls)).toEqual([
    "POST /uploads",
    "PATCH /uploads/u1 0",
    "PATCH /uploads/u1 4",
    "PATCH /uploads/u1 8", // scheitert
    "HEAD /uploads/u1", // scheitert
    "HEAD /uploads/u1", // scheitert
    "HEAD /uploads/u1",
    "PATCH /uploads/u1 8",
    "PATCH /uploads/u1 12",
  ]);
});

test("502, 503 und 504 eines Proxys beim Neustart des Servers werden wiederholt, andere Fehler nicht", async () => {
  const { fetchWith } = memoryTus();
  /** Client, dessen PATCH-Anfragen der Reihe nach mit `statuses` scheitern, danach durchgehen. */
  const clientFailingWith = (...statuses: number[]) =>
    createKisteClient({
      baseUrl: "http://nas:3000",
      fetch: async (input, init) => {
        const status = init?.method === "PATCH" ? statuses.shift() : undefined;
        return status
          ? new Response("<html>Bad Gateway</html>", { status })
          : fetchWith(input, init);
      },
    });

  await expect(
    clientFailingWith(503, 502, 504).uploadBlob(bytes, tusOptions),
  ).resolves.toMatchObject({
    sha256: bytesSha,
  });
  // Ein 500 oder 409 bleibt ein Fehler, den der Aufrufer sieht, und wird nicht wiederholt.
  for (const status of [500, 409]) {
    await expect(clientFailingWith(status).uploadBlob(bytes, tusOptions)).rejects.toMatchObject({
      status,
    });
  }
});

test("ein Aufruf mit uploadUrl setzt nach langem Ausfall fort statt neu zu beginnen", async () => {
  const { client, calls, state } = memoryTus();
  let url = "";
  state.onPatch = (n) => {
    if (n === 2) state.down = true;
  };
  await expect(
    client.uploadBlob(bytes, { ...tusOptions, onUploadUrl: (u) => (url = u) }),
  ).rejects.toThrow(TypeError);
  expect(url).toBe("/uploads/u1");
  const before = calls.length;

  state.down = false;
  const steps: number[] = [];
  const blob = await client.uploadBlob(bytes, {
    ...tusOptions,
    uploadUrl: url,
    onProgress: (sent) => steps.push(sent),
  });
  expect(blob).toEqual({ sha256: bytesSha, size: 16, mime: "application/octet-stream" });
  // Weder ein neuer Upload noch Byte 0 bis 8 noch einmal: nur HEAD und die letzten zwei Abschnitte.
  expect(summary(calls.slice(before))).toEqual([
    "HEAD /uploads/u1",
    "PATCH /uploads/u1 8",
    "PATCH /uploads/u1 12",
  ]);
  expect(steps).toEqual([0, 8, 12, 16]);
});

test("eine abgelaufene uploadUrl beginnt einen neuen Upload und meldet dessen Adresse", async () => {
  const { client, calls } = memoryTus();
  const urls: string[] = [];
  const blob = await client.uploadBlob(bytes, {
    ...tusOptions,
    uploadUrl: "/uploads/gone",
    onUploadUrl: (u) => urls.push(u),
  });
  expect(blob.sha256).toBe(bytesSha);
  expect(summary(calls).slice(0, 3)).toEqual([
    "HEAD /uploads/gone",
    "POST /uploads",
    "PATCH /uploads/u1 0",
  ]);
  expect(urls).toEqual(["/uploads/u1"]);
});

test("eine uploadUrl mit anderer Länge gehört nicht zu dieser Datei: neuer Upload", async () => {
  const { client, calls, state } = memoryTus();
  state.onPatch = () => {
    state.down = true;
  };
  let url = "";
  await expect(
    client.uploadBlob(bytes, { ...tusOptions, onUploadUrl: (u) => (url = u) }),
  ).rejects.toThrow();
  state.down = false;
  state.onPatch = () => {};
  calls.length = 0;

  // u1 ist ein Upload für 16 Byte; diese Datei hat 8.
  await client.uploadBlob(new Blob(["12345678"]), { ...tusOptions, uploadUrl: url });
  expect(summary(calls).slice(0, 3)).toEqual([
    "HEAD /uploads/u1",
    "POST /uploads",
    "PATCH /uploads/u2 0",
  ]);
});

test.each(["/../../evil", "https://evil.example/api/v1/uploads/u1", "//evil.example/uploads/u1"])(
  "uploadUrl %s führt nie aus der API heraus",
  async (uploadUrl) => {
    const { client, calls } = memoryTus();
    await client.uploadBlob(bytes, { ...tusOptions, uploadUrl });
    // Alle Anfragen gehen mit dem Token an den eigenen Server und unter /api/v1, nie zu evil.example.
    expect(calls.every((c) => c.url.startsWith("http://nas:3000/api/v1/"))).toBe(true);
    expect(calls.some((c) => c.method === "POST" && c.path === "/uploads")).toBe(true);
  },
);

test("cancelUpload verwirft den Upload auf dem Server; ein unbekannter ist kein Fehler", async () => {
  const { client, uploads, state } = memoryTus();
  let url = "";
  state.onPatch = () => {
    state.down = true;
  };
  await expect(
    client.uploadBlob(bytes, { ...tusOptions, onUploadUrl: (u) => (url = u) }),
  ).rejects.toThrow();
  state.down = false;
  expect(uploads.has("u1")).toBe(true);
  await client.cancelUpload(url);
  expect(uploads.has("u1")).toBe(false);
  await expect(client.cancelUpload(url)).resolves.toBeUndefined();
});

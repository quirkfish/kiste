// tus-Upload gegen einen gefälschten Server: Location und Offsets kommen vom Server und werden geprüft.
import { afterEach, expect, test, vi } from "vitest";
import {
  createKisteClient,
  isTransient,
  KisteApiError,
  KisteNetworkError,
  KisteProtocolError,
  unwrap,
} from "./index.ts";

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
  return { calls, upload, client };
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
  ).rejects.toThrow(KisteNetworkError);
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

// Fehlerarten, Wiederholungsbudget und Idempotency-Key (ADR 0011).

test("Fehlerarten: ohne Antwort Netzwerk, unpassende Antwort Protokoll, Fehlerstatus HTTP", async () => {
  const lost = new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
  const offline = createKisteClient({
    baseUrl: "http://nas:3000",
    fetch: async () => {
      throw lost;
    },
  });
  const network = await offline.uploadBlob(bytes, { retries: 0 }).catch((err: unknown) => err);
  expect(network).toBeInstanceOf(KisteNetworkError);
  expect(network).toMatchObject({ kind: "network", cause: lost });

  const { upload } = fakeServer(() => ({ "upload-offset": "abc" }));
  await expect(upload()).rejects.toMatchObject({ kind: "protocol", name: "KisteProtocolError" });
  const foreign = fakeServer(honest, "https://evil.example/u");
  const refusedLocation = await foreign.upload().catch((err: unknown) => err);
  expect(refusedLocation).toBeInstanceOf(KisteProtocolError);
  // Eine fremde Location kommt bei jedem Versuch wieder: kein Wiederholen, kein Fortsetzen, nur ein tus-Upload.
  expect(isTransient(refusedLocation)).toBe(false);
  expect(foreign.calls.map((c) => c.method)).toEqual(["POST"]);
  expect(isTransient(new KisteProtocolError("HTML eines Proxys"))).toBe(true);

  const html = createKisteClient({
    baseUrl: "http://nas:3000",
    fetch: async () => new Response("<html>Login</html>", { status: 200 }),
  });
  await expect(html.uploadBlob(bytes, { retryDelayMs: 0 })).rejects.toBeInstanceOf(
    KisteProtocolError,
  );
  await expect(
    html.createDownloadUrl({ assetId: "a", version: 1, path: "x" }),
  ).rejects.toBeInstanceOf(KisteProtocolError);

  const refused = createKisteClient({
    baseUrl: "http://nas:3000",
    fetch: async () =>
      Response.json({ error: { code: "too_large", message: "zu groß" } }, { status: 413 }),
  });
  await expect(refused.uploadBlob(bytes)).rejects.toMatchObject({
    kind: "http",
    status: 413,
    code: "too_large",
  });
  await expect(refused.uploadBlob(bytes)).rejects.toBeInstanceOf(KisteApiError);
});

test("KisteApiError übernimmt `error.details` der Antwort; ohne das Feld ist es undefined", async () => {
  const details = { reason: "Zu dunkel", by: null, at: "2026-10-21T10:00:00.000Z" };
  const answering = (body: unknown) =>
    createKisteClient({
      baseUrl: "http://nas:3000",
      fetch: async () => Response.json(body, { status: 409 }),
    });
  const status = (client: ReturnType<typeof createKisteClient>) =>
    client.api
      .POST("/assets/{id}/versions/{n}/status", {
        params: { path: { id: "a1", n: 2 } },
        body: { status: "rejected", reason: "Falsche Farbe" },
      })
      .then(unwrap)
      .catch((err: unknown) => err);

  const withDetails = await status(
    answering({ error: { code: "already_rejected", message: "schon verworfen", details } }),
  );
  expect(withDetails).toBeInstanceOf(KisteApiError);
  expect(withDetails).toMatchObject({ status: 409, code: "already_rejected", details });

  const without = await status(answering({ error: { code: "conflict", message: "Konflikt" } }));
  expect(without).toMatchObject({ status: 409, code: "conflict" });
  expect((without as KisteApiError).details).toBeUndefined();
  // Auch ohne Fehlerobjekt (HTML eines Proxys o. Ä.) kein Absturz.
  expect(new KisteApiError(502, "Bad Gateway").details).toBeUndefined();
});

test("das Wiederholungsbudget ist einstellbar; die Wartezeit wächst bis höchstens 30 s", async () => {
  // Standard: 1 + 3 Versuche je Abschnitt (siehe „Offset ohne Fortschritt“); mit `retries: 1` nur 1 + 1.
  const { calls, client } = fakeServer((offset) => ({ "upload-offset": String(offset) }));
  await expect(
    client.uploadBlob(data, { directLimit: 0, chunkSize: 4, retryDelayMs: 0, retries: 1 }),
  ).rejects.toThrow(/Fortschritt/);
  expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(2);

  vi.useFakeTimers();
  const { client: tus, state } = memoryTus();
  const start = Date.now();
  const times: number[] = [];
  // Die ersten sieben Anfragen nach dem ersten Abschnitt scheitern: Wartezeiten 1, 2, 4, 8, 16, 30, 30 s.
  state.onRequest = (n) => {
    times.push(Date.now() - start);
    state.down = n >= 3 && n <= 9;
  };
  const done = expect(
    tus.uploadBlob(bytes, { directLimit: 0, chunkSize: 4, retries: 7 }),
  ).resolves.toMatchObject({
    sha256: bytesSha,
  });
  await vi.advanceTimersByTimeAsync(200_000);
  await done;
  const waits = times.slice(3, 10).map((t, i) => t - (times[i + 2] ?? 0));
  expect(waits).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
});

test("PUT /blobs wird nach einem Verbindungsfehler wiederholt", async () => {
  let attempts = 0;
  const client = createKisteClient({
    baseUrl: "http://nas:3000",
    fetch: async () => {
      if (++attempts < 3) throw new TypeError("fetch failed");
      return Response.json({ sha256: bytesSha, size: 16, mime: "text/plain" });
    },
  });
  await expect(client.uploadBlob(bytes, { retryDelayMs: 0 })).resolves.toMatchObject({
    sha256: bytesSha,
  });
  expect(attempts).toBe(3);
});

test("uploadVersion: Idempotency-Key beim Anlegen; nach verlorener Antwort derselbe Schlüssel", async () => {
  const keys: (string | null)[] = [];
  let posts = 0;
  const client = createKisteClient({
    baseUrl: "http://nas:3000",
    token: "geheim",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      if (request.method === "PUT")
        return Response.json({ sha256: bytesSha, size: 16, mime: "text/plain" });
      keys.push(request.headers.get("idempotency-key"));
      // Der Server legt beim ersten Mal an, die Antwort geht unterwegs verloren.
      if (++posts === 1) throw new TypeError("fetch failed");
      return Response.json({ id: "v1", number: 1 }, { status: 201 });
    },
  });
  const version = await client.uploadVersion(
    "a1",
    [{ path: "a.txt", data: bytes }],
    {},
    { retryDelayMs: 0 },
  );
  expect(version).toMatchObject({ id: "v1", number: 1 });
  expect(keys).toHaveLength(2);
  expect(keys[0]).toMatch(/^[0-9a-f]{32}$/);
  expect(keys[1]).toBe(keys[0]);

  // Ein eigener Schlüssel gilt über Aufrufe hinweg; ein neuer Aufruf ohne bekommt einen neuen.
  posts = 1;
  keys.length = 0;
  await client.uploadVersion(
    "a1",
    [{ path: "a.txt", data: bytes }],
    {},
    { idempotencyKey: "mein-vorgang" },
  );
  await client.uploadVersion("a1", [{ path: "a.txt", data: bytes }]);
  expect(keys[0]).toBe("mein-vorgang");
  expect(keys[1]).not.toBe("mein-vorgang");
});

test("createUploadIntent: Idempotency-Key, Wiederholen solange die erste Anfrage noch läuft", async () => {
  const keys: (string | null)[] = [];
  const client = createKisteClient({
    baseUrl: "http://nas:3000",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      keys.push(request.headers.get("idempotency-key"));
      return keys.length === 1
        ? Response.json(
            { error: { code: "idempotency_in_progress", message: "läuft noch" } },
            { status: 409 },
          )
        : Response.json(
            {
              id: "i1",
              url: "http://nas:3000/x?sig=s",
              method: "PUT",
              expiresAt: "2026-10-19T12:00:00Z",
            },
            { status: 201 },
          );
    },
  });
  const intent = await client.createUploadIntent(
    { target: { kind: "version", assetId: "a1" }, path: "a.png" },
    { idempotencyKey: "k1", retryDelayMs: 0 },
  );
  expect(intent.id).toBe("i1");
  expect(keys).toEqual(["k1", "k1"]);
});

// Optionen je Datei: Jede Datei einer Version hat ihren eigenen tus-Upload, ihren Fortschritt und ihren Stand zum Fortsetzen.

/** tus-Server im Speicher, dazu die Antwort auf das Anlegen (die der generierte Client als `Request` schickt). */
function memoryTusWithCreate(create: (request: Request) => Response | Promise<Response>) {
  const tus = memoryTus();
  const requests: { method: string; path: string; key: string | null; body: unknown }[] = [];
  const client = createKisteClient({
    baseUrl: "http://nas:3000",
    fetch: async (input, init) => {
      if (!(input instanceof Request)) return tus.fetchWith(input, init);
      const body: unknown = input.body ? await input.clone().json() : undefined;
      requests.push({
        method: input.method,
        path: new URL(input.url).pathname,
        key: input.headers.get("idempotency-key"),
        body,
      });
      return create(input);
    },
  });
  return { ...tus, client, requests };
}

test("uploadVersion: Fortschritt, tus-Adresse und Fortsetzen gelten je Datei, nicht für alle", async () => {
  const { client, calls, requests } = memoryTusWithCreate(() =>
    Response.json({ id: "v1", number: 2 }, { status: 201 }),
  );
  const progress: Record<string, number[]> = { hull: [], texture: [] };
  const urls: Record<string, string[]> = { hull: [], texture: [] };
  const version = await client.uploadVersion(
    "a1",
    [
      {
        path: "hull.glb",
        data: bytes,
        // Der Stand eines früheren Versuchs gehört zu dieser Datei und nur zu ihr.
        upload: {
          uploadUrl: "/uploads/gone",
          onProgress: (sent) => progress.hull?.push(sent),
          onUploadUrl: (url) => urls.hull?.push(url),
        },
      },
      {
        path: "texture.png",
        data: bytes,
        upload: {
          onProgress: (sent) => progress.texture?.push(sent),
          onUploadUrl: (url) => urls.texture?.push(url),
        },
      },
    ],
    { note: "zwei Dateien" },
    tusOptions,
  );
  expect(version).toMatchObject({ number: 2 });
  expect(progress).toEqual({ hull: [0, 0, 4, 8, 12, 16], texture: [0, 4, 8, 12, 16] });
  expect(urls).toEqual({ hull: ["/uploads/u1"], texture: ["/uploads/u2"] });
  // Die zweite Datei fragt nicht nach dem Stand der ersten (`HEAD /uploads/gone`), sie beginnt einen eigenen Upload.
  expect(summary(calls).filter((c) => !c.startsWith("PATCH"))).toEqual([
    "HEAD /uploads/gone",
    "POST /uploads",
    "POST /uploads",
  ]);
  expect(requests).toMatchObject([
    {
      method: "POST",
      path: "/api/v1/assets/a1/versions",
      body: {
        note: "zwei Dateien",
        files: [
          { path: "hull.glb", sha256: bytesSha, role: "main" },
          { path: "texture.png", sha256: bytesSha, role: "extra" },
        ],
      },
    },
  ]);
});

test("uploadVersion: gemeinsame Optionen (Abbruch, Abschnittsgröße) gelten für jede Datei", async () => {
  const created = () => Response.json({ id: "v1", number: 1 }, { status: 201 });
  const files = [
    { path: "a.bin", data: bytes },
    { path: "b.bin", data: bytes },
  ];
  const { client, calls } = memoryTusWithCreate(created);
  await client.uploadVersion("a1", files, {}, { ...tusOptions, chunkSize: 8 });
  // chunkSize 8: zwei Abschnitte je Datei.
  expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(4);

  const controller = new AbortController();
  const abortable = memoryTusWithCreate(created);
  abortable.state.onPatch = () => controller.abort();
  await expect(
    abortable.client.uploadVersion("a1", files, {}, { ...tusOptions, signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  // Nach dem Abbruch beginnt keine zweite Datei und wird nichts angelegt.
  expect(abortable.calls.filter((c) => c.method === "POST")).toHaveLength(1);
  expect(abortable.requests).toEqual([]);
});

test("uploadAsset: ein Aufruf mit Idempotency-Key legt Asset und erste Version an; nach verlorener Antwort derselbe Schlüssel", async () => {
  let posts = 0;
  const { client, requests } = memoryTusWithCreate(() => {
    // Der Server legt beim ersten Mal an, die Antwort geht unterwegs verloren.
    if (++posts === 1) throw new TypeError("fetch failed");
    return Response.json({ id: "a9", ref: "space/anker", currentVersion: 1 }, { status: 201 });
  });
  const asset = await client.uploadAsset(
    { project: "space", name: "Anker" },
    [{ path: "anker.glb", data: bytes }],
    { note: "erste", renditions: [{ kind: "preview-glb", sha256: "c".repeat(64) }] },
    tusOptions,
  );
  expect(asset).toMatchObject({ id: "a9", ref: "space/anker" });
  expect(requests).toHaveLength(2);
  expect(requests[0]?.key).toMatch(/^[0-9a-f]{32}$/);
  expect(requests[1]?.key).toBe(requests[0]?.key);
  expect(requests[1]).toMatchObject({
    method: "POST",
    path: "/api/v1/assets",
    body: {
      project: "space",
      name: "Anker",
      version: {
        note: "erste",
        files: [{ path: "anker.glb", sha256: bytesSha, role: "main" }],
        renditions: [{ kind: "preview-glb", sha256: "c".repeat(64) }],
      },
    },
  });
  expect(requests[1]?.body).toEqual(requests[0]?.body);
});

test("createProject: Idempotency-Key, nach verlorener Antwort derselbe Schlüssel; slug_taken als KisteApiError mit details", async () => {
  const seen: { key: string | null; path: string; body: unknown }[] = [];
  let reply: () => Response;
  const client = createKisteClient({
    baseUrl: "http://nas:3000",
    token: "kiste_x",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      seen.push({
        key: request.headers.get("idempotency-key"),
        path: new URL(request.url).pathname,
        body: await request.json(),
      });
      return reply();
    },
  });
  // Der Server legt beim ersten Mal an, die Antwort geht unterwegs verloren; die Wiederholung bekommt sie.
  reply = () => {
    reply = () => Response.json({ id: "p1", slug: "moon" }, { status: 201 });
    throw new TypeError("fetch failed");
  };
  const project = await client.createProject(
    { name: "Moon", description: "Mond" },
    { retryDelayMs: 0 },
  );
  expect(project).toMatchObject({ id: "p1", slug: "moon" });
  expect(seen).toHaveLength(2);
  expect(seen[0]?.key).toMatch(/^[0-9a-f]{32}$/);
  expect(seen[1]).toEqual({
    key: seen[0]?.key,
    path: "/api/v1/projects",
    body: { name: "Moon", description: "Mond" },
  });

  // 409 `slug_taken` wird nicht wiederholt; `details` nennt das vorhandene Projekt.
  reply = () =>
    Response.json(
      {
        error: {
          code: "slug_taken",
          message: "Slug vergeben",
          details: { project: { id: "p1", slug: "moon", name: "Moon" } },
        },
      },
      { status: 409 },
    );
  const err = await client
    .createProject({ name: "Moon" }, { idempotencyKey: "mein-vorgang", retryDelayMs: 0 })
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(KisteApiError);
  expect(err).toMatchObject({
    status: 409,
    code: "slug_taken",
    details: { project: { id: "p1", slug: "moon", name: "Moon" } },
  });
  expect(seen).toHaveLength(3);
  expect(seen[2]?.key).toBe("mein-vorgang");
});

test("uploadCandidates: je Eintrag eine Datei mit eigener Herkunft, ein Aufruf mit Idempotency-Key; nach verlorener Antwort derselbe Schlüssel", async () => {
  let posts = 0;
  const { client, requests } = memoryTusWithCreate(() => {
    // Der Server legt beim ersten Mal an, die Antwort geht unterwegs verloren.
    if (++posts === 1) throw new TypeError("fetch failed");
    return Response.json(
      {
        items: [
          { id: "c1", number: 1 },
          { id: "c2", number: 2 },
        ],
      },
      { status: 201 },
    );
  });
  const candidates = await client.uploadCandidates(
    "s1",
    [
      { files: [{ path: "a.png", data: bytes }], details: { provenance: { seed: 1 } } },
      { files: [{ path: "b.png", data: bytes }] },
    ],
    { ...tusOptions, idempotencyKey: "lauf-1-1" },
  );
  expect(candidates.map((c) => c.number)).toEqual([1, 2]);
  expect(requests).toHaveLength(2);
  expect(requests.map((r) => r.key)).toEqual(["lauf-1-1", "lauf-1-1"]);
  expect(requests[1]).toMatchObject({
    method: "POST",
    path: "/api/v1/candidate-sets/s1/candidates",
    body: {
      candidates: [
        { provenance: { seed: 1 }, files: [{ path: "a.png", sha256: bytesSha, role: "main" }] },
        { files: [{ path: "b.png", sha256: bytesSha, role: "main" }] },
      ],
    },
  });
  expect(requests[1]?.body).toEqual(requests[0]?.body);
  // Ohne eigenen Schlüssel bekommt jeder Aufruf einen neuen.
  await client.uploadCandidates("s1", [{ files: [{ path: "a.png", data: bytes }] }], tusOptions);
  expect(requests[2]?.key).toMatch(/^[0-9a-f]{32}$/);
});

test("promoteCandidates: Idempotency-Key, Wiederholen solange die erste Anfrage noch läuft", async () => {
  const seen: { key: string | null; path: string; body: unknown }[] = [];
  const client = createKisteClient({
    baseUrl: "http://nas:3000",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      seen.push({
        key: request.headers.get("idempotency-key"),
        path: new URL(request.url).pathname,
        body: await request.json(),
      });
      return seen.length === 1
        ? Response.json(
            { error: { code: "idempotency_in_progress", message: "läuft noch" } },
            { status: 409 },
          )
        : Response.json({ asset: { id: "a1" }, versions: [{ number: 1 }] }, { status: 201 });
    },
  });
  const result = await client.promoteCandidates(
    "s1",
    { ids: ["c1", "c2"], target: { kind: "new-asset", name: "Anker" } },
    { idempotencyKey: "k1", retryDelayMs: 0 },
  );
  expect(result.versions).toEqual([{ number: 1 }]);
  expect(seen.map((s) => s.key)).toEqual(["k1", "k1"]);
  expect(seen[1]).toEqual({
    key: "k1",
    path: "/api/v1/candidate-sets/s1/promote",
    body: { ids: ["c1", "c2"], target: { kind: "new-asset", name: "Anker" } },
  });
});

test("setFavorite und decideSet: PUT mit Idempotency-Key, nach verlorener Antwort derselbe Schlüssel", async () => {
  const seen: { method: string; key: string | null; path: string; body: unknown }[] = [];
  const client = createKisteClient({
    baseUrl: "http://nas:3000",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      seen.push({
        method: request.method,
        key: request.headers.get("idempotency-key"),
        path: new URL(request.url).pathname,
        body: await request.json(),
      });
      // Beim ersten Mal geht die Antwort unterwegs verloren.
      if (seen.length === 1) throw new TypeError("fetch failed");
      return Response.json({ id: "s1", favorite: 2, pick: 2 }, { status: 200 });
    },
  });
  const set = await client.setFavorite("s1", 2, { retryDelayMs: 0 });
  expect(set).toMatchObject({ favorite: 2, pick: 2 });
  expect(seen).toHaveLength(2);
  expect(seen[0]?.key).toMatch(/^[0-9a-f]{32}$/);
  expect(seen[1]).toEqual({
    method: "PUT",
    key: seen[0]?.key,
    path: "/api/v1/candidate-sets/s1/favorite",
    body: { number: 2 },
  });

  await client.decideSet(
    "s1",
    { kind: "none", reasons: ["style"], note: "" },
    { idempotencyKey: "k2" },
  );
  expect(seen[2]).toEqual({
    method: "PUT",
    key: "k2",
    path: "/api/v1/candidate-sets/s1/decision",
    body: { kind: "none", reasons: ["style"], note: "" },
  });
});

test("setBuilt: PUT mit Idempotency-Key, nach verlorener Antwort derselbe Schlüssel", async () => {
  const seen: { method: string; key: string | null; path: string; body: unknown }[] = [];
  const client = createKisteClient({
    baseUrl: "http://nas:3000",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      seen.push({
        method: request.method,
        key: request.headers.get("idempotency-key"),
        path: new URL(request.url).pathname,
        body: await request.json(),
      });
      // Beim ersten Mal geht die Antwort unterwegs verloren.
      if (seen.length === 1) throw new TypeError("fetch failed");
      return Response.json(
        { set: { id: "s1", raw: true }, number: 2, version: 4, isPick: false },
        { status: 200 },
      );
    },
  });
  const built = await client.setBuilt(
    "s1",
    { number: 2, asset: "zwerge/durst", version: 4 },
    { retryDelayMs: 0 },
  );
  expect(built).toMatchObject({ set: { id: "s1" }, number: 2, version: 4, isPick: false });
  expect(seen).toHaveLength(2);
  expect(seen[0]?.key).toMatch(/^[0-9a-f]{32}$/);
  expect(seen[1]).toEqual({
    method: "PUT",
    key: seen[0]?.key,
    path: "/api/v1/candidate-sets/s1/built",
    body: { number: 2, asset: "zwerge/durst", version: 4 },
  });

  // Ohne asset und version nur die Nummer; ein eigener Schlüssel geht unverändert mit.
  await client.setBuilt("s1", { number: 3 }, { idempotencyKey: "k3" });
  expect(seen[2]).toEqual({
    method: "PUT",
    key: "k3",
    path: "/api/v1/candidate-sets/s1/built",
    body: { number: 3 },
  });
});

test("createCandidateSet: Idempotency-Key, nach verlorener Antwort derselbe Schlüssel; Projekt ID oder Slug im Pfad", async () => {
  const seen: { key: string | null; path: string; body: unknown }[] = [];
  const client = createKisteClient({
    baseUrl: "http://nas:3000",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      seen.push({
        key: request.headers.get("idempotency-key"),
        path: new URL(request.url).pathname,
        body: await request.json(),
      });
      // Der Server legt beim ersten Mal an, die Antwort geht unterwegs verloren.
      if (seen.length === 1) throw new TypeError("fetch failed");
      return Response.json({ id: "s1", ref: "space/lauf" }, { status: 201 });
    },
  });
  const set = await client.createCandidateSet(
    "space",
    { name: "Lauf", provenance: { tool: "comfyui" } },
    { retryDelayMs: 0 },
  );
  expect(set).toMatchObject({ id: "s1", ref: "space/lauf" });
  expect(seen).toHaveLength(2);
  expect(seen[0]?.key).toMatch(/^[0-9a-f]{32}$/);
  expect(seen[1]?.key).toBe(seen[0]?.key);
  expect(seen[1]).toMatchObject({
    path: "/api/v1/projects/space/candidate-sets",
    body: { name: "Lauf", provenance: { tool: "comfyui" } },
  });

  // Ein eigener Schlüssel gilt über Aufrufe hinweg; ein neuer Aufruf ohne bekommt einen neuen.
  await client.createCandidateSet("space", { name: "Lauf" }, { idempotencyKey: "mein-vorgang" });
  await client.createCandidateSet("space", { name: "Lauf" });
  expect(seen[2]?.key).toBe("mein-vorgang");
  expect(seen[3]?.key).not.toBe("mein-vorgang");
});

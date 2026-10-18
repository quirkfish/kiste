// tus-Upload gegen einen gefälschten Server: Location und Offsets kommen vom Server und werden geprüft.
import { expect, test } from "vitest";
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
  const upload = () => client.uploadBlob(data, { directLimit: 0, chunkSize: 4 });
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

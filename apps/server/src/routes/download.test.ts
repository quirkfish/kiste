import { schema } from "@kiste/core/db";
import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import { IMMUTABLE_CACHE, serveBlob } from "../download.ts";
import { TEST_TOKEN, testApp } from "../testing.ts";

const auth = { Authorization: `Bearer ${TEST_TOKEN}` };

async function setup() {
  const t = testApp();
  const get = (path: string, headers: Record<string, string> = {}, method = "GET") =>
    t.app.request(`/api/v1${path}`, { method, headers: { ...auth, ...headers } });
  return { ...t, get };
}

describe("GET /blobs/{sha256}", () => {
  test("ganze Datei mit ETag und unveränderlichem Caching", async () => {
    const { upload, get } = await setup();
    const sha = await upload("0123456789", "text/plain");
    const res = await get(`/blobs/${sha}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("0123456789");
    expect(res.headers.get("etag")).toBe(`"${sha}"`);
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe("10");
  });

  test("Range-Requests liefern 206 mit den richtigen Bytes", async () => {
    const { upload, get } = await setup();
    const sha = await upload("0123456789");

    const part = await get(`/blobs/${sha}`, { Range: "bytes=2-5" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(part.headers.get("content-length")).toBe("4");
    expect(await part.text()).toBe("2345");

    const tail = await get(`/blobs/${sha}`, { Range: "bytes=-3" });
    expect(await tail.text()).toBe("789");

    const outside = await get(`/blobs/${sha}`, { Range: "bytes=20-" });
    expect(outside.status).toBe(416);
    expect(outside.headers.get("content-range")).toBe("bytes */10");
  });

  test("If-None-Match → 304, HEAD ohne Body", async () => {
    const { upload, get } = await setup();
    const sha = await upload("abc");
    expect((await get(`/blobs/${sha}`, { "If-None-Match": `"${sha}"` })).status).toBe(304);
    const head = await get(`/blobs/${sha}`, {}, "HEAD");
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("3");
    expect(await head.text()).toBe("");
  });

  test("serveBlob: ohne Option unveränderlich, mit `cacheControl` nur dieser Header anders", async () => {
    const { blobs, upload } = await setup();
    const sha = await upload("0123456789", "text/plain");
    const blob = { sha256: sha, size: 10, mime: "text/plain" };
    const app = new Hono();
    app.get("/standard", (c) => serveBlob(c, blobs, blob, "a.txt"));
    app.get("/gast", (c) =>
      serveBlob(c, blobs, blob, "a.txt", { cacheControl: "private, no-cache" }),
    );
    for (const headers of [{}, { Range: "bytes=0-1" }, { "If-None-Match": `"${sha}"` }]) {
      const standard = await app.request("/standard", { headers });
      const guest = await app.request("/gast", { headers });
      expect(standard.headers.get("cache-control")).toBe(IMMUTABLE_CACHE);
      expect(IMMUTABLE_CACHE).toBe("private, max-age=31536000, immutable");
      expect(guest.headers.get("cache-control")).toBe("private, no-cache");
      expect(guest.status).toBe(standard.status);
      const rest = (res: Response) =>
        Object.fromEntries([...res.headers].filter(([name]) => name !== "cache-control"));
      expect(rest(guest)).toEqual(rest(standard));
    }
  });

  test("unbekannt 404, kein Hash 400, ohne Token 401", async () => {
    const { app, get } = await setup();
    expect((await get(`/blobs/${"a".repeat(64)}`)).status).toBe(404);
    expect((await get("/blobs/nicht-hex")).status).toBe(400);
    expect((await app.request(`/api/v1/blobs/${"a".repeat(64)}`)).status).toBe(401);
  });
});

describe("GET /assets/{id}/versions/{n}/files/{path}", () => {
  test("liefert Dateien mit Unterpfad, Dateiname und Range", async () => {
    const { api, upload, get } = await setup();
    await api("POST", "/projects", { name: "P" });
    const main = await upload("glb-daten", "model/gltf-binary");
    const tex = await upload("textur-daten", "image/png");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Rumpf",
      version: {
        files: [
          { path: "rumpf v2.glb", sha256: main, role: "main" },
          { path: "textures/hüll.png", sha256: tex, role: "extra" },
        ],
      },
    });

    const glb = await get(
      `/assets/${asset.id}/versions/1/files/${encodeURIComponent("rumpf v2.glb")}`,
    );
    expect(glb.status).toBe(200);
    expect(glb.headers.get("content-type")).toBe("model/gltf-binary");
    expect(glb.headers.get("content-disposition")).toBe(
      `inline; filename="rumpf v2.glb"; filename*=UTF-8''rumpf%20v2.glb`,
    );

    const png = await get(
      `/assets/${asset.id}/versions/1/files/textures/${encodeURIComponent("hüll.png")}`,
      {
        Range: "bytes=0-5",
      },
    );
    expect(png.status).toBe(206);
    expect(await png.text()).toBe("textur");
    expect(png.headers.get("content-disposition")).toContain(
      `filename="h_ll.png"; filename*=UTF-8''h%C3%BCll.png`,
    );

    expect((await get(`/assets/${asset.id}/versions/1/files/gibts.nicht`)).status).toBe(404);
    expect((await get(`/assets/${asset.id}/versions/2/files/rumpf.glb`)).status).toBe(404);
  });

  test("Text kommt als UTF-8 aus, aktive Typen und andere Dateien behalten ihren Typ", async () => {
    const { api, upload, get } = await setup();
    await api("POST", "/projects", { name: "P" });
    const types = [
      ["notiz.txt", "text/plain", "text/plain; charset=utf-8"],
      // Parameter fallen beim Speichern weg; Kiste liefert Text als UTF-8.
      ["README.markdown", "text/markdown; charset=ISO-8859-1", "text/markdown; charset=utf-8"],
      ["daten.csv", "TEXT/CSV", "text/csv; charset=utf-8"],
      ["daten.json", "application/json", "application/json"],
      ["bild.png", "image/png", "image/png"],
      ["rumpf.glb", "model/gltf-binary", "model/gltf-binary"],
      ["seite.html", "text/html", "text/html"],
      ["logo.svg", "image/svg+xml", "image/svg+xml"],
    ] as const;
    const files = await Promise.all(
      types.map(async ([path, mime]) => ({
        path,
        sha256: await upload(`inhalt von ${path}`, mime),
        role: path === "notiz.txt" ? ("main" as const) : ("extra" as const),
      })),
    );
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Dateien",
      version: { files },
    });

    for (const [path, , served] of types) {
      const res = await get(`/assets/${asset.id}/versions/1/files/${path}`);
      expect([path, res.headers.get("content-type")]).toEqual([path, served]);
    }
    // Der Blob selbst wird genauso ausgeliefert.
    const text = files.find((f) => f.path === "notiz.txt");
    expect((await get(`/blobs/${text?.sha256}`)).headers.get("content-type")).toBe(
      "text/plain; charset=utf-8",
    );
    // HTML bleibt ein Download, ohne Zusatz zum Typ.
    const html = await get(`/assets/${asset.id}/versions/1/files/seite.html`);
    expect(html.headers.get("content-disposition")).toMatch(/^attachment;/);
  });

  test("eine Zeile von früher mit eigenem `charset` behält ihn", async () => {
    const { db, upload, get } = await setup();
    const sha = await upload("Gr\u00fc\u00dfe", "text/plain");
    db.update(schema.blobs).set({ mime: "text/plain; charset=iso-8859-1" }).run();
    expect((await get(`/blobs/${sha}`)).headers.get("content-type")).toBe(
      "text/plain; charset=iso-8859-1",
    );
  });

  test("SVG mit Skript wird nicht als Dokument ausgeführt", async () => {
    const { api, upload, get } = await setup();
    await api("POST", "/projects", { name: "P" });
    const svg = await upload(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      "image/svg+xml",
    );
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Logo",
      version: { files: [{ path: "logo.svg", sha256: svg, role: "main" }] },
    });

    for (const res of [
      await get(`/assets/${asset.id}/versions/1/files/logo.svg`),
      await get(`/blobs/${svg}`),
    ]) {
      expect(res.headers.get("content-security-policy")).toMatch(/(^|;\s*)sandbox(;|$)/);
      expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(res.headers.get("content-disposition")).toMatch(/^attachment;/);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });
});

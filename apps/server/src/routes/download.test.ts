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
  test("whole file with ETag and immutable caching", async () => {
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

  test("files on session routes: `private`, so no shared cache keeps them, and still immutable (issue #42)", async () => {
    const { upload, api, user, app } = await setup();
    const sha = await upload("0123456789", "text/plain");
    const project = (await api("POST", "/projects", { name: "Moonbase" })).body;
    const asset = (
      await api("POST", "/assets", {
        project: project.id,
        name: "Anchor",
        version: { files: [{ path: "a.txt", sha256: sha, role: "main" }] },
      })
    ).body;
    const robin = user("robin", { projects: { moonbase: "viewer" } });
    for (const path of [`/blobs/${sha}`, `/assets/${asset.id}/versions/1/files/a.txt`]) {
      const res = await app.request(`/api/v1${path}`, { headers: { Cookie: robin.cookie } });
      expect(res.status, path).toBe(200);
      expect(res.headers.get("cache-control"), path).toBe("private, max-age=31536000, immutable");
    }
  });

  test("range requests return 206 with the right bytes", async () => {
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
    // The error body is JSON, not labelled with the blob's type.
    expect(outside.headers.get("content-type")).toMatch(/^application\/json/);
    expect(outside.headers.get("content-disposition")).toBeNull();
  });

  test("If-None-Match → 304, HEAD without body", async () => {
    const { upload, get } = await setup();
    const sha = await upload("abc");
    expect((await get(`/blobs/${sha}`, { "If-None-Match": `"${sha}"` })).status).toBe(304);
    const head = await get(`/blobs/${sha}`, {}, "HEAD");
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("3");
    expect(await head.text()).toBe("");
  });

  test("serveBlob: without the option immutable, with `cacheControl` only this header differs", async () => {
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

  test("unknown 404, not a hash 400, without a token 401", async () => {
    const { app, get } = await setup();
    expect((await get(`/blobs/${"a".repeat(64)}`)).status).toBe(404);
    expect((await get("/blobs/not-hex")).status).toBe(400);
    expect((await app.request(`/api/v1/blobs/${"a".repeat(64)}`)).status).toBe(401);
  });
});

describe("GET /assets/{id}/versions/{n}/files/{path}", () => {
  test("serves files with a subpath, file name and range", async () => {
    const { api, upload, get } = await setup();
    await api("POST", "/projects", { name: "P" });
    const main = await upload("glb-data", "model/gltf-binary");
    const tex = await upload("texture-data", "image/png");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Hull",
      version: {
        // "hüll.png" is deliberately non-ASCII: the path is percent-encoded in the URL.
        files: [
          { path: "hull v2.glb", sha256: main, role: "main" },
          { path: "textures/hüll.png", sha256: tex, role: "extra" },
        ],
      },
    });

    const glb = await get(
      `/assets/${asset.id}/versions/1/files/${encodeURIComponent("hull v2.glb")}`,
    );
    expect(glb.status).toBe(200);
    expect(glb.headers.get("content-type")).toBe("model/gltf-binary");
    expect(glb.headers.get("content-disposition")).toBe(
      `inline; filename="hull v2.glb"; filename*=UTF-8''hull%20v2.glb`,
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

    expect((await get(`/assets/${asset.id}/versions/1/files/nope.not`)).status).toBe(404);
    expect((await get(`/assets/${asset.id}/versions/2/files/hull.glb`)).status).toBe(404);
  });

  test("text is served as UTF-8, other files keep their type", async () => {
    const { api, upload, get } = await setup();
    await api("POST", "/projects", { name: "P" });
    const types = [
      ["note.txt", "text/plain", "text/plain; charset=utf-8"],
      // Parameters are dropped on storing; Kiste serves text as UTF-8.
      ["README.markdown", "text/markdown; charset=ISO-8859-1", "text/markdown; charset=utf-8"],
      ["data.csv", "TEXT/CSV", "text/csv; charset=utf-8"],
      ["data.json", "application/json", "application/json"],
      ["image.png", "image/png", "image/png"],
      ["hull.glb", "model/gltf-binary", "model/gltf-binary"],
      ["page.html", "text/html", "text/html; charset=utf-8"],
      ["logo.svg", "image/svg+xml", "image/svg+xml"],
    ] as const;
    const files = await Promise.all(
      types.map(async ([path, mime]) => ({
        path,
        sha256: await upload(`inhalt von ${path}`, mime),
        role: path === "note.txt" ? ("main" as const) : ("extra" as const),
      })),
    );
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Files",
      version: { files },
    });

    for (const [path, , served] of types) {
      const res = await get(`/assets/${asset.id}/versions/1/files/${path}`);
      expect([path, res.headers.get("content-type")]).toEqual([path, served]);
    }
    // The blob itself is served the same way.
    const text = files.find((f) => f.path === "note.txt");
    expect((await get(`/blobs/${text?.sha256}`)).headers.get("content-type")).toBe(
      "text/plain; charset=utf-8",
    );
    // HTML stays a download.
    const html = await get(`/assets/${asset.id}/versions/1/files/page.html`);
    expect(html.headers.get("content-disposition")).toMatch(/^attachment;/);
  });

  test("only allowlisted types come inline; script and style types are sent as plain text", async () => {
    const { api, upload, get } = await setup();
    await api("POST", "/projects", { name: "P" });
    // [path, uploaded type, served type, disposition]
    const types = [
      ["image.png", "image/png", "image/png", "inline"],
      ["photo.jpg", "image/jpeg", "image/jpeg", "inline"],
      ["tone.wav", "audio/wav", "audio/wav", "inline"],
      ["clip.webm", "video/webm", "video/webm", "inline"],
      ["hull.glb", "model/gltf-binary", "model/gltf-binary", "inline"],
      ["note.txt", "text/plain", "text/plain; charset=utf-8", "inline"],
      ["app.js", "text/javascript", "text/plain; charset=utf-8", "attachment"],
      ["app.mjs", "application/javascript", "text/plain; charset=utf-8", "attachment"],
      ["old.js", "application/x-javascript", "text/plain; charset=utf-8", "attachment"],
      ["es.js", "text/ecmascript", "text/plain; charset=utf-8", "attachment"],
      ["v1.js", "text/javascript1.5", "text/plain; charset=utf-8", "attachment"],
      ["style.css", "text/css", "text/plain; charset=utf-8", "attachment"],
      ["page.xsl", "text/xsl", "text/xsl; charset=utf-8", "attachment"],
      ["feed.xml", "application/rss+xml", "application/rss+xml", "attachment"],
      ["doc.pdf", "application/pdf", "application/pdf", "attachment"],
      ["README.md", "text/markdown", "text/markdown; charset=utf-8", "attachment"],
      ["logo.svg", "image/svg+xml", "image/svg+xml", "attachment"],
    ] as const;
    const files = await Promise.all(
      types.map(async ([path, mime]) => ({
        path,
        sha256: await upload(`content of ${path}`, mime),
        role: path === "note.txt" ? ("main" as const) : ("extra" as const),
      })),
    );
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Files",
      version: { files },
    });
    for (const [path, , served, disposition] of types) {
      const res = await get(`/assets/${asset.id}/versions/1/files/${path}`);
      expect([path, res.headers.get("content-type")]).toEqual([path, served]);
      expect([path, res.headers.get("content-disposition")?.split(";")[0]]).toEqual([
        path,
        disposition,
      ]);
    }
    // Without a file name (`/blobs/{sha}`) an allowlisted type has no disposition, any other one is an attachment.
    const png = files.find((f) => f.path === "image.png");
    expect((await get(`/blobs/${png?.sha256}`)).headers.get("content-disposition")).toBeNull();
    const xsl = files.find((f) => f.path === "page.xsl");
    expect((await get(`/blobs/${xsl?.sha256}`)).headers.get("content-disposition")).toMatch(
      /^attachment;/,
    );
  });

  test("script, style, worker and XSLT loads are refused, images and fetches are not", async () => {
    const { api, upload, get } = await setup();
    await api("POST", "/projects", { name: "P" });
    const sha = await upload("window.x = 1", "text/javascript");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Script",
      version: { files: [{ path: "app.js", sha256: sha, role: "main" }] },
    });
    const refused = [
      "script",
      "style",
      "worker",
      "sharedworker",
      "serviceworker",
      "audioworklet",
      "paintworklet",
      "xslt",
    ];
    for (const path of [`/blobs/${sha}`, `/assets/${asset.id}/versions/1/files/app.js`]) {
      for (const dest of refused) {
        const res = await get(path, { "Sec-Fetch-Dest": dest });
        expect([path, dest, res.status]).toEqual([path, dest, 403]);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
          "destination_refused",
        );
      }
      for (const dest of ["empty", "image", "audio", "video", "document"]) {
        const res = await get(path, { "Sec-Fetch-Dest": dest });
        expect([path, dest, res.status]).toEqual([path, dest, 200]);
      }
    }
  });

  test("an old row with its own `charset` keeps it", async () => {
    const { db, upload, get } = await setup();
    const sha = await upload("Gr\u00fc\u00dfe", "text/plain");
    db.update(schema.blobs).set({ mime: "text/plain; charset=iso-8859-1" }).run();
    expect((await get(`/blobs/${sha}`)).headers.get("content-type")).toBe(
      "text/plain; charset=iso-8859-1",
    );
  });

  test("SVG with a script is not executed as a document", async () => {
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

// Gast-Routen (F-76, ADR 0019, #213): die Whitelist-DTO, die Whitelist der Auslieferung, die eine 404 für jeden
// ungültigen Link, Widerruf ohne Verzögerung, kein Akteur, Isolation, Header, Auslieferung wie intern, Log ohne Token
// und `last_accessed_at` als einzige Spur in der Datenbank.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { pino } from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import { TEST_TOKEN, testApp } from "../testing.ts";

type App = ReturnType<typeof testApp>;
type Client = ReturnType<App["user"]>;

const DAY = 24 * 60 * 60 * 1000;
const INVALID = { error: { code: "not_found", message: "Dieser Link ist nicht (mehr) gültig" } };
const FILE_404 = { error: { code: "not_found", message: "Datei nicht gefunden" } };
const SANDBOX = "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'";
/** Die drei Gast-Routen, als Anhang an `/api/v1/shared/<token>`. */
const ROUTES = ["", "/files/a.png", "/renditions/thumb-1024"] as const;

type FileSpec = { path: string; content: string; mime: string; role?: "main" | "extra" };
type RenditionSpec = { kind: string; content: string; mime: string };

let projects = 0;

async function seed(options: Parameters<typeof testApp>[0] = {}) {
  const t = testApp(options);
  const project = (await t.api("POST", "/projects", { name: "Space Boys" })).body;
  const ed = t.user("ed", { projects: { [project.id]: "editor" } });
  const nora = t.user("nora");
  const admin = t.user("rainer", { isAdmin: true });
  // `last_admin` zählt nur Admins mit Passwort; `t.user()` setzt keines.
  t.db.$client.prepare("UPDATE users SET password_hash = 'x' WHERE id = ?").run(admin.id);

  /** Legt als `client` (Standard `ed`) ein Asset mit den Dateien und Renditions an; liefert Asset und SHA-256 je Pfad. */
  async function asset(
    files: FileSpec[],
    options: {
      renditions?: RenditionSpec[];
      name?: string;
      project?: string;
      client?: Client;
      extra?: Record<string, unknown>;
      version?: Record<string, unknown>;
    } = {},
  ) {
    const sha: Record<string, string> = {};
    const entries = [];
    for (const f of files) {
      sha[f.path] = await t.upload(f.content, f.mime);
      entries.push({ path: f.path, sha256: sha[f.path], role: f.role ?? "main" });
    }
    const renditions = [];
    for (const r of options.renditions ?? []) {
      sha[`rendition:${r.kind}`] = await t.upload(r.content, r.mime);
      renditions.push({ kind: r.kind, sha256: sha[`rendition:${r.kind}`] });
    }
    const res = await (options.client ?? ed).request("POST", "/assets", {
      project: options.project ?? project.id,
      name: options.name ?? "Anker",
      ...options.extra,
      version: { files: entries, renditions, ...options.version },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return { asset: res.body as { id: string; slug: string }, sha };
  }

  /** Ein Gast-Link als `client` (Standard `ed`): ID und Token. */
  async function share(assetId: string, client: Client = ed, body: Record<string, unknown> = {}) {
    const res = await client.request("POST", "/share-links", { assetId, ...body });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const token = (res.body.url as string).split("/s/")[1] ?? "";
    return { id: res.body.id as string, token };
  }

  const guest = (token: string, suffix = "", init: RequestInit = {}) =>
    t.app.request(`/api/v1/shared/${token}${suffix}`, init);

  const setMetadata = (assetId: string, metadata: unknown) =>
    t.db.$client
      .prepare("UPDATE versions SET metadata = ? WHERE asset_id = ?")
      .run(JSON.stringify(metadata), assetId);

  /** Ein Bild-Asset `a.png` mit Rendition `thumb-1024` und einem Link darauf. */
  async function picture(options: { project?: string; client?: Client } = {}) {
    const { asset: a, sha } = await asset(
      [{ path: "a.png", content: "0123456789", mime: "image/png" }],
      {
        renditions: [{ kind: "thumb-1024", content: "THUMB", mime: "image/webp" }],
        ...options,
      },
    );
    const link = await share(a.id, options.client);
    return { asset: a, sha, ...link };
  }

  return { ...t, project, ed, nora, admin, asset, share, guest, setMetadata, picture };
}
type Seed = Awaited<ReturnType<typeof seed>>;

/** Status, Header (ohne die je Anfrage verschiedenen) und Body als Text, zum Vergleichen zweier Antworten. */
async function snapshot(res: Response, omit: string[] = []) {
  const skip = new Set(["x-request-id", ...omit]);
  const headers = Object.fromEntries([...res.headers].filter(([name]) => !skip.has(name)));
  return { status: res.status, headers, body: await res.text() };
}

/** Der Body einer JSON-Antwort. */
// biome-ignore lint/suspicious/noExplicitAny: Tests lesen beliebige JSON-Antworten.
const bodyOf = async (res: Response): Promise<any> => res.json();

/** Alle Schlüsselpfade eines JSON-Werts; Arrays zählen als `[]`. */
function keyPaths(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) {
    return value.length === 0 ? [`${prefix}[]`] : value.flatMap((v) => keyPaths(v, `${prefix}[]`));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, v]) =>
      keyPaths(v, prefix ? `${prefix}.${key}` : key),
    );
  }
  return [prefix];
}

afterEach(() => {
  vi.useRealTimers();
});

test("ein .gltf löst relative Adressen unter dem Pfad mit Token auf, alle drei Dateien sind abrufbar", async () => {
  const s = await seed();
  const gltf = JSON.stringify({
    asset: { version: "2.0" },
    buffers: [{ uri: "buffer.bin", byteLength: 4 }],
    images: [{ uri: "textures/hull.png" }],
  });
  const { asset } = await s.asset([
    { path: "model.gltf", content: gltf, mime: "model/gltf+json" },
    { path: "buffer.bin", content: "BUFF", mime: "application/octet-stream", role: "extra" },
    { path: "textures/hull.png", content: "HULL", mime: "image/png", role: "extra" },
  ]);
  const { token } = await s.share(asset.id);
  const base = `https://kiste.example/api/v1/shared/${token}/files/model.gltf`;
  // Ein Token in der Query verlöre sich hier; darum steht es im Pfad.
  expect(new URL("textures/hull.png", base).pathname).toBe(
    `/api/v1/shared/${token}/files/textures/hull.png`,
  );
  for (const [uri, content] of [
    ["model.gltf", gltf],
    ["buffer.bin", "BUFF"],
    ["textures/hull.png", "HULL"],
  ] as const) {
    const res = await s.app.request(new URL(uri, base).pathname);
    expect(res.status, uri).toBe(200);
    expect(await res.text(), uri).toBe(content);
  }
});

describe("Whitelist-DTO", () => {
  const BASE = [
    "expiresAt",
    "name",
    "type",
    "version.file.mime",
    "version.file.path",
    "version.file.size",
    "version.number",
  ];
  const RENDITIONS = [
    "version.renditions[].kind",
    "version.renditions[].mime",
    "version.renditions[].size",
  ];
  const WHITELIST = new Set([
    ...BASE,
    ...RENDITIONS,
    "version.renditions[]",
    "version.image.width",
    "version.image.height",
    "version.model.triangles",
    "version.model.size[]",
    "version.model.fromPreview",
    "version.model.up",
    "version.model.unit",
  ]);

  test("Feldliste für Bild, Modell, Text und unbekannte Dateiart: genau die Whitelist", async () => {
    const s = await seed();
    const cases = [
      {
        name: "Bild",
        files: [{ path: "bild.png", content: "PNG", mime: "image/png" }],
        renditions: [{ kind: "thumb-1024", content: "T", mime: "image/webp" }],
        metadata: { auto: { image: { width: 640, height: 480 } } },
        expected: [...BASE, ...RENDITIONS, "version.image.height", "version.image.width"],
      },
      {
        name: "Modell",
        files: [{ path: "rumpf.glb", content: "glTF", mime: "model/gltf-binary" }],
        renditions: [],
        metadata: {
          auto: {
            model: { triangles: 12, boundingBox: { size: [1, 2, 0.5] }, source: "preview-glb" },
          },
        },
        expected: [
          ...BASE,
          "version.model.fromPreview",
          "version.model.size[]",
          "version.model.triangles",
          "version.renditions[]",
        ],
      },
      {
        name: "OBJ",
        files: [{ path: "miniatur.obj", content: "v 0 0 0", mime: "application/octet-stream" }],
        renditions: [],
        metadata: {
          farbe: "rot",
          model: { up: "z", unit: "mm" },
          auto: {
            model: {
              triangles: 12,
              boundingBox: { size: [20, 16, 41.3] },
              source: "obj",
              unitAssumed: true,
            },
          },
        },
        expected: [
          ...BASE,
          "version.model.fromPreview",
          "version.model.size[]",
          "version.model.triangles",
          "version.model.unit",
          "version.model.up",
          "version.renditions[]",
        ],
      },
      {
        name: "Text",
        files: [{ path: "notiz.md", content: "# Hallo", mime: "text/markdown" }],
        renditions: [],
        metadata: {},
        expected: [...BASE, "version.renditions[]"],
      },
      {
        name: "unbekannt",
        files: [{ path: "daten.xyz", content: "??", mime: "application/octet-stream" }],
        renditions: [],
        metadata: { auto: { image: { width: 1, height: 1 } } },
        expected: [...BASE, "version.renditions[]"],
      },
    ];
    for (const c of cases) {
      const { asset } = await s.asset(c.files, { renditions: c.renditions, name: c.name });
      s.setMetadata(asset.id, c.metadata);
      const { token } = await s.share(asset.id);
      const res = await s.guest(token);
      expect(res.status, c.name).toBe(200);
      const paths = [...new Set(keyPaths(await res.json()))].sort();
      expect(paths, c.name).toEqual([...c.expected].sort());
      expect(
        paths.filter((p) => !WHITELIST.has(p)),
        c.name,
      ).toEqual([]);
    }
  });

  test("die Werte: Name, Typ, Ablauf, Nummer, Hauptdatei, Renditions sortiert", async () => {
    const s = await seed();
    const { asset } = await s.asset(
      [
        { path: "bild.png", content: "0123456789", mime: "image/png" },
        { path: "extra.txt", content: "x", mime: "text/plain", role: "extra" },
      ],
      {
        renditions: [
          { kind: "thumb-1024", content: "THUMB", mime: "image/webp" },
          { kind: "preview-glb", content: "glTF", mime: "model/gltf-binary" },
        ],
      },
    );
    const link = await s.ed.request("POST", "/share-links", { assetId: asset.id });
    const token = (link.body.url as string).split("/s/")[1] ?? "";
    const body = await (await s.guest(token)).json();
    expect(body).toEqual({
      name: "Anker",
      type: "image",
      expiresAt: link.body.expiresAt,
      version: {
        number: 1,
        file: { path: "bild.png", size: 10, mime: "image/png" },
        renditions: [
          { kind: "preview-glb", size: 4, mime: "model/gltf-binary" },
          { kind: "thumb-1024", size: 5, mime: "image/webp" },
        ],
      },
    });
  });

  test("Kanarienvogel: kein verbotenes Feld, keine SHA-256 und keine ID in der Antwort", async () => {
    const s = await seed();
    const project = (await s.api("POST", "/projects", { name: "Kanarie Projekt" })).body;
    const autor = s.user("kanarie-autor", { projects: { [project.id]: "editor" } });
    const teiler = s.user("kanarie-teiler", { projects: { [project.id]: "editor" } });
    const { asset, sha } = await s.asset(
      [
        { path: "bild.png", content: "PNG", mime: "image/png" },
        { path: "kanarie-extra.txt", content: "kanarie-inhalt", mime: "text/plain", role: "extra" },
      ],
      {
        project: project.id,
        client: autor,
        renditions: [
          { kind: "thumb-1024", content: "THUMB", mime: "image/webp" },
          { kind: "kanarie-art", content: "kanarie-rendition", mime: "text/plain" },
        ],
        extra: { description: "kanarie-beschreibung", tags: ["kanarie-tag"] },
        version: {
          note: "kanarie-notiz",
          provenance: {
            prompt: "kanarie-prompt",
            workflow: { node: "kanarie-workflow" },
            sources: ["kanarie-quelle"],
          },
        },
      },
    );
    s.setMetadata(asset.id, {
      frei: "kanarie-metadaten",
      auto: {
        image: { width: 64, height: 32, format: "kanarie-format" },
        generator: { tool: "kanarie-generator", prompt: "kanarie-generator-prompt" },
        raw: { workflow: "kanarie-raw" },
        warnings: ["kanarie-warnung"],
      },
    });
    expect(
      (
        await autor.request("POST", `/assets/${asset.id}/versions/1/status`, {
          status: "review",
        })
      ).status,
    ).toBe(200);
    expect(
      (await autor.request("POST", `/assets/${asset.id}/comments`, { body: "kanarie-kommentar" }))
        .status,
    ).toBe(201);
    const link = await s.share(asset.id, teiler, { label: "kanarie-etikett" });
    const version = (await s.api("GET", `/assets/${asset.id}/versions/1`)).body;

    const res = await s.guest(link.token);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text.toLowerCase()).not.toContain("kanarie");
    expect(text).not.toContain("review");
    expect(text).not.toMatch(/[0-9a-f]{64}/);
    for (const value of Object.values(sha)) expect(text).not.toContain(value);
    for (const id of [
      link.id,
      asset.id,
      version.id,
      project.id,
      s.project.id,
      autor.id,
      teiler.id,
    ]) {
      expect(text, id).not.toContain(id);
    }
    // Die Maße kommen trotzdem an, ohne die übrigen Schlüssel von `auto.image`.
    expect(JSON.parse(text).version.image).toEqual({ width: 64, height: 32 });
  });

  test("Typprüfung: Bildmaße nur als endliche Zahlen größer 0, fromPreview nur bei preview-glb", async () => {
    const s = await seed();
    const { asset: image } = await s.asset([{ path: "b.png", content: "P", mime: "image/png" }]);
    const { asset: model } = await s.asset(
      [{ path: "m.glb", content: "glTF", mime: "model/gltf-binary" }],
      { name: "Modell" },
    );
    const imageLink = await s.share(image.id);
    const modelLink = await s.share(model.id);
    const view = async (token: string) => (await bodyOf(await s.guest(token))).version;

    s.setMetadata(image.id, {
      auto: { image: { width: 640, height: 480, format: "png", icc: "sRGB" } },
    });
    expect((await view(imageLink.token)).image).toEqual({ width: 640, height: 480 });
    for (const bad of [
      { width: "640", height: 480 },
      { width: 640, height: -1 },
      { width: 0, height: 480 },
      { width: null, height: 480 },
      { width: true, height: 480 },
    ]) {
      s.setMetadata(image.id, { auto: { image: bad } });
      expect(await view(imageLink.token), JSON.stringify(bad)).not.toHaveProperty("image");
    }
    // NaN ist kein JSON nach RFC 8259 (SQLite läse es als JSON5).
    s.db.$client
      .prepare("UPDATE versions SET metadata = ? WHERE asset_id = ?")
      .run('{"auto":{"image":{"width":NaN,"height":480}}}', image.id);
    expect(await view(imageLink.token)).not.toHaveProperty("image");

    s.setMetadata(model.id, { auto: { model: { triangles: 3, source: "preview-glb" } } });
    expect((await view(modelLink.token)).model).toEqual({ triangles: 3, fromPreview: true });
    for (const source of ["main", "PREVIEW-GLB", true, null]) {
      s.setMetadata(model.id, { auto: { model: { triangles: 3, source } } });
      expect((await view(modelLink.token)).model, String(source)).toEqual({
        triangles: 3,
        fromPreview: false,
      });
    }
  });
});

describe("Whitelist der Auslieferung", () => {
  test("Bild mit workflow.json und fünf Renditions: nur Hauptdatei, thumb-1024 und preview-glb", async () => {
    const s = await seed();
    const { asset } = await s.asset(
      [
        { path: "bild.png", content: "PNG-INHALT", mime: "image/png" },
        {
          path: "workflow.json",
          content: '{"k":"KANARIE-WORKFLOW"}',
          mime: "application/json",
          role: "extra",
        },
      ],
      {
        renditions: [
          { kind: "thumb-1024", content: "THUMB-1024", mime: "image/webp" },
          { kind: "preview-glb", content: "PREVIEW-GLB", mime: "model/gltf-binary" },
          { kind: "thumb-256", content: "KANARIE-256", mime: "image/webp" },
          { kind: "workflow-json", content: "KANARIE-WF", mime: "application/json" },
          { kind: "prompt-txt", content: "KANARIE-PROMPT", mime: "text/plain" },
        ],
      },
    );
    const { token } = await s.share(asset.id);
    const dto = await bodyOf(await s.guest(token));
    expect(dto.version.renditions.map((r: { kind: string }) => r.kind)).toEqual([
      "preview-glb",
      "thumb-1024",
    ]);
    expect(JSON.stringify(dto)).not.toMatch(/workflow|prompt|thumb-256/);

    const unknownFile = await snapshot(await s.guest(token, "/files/gibts-nicht.png"));
    expect(unknownFile.status).toBe(404);
    expect(JSON.parse(unknownFile.body)).toEqual(FILE_404);
    const forbiddenFile = await snapshot(await s.guest(token, "/files/workflow.json"));
    expect(forbiddenFile).toEqual(unknownFile);

    const unknownKind = await snapshot(await s.guest(token, "/renditions/gibts-nicht"));
    expect(unknownKind).toEqual(unknownFile);
    for (const kind of ["workflow-json", "prompt-txt", "thumb-256"]) {
      const res = await snapshot(await s.guest(token, `/renditions/${kind}`));
      expect(res, kind).toEqual(unknownKind);
      expect(res.body).not.toContain("KANARIE");
    }
    expect(await (await s.guest(token, "/files/bild.png")).text()).toBe("PNG-INHALT");
    expect(await (await s.guest(token, "/renditions/thumb-1024")).text()).toBe("THUMB-1024");
    expect(await (await s.guest(token, "/renditions/preview-glb")).text()).toBe("PREVIEW-GLB");
  });

  test(".glb mit Extra-Datei: die Extra-Datei ist nicht abrufbar", async () => {
    const s = await seed();
    const { asset } = await s.asset([
      { path: "rumpf.glb", content: "glTF", mime: "model/gltf-binary" },
      { path: "textur.png", content: "TEXTUR", mime: "image/png", role: "extra" },
    ]);
    const { token } = await s.share(asset.id);
    expect((await s.guest(token, "/files/rumpf.glb")).status).toBe(200);
    const extra = await s.guest(token, "/files/textur.png");
    expect([extra.status, await extra.json()]).toEqual([404, FILE_404]);
  });
});

describe("eine 404 für jeden ungültigen Link", () => {
  type Case = { name: string; prepare: (s: Seed) => Promise<string> };
  /** Ein eigenes Projekt mit Bearbeiter `editor` und einem Bild-Asset samt Link. */
  async function fresh(s: Seed) {
    projects += 1;
    const project = (await s.api("POST", "/projects", { name: `Fall ${projects}` })).body;
    const editor = s.user(`ed-${projects}`, { projects: { [project.id]: "editor" } });
    const shared = await s.picture({ project: project.id, client: editor });
    for (const suffix of ROUTES) expect((await s.guest(shared.token, suffix)).status).toBe(200);
    return { project, editor, ...shared };
  }
  const CASES: Case[] = [
    { name: "unbekannt", prepare: async () => "x".repeat(43) },
    { name: "10 000 Zeichen", prepare: async () => "x".repeat(10_000) },
    {
      name: "widerrufen",
      prepare: async (s) => {
        const f = await fresh(s);
        expect((await f.editor.request("POST", `/share-links/${f.id}/revoke`)).status).toBe(200);
        return f.token;
      },
    },
    {
      name: "abgelaufen",
      prepare: async (s) => {
        projects += 1;
        const project = (await s.api("POST", "/projects", { name: `Fall ${projects}` })).body;
        const editor = s.user(`ed-${projects}`, { projects: { [project.id]: "editor" } });
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 8 * DAY });
        const shared = await s.picture({ project: project.id, client: editor });
        vi.useRealTimers();
        return shared.token;
      },
    },
    {
      name: "Ersteller deaktiviert",
      prepare: async (s) => {
        const f = await fresh(s);
        s.db.$client
          .prepare("UPDATE users SET disabled_at = ? WHERE id = ?")
          .run(Date.now(), f.editor.id);
        return f.token;
      },
    },
    {
      name: "Ersteller ohne Rolle Bearbeiter",
      prepare: async (s) => {
        const f = await fresh(s);
        s.join(f.editor, f.project.id, "commenter");
        return f.token;
      },
    },
    {
      name: "Asset archiviert",
      prepare: async (s) => {
        const f = await fresh(s);
        expect((await s.api("POST", `/assets/${f.asset.id}/archive`)).status).toBe(200);
        return f.token;
      },
    },
    {
      name: "Projekt archiviert",
      prepare: async (s) => {
        const f = await fresh(s);
        expect((await s.api("POST", `/projects/${f.project.slug}/archive`)).status).toBe(200);
        return f.token;
      },
    },
    {
      name: "falsche Version",
      prepare: async (s) => {
        const f = await fresh(s);
        const other = await s.picture();
        s.db.$client
          .prepare(
            "UPDATE share_links SET version_id = (SELECT current_version_id FROM assets WHERE id = ?) WHERE id = ?",
          )
          .run(other.asset.id, f.id);
        return f.token;
      },
    },
  ];

  test("alle Fälle × drei Routen: dieselbe Antwort wie ein unbekanntes Token", async () => {
    const s = await seed();
    const baseline: Record<string, Awaited<ReturnType<typeof snapshot>>> = {};
    for (const suffix of ROUTES) {
      const res = await s.guest("unbekannt-0000", suffix);
      baseline[suffix] = await snapshot(res);
      expect(res.status, suffix).toBe(404);
      expect(JSON.parse(baseline[suffix]?.body ?? ""), suffix).toEqual(INVALID);
      expect(res.headers.get("cache-control"), suffix).toBe("private, no-store");
      expect(res.headers.get("x-robots-tag"), suffix).toBe("noindex, nofollow");
    }
    // Die drei Routen antworten untereinander gleich.
    expect(baseline["/files/a.png"]).toEqual(baseline[""]);
    expect(baseline["/renditions/thumb-1024"]).toEqual(baseline[""]);
    for (const c of CASES) {
      const token = await c.prepare(s);
      for (const suffix of ROUTES) {
        const res = await snapshot(await s.guest(token, suffix));
        expect(res, `${c.name}: ${suffix || "/"}`).toEqual(baseline[suffix]);
        expect(res.body).not.toContain(token.slice(0, 20));
      }
    }
  });
});

describe("Widerruf wirkt sofort", () => {
  async function expectGone(s: Seed, token: string, etag: string) {
    for (const suffix of ROUTES) {
      for (const headers of [{}, { "If-None-Match": etag }, { Range: "bytes=0-1" }]) {
        const res = await s.guest(token, suffix, { headers });
        expect([res.status, await res.json()], `${suffix} ${JSON.stringify(headers)}`).toEqual([
          404,
          INVALID,
        ]);
      }
      const head = await s.guest(token, suffix, { method: "HEAD" });
      expect(head.status, `HEAD ${suffix}`).toBe(404);
    }
  }

  test("nach dem Widerruf: 404 auf allen Routen, auch bedingt (kein 304) und mit Range", async () => {
    const s = await seed();
    const shared = await s.picture();
    const before = await s.guest(shared.token, "/files/a.png");
    const etag = before.headers.get("etag") ?? "";
    expect(etag).toBe(`"${shared.sha["a.png"]}"`);
    expect(
      (await s.guest(shared.token, "/files/a.png", { headers: { "If-None-Match": etag } })).status,
    ).toBe(304);
    expect((await s.ed.request("POST", `/share-links/${shared.id}/revoke`)).status).toBe(200);
    await expectGone(s, shared.token, etag);
  });

  test("nach dem Deaktivieren des Erstellers ebenso", async () => {
    const s = await seed();
    const shared = await s.picture();
    const etag = `"${shared.sha["a.png"]}"`;
    expect((await s.admin.request("POST", `/accounts/${s.ed.id}/disable`)).status).toBe(200);
    await expectGone(s, shared.token, etag);
  });
});

describe("der Gast ist kein Akteur", () => {
  test("Session des Erstellers, gültiges API-Token und Fremder: dieselbe Antwort wie anonym", async () => {
    const s = await seed();
    const shared = await s.picture();
    const token = s.token(s.ed.id);
    const variants: Record<string, Record<string, string>> = {
      Ersteller: { Cookie: s.ed.cookie },
      "API-Token": { Authorization: `Bearer ${token.token}` },
      Fremder: { Cookie: s.nora.cookie },
      "Admin-Token": { Authorization: `Bearer ${TEST_TOKEN}` },
    };
    for (const suffix of ROUTES) {
      const anonymous = await snapshot(await s.guest(shared.token, suffix), ["set-cookie"]);
      expect(anonymous.status, suffix).toBe(200);
      for (const [name, headers] of Object.entries(variants)) {
        const res = await snapshot(await s.guest(shared.token, suffix, { headers }), [
          "set-cookie",
        ]);
        expect(res, `${name} ${suffix}`).toEqual(anonymous);
      }
    }
    expect((await s.ed.request("POST", `/share-links/${shared.id}/revoke`)).status).toBe(200);
    for (const suffix of ROUTES) {
      const res = await s.guest(shared.token, suffix, { headers: { Cookie: s.ed.cookie } });
      expect([res.status, await res.json()], suffix).toEqual([404, INVALID]);
    }
  });

  test("ein ungültiges Bearer-Token ergibt wie überall 401", async () => {
    const s = await seed();
    const shared = await s.picture();
    const res = await s.guest(shared.token, "", { headers: { Authorization: "Bearer falsch" } });
    expect(res.status).toBe(401);
  });
});

describe("Isolation", () => {
  test("andere Version, anderes Asset, unbekannte Art und `..` liefern nie Inhalt", async () => {
    const s = await seed();
    const { asset } = await s.asset([{ path: "a.txt", content: "ERSTE", mime: "text/plain" }]);
    const second = await s.api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "b.txt", sha256: await s.upload("ZWEITE", "text/plain"), role: "main" }],
    });
    expect(second.status).toBe(201);
    const other = await s.asset([{ path: "c.txt", content: "FREMD", mime: "text/plain" }], {
      name: "Fremd",
    });
    const { token } = await s.share(asset.id, s.ed, { version: 1 });
    expect(await (await s.guest(token, "/files/a.txt")).text()).toBe("ERSTE");
    for (const suffix of ["/files/b.txt", "/files/c.txt", "/renditions/gibts-nicht"]) {
      const res = await s.guest(token, suffix);
      expect([res.status, await res.json()], suffix).toEqual([404, FILE_404]);
    }
    for (const suffix of [
      "/files/../b.txt",
      "/files/..%2Fb.txt",
      `/files/%2E%2E/%2E%2E/%2E%2E/blobs/${other.sha["c.txt"]}`,
      `/files/x/../../../../assets/${asset.id}/versions/2/files/b.txt`,
      `/files/..%2F..%2F..%2Fassets%2F${asset.id}%2Fversions%2F2%2Ffiles%2Fb.txt`,
      "/files/%2e%2e%2fa.txt",
    ]) {
      const res = await s.guest(token, suffix);
      const body = await res.text();
      expect([200, 206], suffix).not.toContain(res.status);
      expect(body, suffix).not.toMatch(/ZWEITE|FREMD/);
    }
  });

  test("GET /blobs/<SHA-256 einer Gast-Datei> ohne Anmeldung bleibt 401", async () => {
    const s = await seed();
    const shared = await s.picture();
    expect((await s.guest(shared.token, "/files/a.png")).status).toBe(200);
    for (const sha of [shared.sha["a.png"], shared.sha["rendition:thumb-1024"]]) {
      expect((await s.app.request(`/api/v1/blobs/${sha}`)).status).toBe(401);
    }
  });
});

describe("Header", () => {
  test("JSON private, no-store; Dateien private, no-cache mit den Sicherheits-Headern; überall X-Robots-Tag", async () => {
    const s = await seed();
    const shared = await s.picture();
    const json = await s.guest(shared.token);
    expect(json.headers.get("cache-control")).toBe("private, no-store");
    expect(json.headers.get("x-robots-tag")).toBe("noindex, nofollow");

    for (const suffix of ["/files/a.png", "/renditions/thumb-1024"]) {
      const res = await s.guest(shared.token, suffix);
      expect(res.status, suffix).toBe(200);
      const sha = suffix.startsWith("/files")
        ? shared.sha["a.png"]
        : shared.sha["rendition:thumb-1024"];
      expect(Object.fromEntries(res.headers), suffix).toMatchObject({
        "cache-control": "private, no-cache",
        etag: `"${sha}"`,
        "accept-ranges": "bytes",
        "content-security-policy": SANDBOX,
        "x-content-type-options": "nosniff",
        "cross-origin-resource-policy": "same-origin",
        "x-robots-tag": "noindex, nofollow",
      });
      const etag = res.headers.get("etag") ?? "";
      const responses = {
        206: await s.guest(shared.token, suffix, { headers: { Range: "bytes=0-1" } }),
        304: await s.guest(shared.token, suffix, { headers: { "If-None-Match": etag } }),
        416: await s.guest(shared.token, suffix, { headers: { Range: "bytes=99-" } }),
      };
      for (const [status, r] of Object.entries(responses)) {
        expect(r.status, `${suffix} ${status}`).toBe(Number(status));
        expect(r.headers.get("x-robots-tag"), `${suffix} ${status}`).toBe("noindex, nofollow");
        expect(r.headers.get("cache-control"), `${suffix} ${status}`).toBe("private, no-cache");
      }
    }
    for (const suffix of ["/files/gibts-nicht.png", "/renditions/thumb-256"]) {
      const res = await s.guest(shared.token, suffix);
      expect(res.status).toBe(404);
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  test("kein Access-Control-*-Header, auch nicht auf OPTIONS oder mit fremdem Origin", async () => {
    const s = await seed();
    const shared = await s.picture();
    const origin = { Origin: "https://fremd.example" };
    for (const suffix of [...ROUTES, "/files/gibts-nicht.png"]) {
      for (const token of [shared.token, "unbekannt"]) {
        for (const init of [
          { headers: origin },
          {
            method: "OPTIONS",
            headers: { ...origin, "Access-Control-Request-Method": "GET" },
          },
        ]) {
          const res = await s.guest(token, suffix, init);
          const cors = [...res.headers.keys()].filter((k) => k.startsWith("access-control-"));
          expect(cors, `${init.method ?? "GET"} ${suffix}`).toEqual([]);
        }
      }
    }
  });
});

describe("Auslieferung wie bisher", () => {
  test("200, 206, 416, 304 und HEAD; Header wie die interne Route außer Cache-Control und X-Robots-Tag", async () => {
    const s = await seed();
    const shared = await s.picture();
    const internal = (init: RequestInit = {}) =>
      s.app.request(`/api/v1/assets/${shared.asset.id}/versions/1/files/a.png`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string>),
          Authorization: `Bearer ${TEST_TOKEN}`,
        },
      });
    const etag = `"${shared.sha["a.png"]}"`;
    const omit = ["cache-control", "x-robots-tag"];
    for (const [name, init, status, body] of [
      ["200", {}, 200, "0123456789"],
      ["206", { headers: { Range: "bytes=2-5" } }, 206, "2345"],
      ["416", { headers: { Range: "bytes=20-" } }, 416, undefined],
      ["304", { headers: { "If-None-Match": etag } }, 304, ""],
      ["HEAD", { method: "HEAD" }, 200, ""],
    ] as const) {
      const guest = await snapshot(await s.guest(shared.token, "/files/a.png", init), omit);
      const own = await snapshot(await internal(init), omit);
      expect(guest.status, name).toBe(status);
      if (body !== undefined) expect(guest.body, name).toBe(body);
      expect(guest, name).toEqual(own);
    }
  });

  test("SVG kommt als Anhang in der Sandbox", async () => {
    const s = await seed();
    const { asset } = await s.asset([
      {
        path: "logo.svg",
        content: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        mime: "image/svg+xml",
      },
    ]);
    const { token } = await s.share(asset.id);
    const res = await s.guest(token, "/files/logo.svg");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="logo\.svg"/);
    expect(res.headers.get("content-security-policy")).toBe(SANDBOX);
  });
});

describe("Log", () => {
  test("das Token steht in keiner Logzeile; ein ungültiger Link schreibt warn, ebenfalls ohne Token", async () => {
    let log = "";
    const sink = new Writable({
      write(chunk, _encoding, done) {
        log += chunk;
        done();
      },
    });
    const webDir = mkdtempSync(join(tmpdir(), "kiste-web-"));
    writeFileSync(join(webDir, "index.html"), "<!doctype html><title>Kiste</title>");
    const s = await seed({ logger: pino({ level: "trace" }, sink), webDir });
    const shared = await s.picture();
    const etag = `"${shared.sha["a.png"]}"`;
    const unknown = "UNBEKANNTES-GAST-TOKEN-4711";
    const bodies: string[] = [];
    const send = async (res: Response | Promise<Response>) => bodies.push(await (await res).text());
    log = "";
    await send(s.guest(shared.token));
    await send(s.guest(shared.token, "/files/a.png"));
    await send(s.guest(shared.token, "/files/a.png", { headers: { Range: "bytes=0-1" } }));
    await send(s.guest(shared.token, "/files/a.png", { headers: { "If-None-Match": etag } }));
    await send(s.guest(shared.token, "/files/a.png", { headers: { Range: "bytes=99-" } }));
    await send(s.guest(shared.token, "/files/a.png", { method: "HEAD" }));
    await send(s.guest(shared.token, "/renditions/thumb-1024"));
    await send(s.guest(shared.token, "/files/gibts-nicht.png"));
    for (const suffix of ROUTES) await send(s.guest(unknown, suffix));
    await send(s.app.request(`/s/${shared.token}`));
    await send(s.app.request(`/s/${unknown}`));

    const lines = log
      .trim()
      .split("\n")
      .map(
        (l) => JSON.parse(l) as { level: number; path?: string; status?: number; reason?: string },
      );
    const statuses = lines.map((l) => l.status).sort();
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 206, 304, 404, 404, 404, 404, 416]);
    for (const secret of [shared.token, unknown]) {
      expect(log).not.toContain(secret);
      expect(log).not.toContain(secret.slice(0, 16));
      for (const body of bodies) expect(body).not.toContain(secret.slice(0, 16));
    }
    expect(lines.map((l) => l.path)).toContain("/api/v1/shared/[redacted]/files/a.png");
    expect(lines.map((l) => l.path)).toContain("/api/v1/shared/[redacted]/renditions/thumb-1024");
    expect(lines.map((l) => l.path)).toContain("/api/v1/shared/[redacted]");
    expect(lines.map((l) => l.path)).toContain("/s/[redacted]");
    // Ungültige Links: warn mit Grund; die unbekannte Datei eines gültigen Links bleibt ein gewöhnliches 404.
    const invalid = lines.filter((l) => l.reason === "share_link_invalid");
    expect(invalid).toHaveLength(3);
    for (const line of invalid) expect(line.level).toBe(40);
    const missing = lines.find((l) => l.path === "/api/v1/shared/[redacted]/files/gibts-nicht.png");
    expect(missing).toMatchObject({ level: 30, status: 404 });
  });
});

describe("last_accessed_at, sonst keine Spur", () => {
  /** Inhalt aller Tabellen je Name. */
  function dump(db: App["db"]) {
    const tables = db.$client
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as { name: string }[];
    return Object.fromEntries(
      tables.map(({ name }) => [name, db.$client.prepare(`SELECT * FROM "${name}"`).all()]),
    );
  }

  test("nur GET /shared/{token} setzt ihn, höchstens einmal pro Minute; nichts sonst schreibt", async () => {
    const t0 = new Date("2030-01-01T00:00:00Z").getTime();
    vi.useFakeTimers({ toFake: ["Date"], now: t0 });
    const webDir = mkdtempSync(join(tmpdir(), "kiste-web-"));
    writeFileSync(join(webDir, "index.html"), "<!doctype html><title>Kiste</title>");
    const s = await seed({ webDir });
    const shared = await s.picture();
    const accessed = () =>
      (
        s.db.$client
          .prepare("SELECT last_accessed_at FROM share_links WHERE id = ?")
          .get(shared.id) as {
          last_accessed_at: number | null;
        }
      ).last_accessed_at;

    const before = dump(s.db);
    expect((await s.guest(shared.token, "/files/a.png")).status).toBe(200);
    expect((await s.guest(shared.token, "/files/a.png", { method: "HEAD" })).status).toBe(200);
    expect((await s.guest(shared.token, "/renditions/thumb-1024")).status).toBe(200);
    expect((await s.guest(shared.token, "/files/gibts-nicht.png")).status).toBe(404);
    expect((await s.guest("unbekannt")).status).toBe(404);
    expect((await s.app.request(`/s/${shared.token}`)).status).toBe(200);
    expect(dump(s.db)).toEqual(before);
    expect(accessed()).toBeNull();

    vi.setSystemTime(t0 + 1000);
    expect((await s.guest(shared.token)).status).toBe(200);
    expect(accessed()).toBe(t0 + 1000);
    const after = dump(s.db);
    // Außer `last_accessed_at` ist alles gleich, auch das Audit-Log.
    expect({
      ...after,
      share_links: (after.share_links as Record<string, unknown>[]).map((r) => ({
        ...r,
        last_accessed_at: null,
      })),
    }).toEqual(before);

    vi.setSystemTime(t0 + 1000 + 59_000);
    expect((await s.guest(shared.token)).status).toBe(200);
    expect(accessed()).toBe(t0 + 1000);
    vi.setSystemTime(t0 + 1000 + 60_000);
    expect((await s.guest(shared.token)).status).toBe(200);
    expect(accessed()).toBe(t0 + 61_000);
  });
});

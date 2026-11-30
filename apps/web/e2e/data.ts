// Testdaten über die API, wie ein Agent oder die CLI sie anlegen würde (Bearer-Token des Test-Servers).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createKisteClient, type ShareLinkCreated, unwrap } from "@kiste/api";
import { CANDIDATES_PER_REQUEST, PREVIEW_GLB_KIND, slugify } from "@kiste/core";
import type { Anchor } from "@kiste/core/anchors";
import { openDb } from "@kiste/core/db";
import { type BrowserContext, expect, type Page } from "@playwright/test";
import { ADMIN_TOKEN, originOf } from "./fixtures.ts";
import { png } from "./png.ts";

/** Zugangsdaten des ersten Admins nur für den Wegwerf-Server eines Tests. */
export const ADMIN = { name: "E2E Admin", handle: "e2e-admin", password: "e2e-password-1234" };

/**
 * ComfyUI-Bild aus den Core-Tests. Der Prompt in seinen Metadaten („lowpoly spaceship hull, orange paint,
 * studio light“) landet per Job in der Suche; Thumbnails entstehen ebenfalls per Job.
 */
export const COMFY_PNG = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/comfyui.png", import.meta.url)),
);

/** Quader 2 m × 1 m × 0,5 m aus 12 Dreiecken (glTF-Binary) aus den Core-Tests. */
export const BOX_GLB = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/box.glb", import.meta.url)),
);

/**
 * `box.glb` und darüber seine Kollisionsform `Rumpf-convcolonly` (Godot: konvexe Kollision, nicht gezeichnet), um 10 %
 * größer, aus den Core-Tests (#272).
 */
export const COLLISION_GLB = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/collision.glb", import.meta.url)),
);

/** Eine halbe Sekunde Ton (440 Hz, Mono, 8 kHz) als WAV und als FLAC aus den Core-Tests (#274), je rund 8 KB. */
export const TONE_WAV = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/tone.wav", import.meta.url)),
);
export const TONE_FLAC = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/tone.flac", import.meta.url)),
);
/** Eine Sekunde Video (WebM, 64 × 64, 30 fps, Farbverlauf Rot → Blau), mit Blender gerendert, rund 3 KB. */
export const CLIP_WEBM = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/clip.webm", import.meta.url)),
);
/** Hochkant-Video (72 × 128, also 9:16, sechs Bilder in einer Sekunde, VP9), gerendert mit Blender. */
export const PORTRAIT_WEBM = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/portrait.webm", import.meta.url)),
);
/** Querformat-Video (128 × 72, also 16:9, sonst wie `PORTRAIT_WEBM`). */
export const LANDSCAPE_WEBM = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/landscape.webm", import.meta.url)),
);
/**
 * Sprite-Sheet aus den Core-Tests (#277): 64 × 64 Pixel, 4 × 4 Frames zu 16 × 16, Frame i in der Farbe
 * Rot (i mod 4)·80 + 15, Grün ⌊i / 4⌋·80 + 15, Blau 128 (`spriteColor`), mit 2 Pixeln durchsichtigem Rand je Frame.
 */
export const SPRITE_PNG = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/sprite-4x4.png", import.meta.url)),
);
export const spriteColor = (i: number) => [(i % 4) * 80 + 15, Math.floor(i / 4) * 80 + 15, 128];
/**
 * Sprite-Sheet mit nicht-quadratischen Zellen aus den Core-Tests (#280): 64 × 32 Pixel, 2 × 2 Frames zu 32 × 16, jeder
 * bis an den Rand deckend in einer Farbe aus `SPRITE_WIDE_COLORS`.
 */
export const SPRITE_WIDE_PNG = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/sprite-32x16.png", import.meta.url)),
);
export const SPRITE_WIDE_COLORS = [
  [230, 40, 40],
  [40, 200, 40],
  [40, 80, 230],
  [230, 200, 30],
];

/**
 * `box.glb` als `.gltf` mit allem eingebettet, wie Blender es mit „glTF Embedded“ schreibt: der Buffer als
 * `data:`-URI und ein PNG als Textur aus einem Buffer-View (der Loader macht daraus eine `blob:`-Adresse).
 */
export function embeddedBoxGltf(texture: Uint8Array) {
  const jsonLength = BOX_GLB.readUInt32LE(12);
  const gltf = JSON.parse(BOX_GLB.subarray(20, 20 + jsonLength).toString("utf8"));
  const binStart = 20 + jsonLength + 8; // hinter dem Chunk-Kopf des BIN-Chunks
  const bin = BOX_GLB.subarray(binStart, binStart + gltf.buffers[0].byteLength);
  const imageOffset = Math.ceil(bin.length / 4) * 4;
  const buffer = Buffer.concat([bin, Buffer.alloc(imageOffset - bin.length), texture]);
  gltf.buffers[0] = {
    byteLength: buffer.length,
    uri: `data:application/octet-stream;base64,${buffer.toString("base64")}`,
  };
  gltf.bufferViews.push({ buffer: 0, byteOffset: imageOffset, byteLength: texture.length });
  gltf.images = [{ bufferView: gltf.bufferViews.length - 1, mimeType: "image/png" }];
  gltf.textures = [{ source: 0 }];
  gltf.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 0 };
  return JSON.stringify(gltf);
}

/**
 * Ein Quader von 2 m × 1 m × 0,5 m aus 12 Dreiecken als glTF-Binary mit dem Knoten `Hull_Aft`. Anders als `box.glb`, dessen
 * Dreiecke nach innen laufen (man sieht dort die Innenseiten der hinteren Wände), zeigen seine Flächen nach außen: Die
 * Vorderseite verdeckt die Rückseite, wie bei jedem geschlossenen Modell. `variant` steht nur im Feld `generator` der Datei:
 * Es ändert nichts am Bild, aber die Datei (und ihr Hash) ist eine andere, wie bei den Kandidaten eines Laufs.
 */
export function outwardBoxGlb(variant = 0) {
  const positions = [
    [-1, -0.5, -0.25],
    [1, -0.5, -0.25],
    [1, 0.5, -0.25],
    [-1, 0.5, -0.25],
    [-1, -0.5, 0.25],
    [1, -0.5, 0.25],
    [1, 0.5, 0.25],
    [-1, 0.5, 0.25],
  ].flat();
  // Je Seite zwei Dreiecke, von außen gesehen gegen den Uhrzeigersinn: +Z, −Z, +X, −X, +Y, −Y.
  const indices = [
    [4, 5, 6, 4, 6, 7],
    [1, 0, 3, 1, 3, 2],
    [5, 1, 2, 5, 2, 6],
    [0, 4, 7, 0, 7, 3],
    [3, 7, 6, 3, 6, 2],
    [0, 1, 5, 0, 5, 4],
  ].flat();
  const bin = Buffer.alloc(positions.length * 4 + indices.length * 2);
  for (const [i, value] of positions.entries()) bin.writeFloatLE(value, i * 4);
  for (const [i, value] of indices.entries())
    bin.writeUInt16LE(value, positions.length * 4 + i * 2);
  const json = JSON.stringify({
    asset: { version: "2.0", generator: `kiste-e2e ${variant}` },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Hull_Aft", mesh: 0 }],
    meshes: [
      { name: "Hull_Aft", primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] },
    ],
    materials: [
      { pbrMetallicRoughness: { baseColorFactor: [0.8, 0.45, 0.2, 1], metallicFactor: 0 } },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 8,
        type: "VEC3",
        min: [-1, -0.5, -0.25],
        max: [1, 0.5, 0.25],
      },
      { bufferView: 1, componentType: 5123, count: indices.length, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.length * 4, target: 34962 },
      {
        buffer: 0,
        byteOffset: positions.length * 4,
        byteLength: indices.length * 2,
        target: 34963,
      },
    ],
    buffers: [{ byteLength: bin.length }],
  });
  const chunk = (type: string, body: Buffer, pad: number) => {
    const padded = Buffer.concat([body, Buffer.alloc((4 - (body.length % 4)) % 4, pad)]);
    const head = Buffer.alloc(8);
    head.writeUInt32LE(padded.length, 0);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, padded]);
  };
  const body = Buffer.concat([chunk("JSON", Buffer.from(json), 0x20), chunk("BIN\0", bin, 0)]);
  const head = Buffer.alloc(12);
  head.write("glTF", 0, "latin1");
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + body.length, 8);
  return Buffer.concat([head, body]);
}

/** Richtet den ersten Admin per API ein; die Antwort setzt das Session-Cookie im Browser der Seite. */
export async function setupAdmin(page: Page) {
  const res = await page.request.post("/api/v1/setup", {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    data: ADMIN,
  });
  expect(res.status()).toBe(201);
}

/**
 * Die Werkzeuge des Seeds. Mit dem Admin-Token (Standard) entsteht alles ohne Benutzer; mit dem Token eines Agenten
 * (`seedAsAgent`) hat es ihn als Urheber, und nur so gibt es Fragen auf dem Start (`GET /inbox`).
 */
export function seed(baseUrl: string, token = ADMIN_TOKEN) {
  const client = createKisteClient({ baseUrl, token });

  async function createAsset(
    project: string,
    name: string,
    file: { path: string; data: Blob },
    tags: string[] = [],
  ) {
    const blob = await client.uploadBlob(file.data);
    const asset = unwrap(
      await client.api.POST("/assets", {
        body: {
          project,
          name,
          version: { files: [{ path: file.path, sha256: blob.sha256, role: "main" }] },
        },
      }),
    );
    if (tags.length > 0) {
      await client.api.PUT("/assets/{id}/tags", {
        params: { path: { id: asset.id } },
        body: { tags },
      });
    }
    return asset;
  }

  /**
   * Legt ein Set an und füllt es mit `n` Kandidaten, deren Hauptdatei `file(i, slug)` liefert (`i` zählt von 1). `target`
   * ist das Ziel des Sets (Ref oder ID eines Assets), ohne Angabe hat es keins; `raw` macht es zum Rohmaterial-Set
   * (ADR 0021).
   */
  async function fillCandidateSet(
    project: string,
    name: string,
    n: number,
    file: (
      i: number,
      slug: string,
    ) => Promise<{ path: string; data: Blob; metadata?: Record<string, unknown> }>,
    { target, raw }: { target?: string; raw?: boolean } = {},
  ) {
    const slug = slugify(name);
    const set = unwrap(
      await client.api.POST("/projects/{project}/candidate-sets", {
        params: { path: { project } },
        body: { name, target, raw, provenance: { tool: "comfyui", workflow: `${slug}.json` } },
      }),
    );
    const inputs = await Promise.all(
      Array.from({ length: n }, async (_, k) => {
        const i = k + 1;
        const { path, data, metadata } = await file(i, slug);
        const blob = await client.uploadBlob(data);
        return {
          files: [{ path, sha256: blob.sha256, role: "main" as const }],
          metadata,
          provenance: { seed: 1000 + i, prompt: `${name} variante ${i}` },
        };
      }),
    );
    const candidates = [];
    for (let k = 0; k < inputs.length; k += CANDIDATES_PER_REQUEST) {
      const added = unwrap(
        await client.api.POST("/candidate-sets/{id}/candidates", {
          params: { path: { id: set.id } },
          body: { candidates: inputs.slice(k, k + CANDIDATES_PER_REQUEST) },
        }),
      );
      candidates.push(...added.items);
    }
    return { set, candidates };
  }

  /** `createCandidateSet` des Ergebnisses; auch `createRawCandidateSet` nutzt es. */
  const createCandidateSet = (
    project: string,
    name: string,
    n: number,
    options?: { target?: string; raw?: boolean },
  ) =>
    fillCandidateSet(
      project,
      name,
      n,
      async (i, slug) => ({
        path: `${slug}_${i}.png`,
        // Eigene Farbe je Kandidat; das erste Pixel trägt die Nummer, damit jeder Kandidat ein eigener Blob ist.
        data: new Blob(
          [
            png(64, 48, (x, y) =>
              x === 0 && y === 0
                ? [i % 256, Math.floor(i / 256) % 256, 0, 255]
                : [(i * 47) % 256, (i * 101) % 256, 160, 255],
            ),
          ],
          { type: "image/png" },
        ),
      }),
      options,
    );

  /**
   * Setzt den Favoriten des Agenten (ADR 0020, `PUT /candidate-sets/{id}/favorite`): Er wird die Wahl und die aktuelle
   * Version des Ziels. Nur mit dem Token eines Agenten (`seedAsAgent`); sonst 403 `agent_only`.
   */
  async function setFavorite(setId: string, number: number) {
    return unwrap(
      await client.api.PUT("/candidate-sets/{id}/favorite", {
        params: { path: { id: setId } },
        body: { number },
      }),
    );
  }

  /**
   * Meldet eine gebaute Version (ADR 0021, `PUT /candidate-sets/{id}/built`): Aus Kandidat `number` eines Rohmaterial-Sets
   * ist Version `version` des Ziels entstanden (ohne Angabe die aktuelle); ohne Ziel nennt `asset` eines. Nur mit dem
   * Token eines Agenten (`seedAsAgent`).
   */
  const setBuilt = (
    setId: string,
    number: number,
    options: { asset?: string; version?: number } = {},
  ) => client.setBuilt(setId, { number, ...options });

  return {
    client,
    /** Asset mit einer beliebigen Hauptdatei; der Asset-Typ folgt aus ihrem MIME-Typ (`file.data.type`). */
    createFile: createAsset,
    async createProject(name: string) {
      return unwrap(await client.api.POST("/projects", { body: { name } }));
    },
    /** Agent (eigene Identität ohne Passwort); er steht danach in der Seitenleiste. */
    async createAgent(handle: string, name: string) {
      return unwrap(await client.api.POST("/agents", { body: { handle, name } }));
    },
    /** Bild mit ComfyUI-Metadaten: nach den Jobs mit Thumbnail und durchsuchbarem Prompt. */
    createImage: (project: string, name: string, tags?: string[]) =>
      createAsset(
        project,
        name,
        { path: `${name.toLowerCase()}.png`, data: new Blob([COMFY_PNG], { type: "image/png" }) },
        tags,
      ),
    /** Weitere Version eines Assets (wird zur aktuellen): dasselbe ComfyUI-Bild unter anderem Dateinamen. */
    addImageVersion: (assetId: string, path: string, note: string) =>
      client.uploadVersion(
        assetId,
        [{ path, data: new Blob([COMFY_PNG], { type: "image/png" }) }],
        { note },
      ),
    createNote: (project: string, name: string, tags?: string[]) =>
      createAsset(
        project,
        name,
        { path: `${name.toLowerCase()}.txt`, data: new Blob(["Notiz"], { type: "text/plain" }) },
        tags,
      ),
    /** box.glb als Hauptdatei; nach dem Job stehen Polycount und Bounding Box in den Metadaten. */
    createBox: (project: string, name: string) =>
      createAsset(project, name, {
        path: `${name.toLowerCase()}.glb`,
        data: new Blob([BOX_GLB], { type: "model/gltf-binary" }),
      }),
    /** `COLLISION_GLB` als Hauptdatei: Viewer und Kennzahlen zeigen nur den Quader, die Kollisionsform ist ausgeblendet. */
    createCollisionBox: (project: string, name: string) =>
      createAsset(project, name, {
        path: `${name.toLowerCase()}.glb`,
        data: new Blob([COLLISION_GLB], { type: "model/gltf-binary" }),
      }),
    /** `outwardBoxGlb` als Hauptdatei (Knoten `Hull_Aft`, Flächen nach außen); Polycount und Bounding Box wie bei `createBox`. */
    createHull: (project: string, name: string) =>
      createAsset(project, name, {
        path: `${name.toLowerCase()}.glb`,
        data: new Blob([outwardBoxGlb()], { type: "model/gltf-binary" }),
      }),
    /** Wie `createBox`, aber als `.gltf` mit eingebettetem Buffer und eingebetteter Textur (`embeddedBoxGltf`). */
    createEmbeddedBox: (project: string, name: string) =>
      createAsset(project, name, {
        path: `${name.toLowerCase()}.gltf`,
        data: new Blob(
          [
            embeddedBoxGltf(
              png(8, 8, (x, y) => ((x + y) % 2 ? [255, 120, 0, 255] : [30, 30, 30, 255])),
            ),
          ],
          { type: "model/gltf+json" },
        ),
      }),
    /**
     * Wie aus Blender: `.blend` als Hauptdatei, dazu box.glb als mitgelieferte 3D-Vorschau (Rendition
     * `preview-glb`). Der Inhalt der `.blend` ist nur ein Platzhalter; niemand liest ihn.
     */
    async createBlendWithPreview(project: string, name: string) {
      const blend = await client.uploadBlob(
        new Blob(["BLENDER-v400 placeholder"], { type: "application/x-blender" }),
      );
      const preview = await client.uploadBlob(new Blob([BOX_GLB], { type: "model/gltf-binary" }));
      const asset = unwrap(
        await client.api.POST("/assets", {
          body: {
            project,
            name,
            version: {
              files: [{ path: `${name.toLowerCase()}.blend`, sha256: blend.sha256, role: "main" }],
              renditions: [{ kind: PREVIEW_GLB_KIND, sha256: preview.sha256 }],
            },
          },
        }),
      );
      return { asset, previewSha256: preview.sha256 };
    },
    /**
     * Kommentar zur aktuellen (oder per `version` gewählten) Version, oder Antwort auf einen Wurzelkommentar
     * (`parentId`), auf Wunsch mit einem Ort (`anchor`). Er entsteht mit dem Admin-Token und hat daher keinen Autor.
     */
    async createComment(
      assetId: string,
      body: string,
      options: { version?: number; parentId?: string; anchor?: Anchor } = {},
    ) {
      return unwrap(
        await client.api.POST("/assets/{id}/comments", {
          params: { path: { id: assetId } },
          body: { body, ...options },
        }),
      );
    },
    /** Die Kommentare eines Assets, älteste zuerst (mit Ort und Zustand), z. B. um gesetzte Punkte zu prüfen. */
    async comments(assetId: string) {
      return unwrap(
        await client.api.GET("/assets/{id}/comments", { params: { path: { id: assetId } } }),
      ).items;
    },
    /**
     * Kandidaten-Set wie aus einem ComfyUI-Lauf mit `n` Bildern (64 × 48): je Kandidat ein eigenes PNG mit eigener
     * Farbe, Seed `1000 + i` und Prompt `<name> variante <i>` in der Herkunft, der Workflow als gemeinsame Herkunft.
     * Thumbnails entstehen per Job. Mehr als `CANDIDATES_PER_REQUEST` Kandidaten gehen in mehreren Requests. `target`
     * gibt dem Set ein Ziel (Ref oder ID), ohne dass ein Favorit nötig ist; `raw` macht es zum Rohmaterial-Set.
     */
    createCandidateSet,
    /**
     * Rohmaterial-Set eines Agenten (ADR 0021) wie `createCandidateSet` mit `raw` und dem Ziel `target` (Ref oder ID):
     * Aus Kandidat 1 hat der Agent die aktuelle Version des Ziels gebaut, meldet sie mit `set_built` und macht #1 dann zum
     * Favoriten (ohne Kopie). Die anderen Kandidaten sind nicht gebaut. Nur mit dem Token eines Agenten (`seedAsAgent`).
     */
    async createRawCandidateSet(project: string, name: string, n: number, target: string) {
      const created = await createCandidateSet(project, name, n, { target, raw: true });
      await setBuilt(created.set.id, 1);
      await setFavorite(created.set.id, 1);
      return created;
    },
    /** Wie `createCandidateSet`, aber die Bilder sind 4:1, also viel breiter als die Kachel (4:3). */
    createWideCandidateSet: (project: string, name: string, n: number) =>
      fillCandidateSet(project, name, n, async (i, slug) => ({
        path: `${slug}_${i}.png`,
        data: new Blob([png(800, 200, (x) => [(x + i * 47) % 256, 60, 160, 255])], {
          type: "image/png",
        }),
      })),
    /**
     * Wie `createCandidateSet`, aber mit Modellen: je Kandidat `outwardBoxGlb` als Hauptdatei, alle gleich im Bild und
     * jeder eine eigene Datei (`variant`). Gleiche Modelle bei gleicher Kamera zeigen gleiche Bilder; so fällt auf, wenn
     * eine Karte ihrer Kamera nicht folgt.
     */
    createModelCandidateSet: (project: string, name: string, n: number) =>
      fillCandidateSet(project, name, n, async (i, slug) => ({
        path: `${slug}_${i}.glb`,
        data: new Blob([outwardBoxGlb(i)], { type: "model/gltf-binary" }),
      })),
    /**
     * Kandidaten-Set eines Sound-Laufs: Kandidat 1 ist `TONE_WAV` (`audio/wav`), Kandidat 2 `TONE_FLAC` ohne Typ (wie ein
     * Upload, für den Windows keinen nennt: `application/octet-stream`; Audio wird es an der Endung). Ohne Thumbnails.
     * `target` gibt dem Set ein Ziel (Ref oder ID).
     */
    createAudioCandidateSet: (project: string, name: string, options?: { target?: string }) =>
      fillCandidateSet(
        project,
        name,
        2,
        async (i, slug) =>
          i === 1
            ? { path: `${slug}_1.wav`, data: new Blob([TONE_WAV], { type: "audio/wav" }) }
            : { path: `${slug}_2.flac`, data: new Blob([TONE_FLAC]) },
        options,
      ),
    /** Ton als Asset: `TONE_WAV` als Hauptdatei (`<name>.wav`, kleingeschrieben). */
    createAudio: (project: string, name: string) =>
      createAsset(project, name, {
        path: `${name.toLowerCase()}.wav`,
        data: new Blob([TONE_WAV], { type: "audio/wav" }),
      }),
    /**
     * Set mit drei Kandidaten aus dem Sprite-Sheet `SPRITE_PNG`: 1 und 2 mit `metadata.spritesheet` (4 × 4, 4 fps, damit
     * ein Test jeden Frame sieht), 3 ohne Raster.
     */
    createSpriteCandidateSet: (project: string, name: string) =>
      fillCandidateSet(project, name, 3, async (i, slug) => ({
        path: `${slug}_${i}.png`,
        data: new Blob([SPRITE_PNG], { type: "image/png" }),
        metadata: i < 3 ? { spritesheet: { columns: 4, rows: 4, fps: 4 } } : undefined,
      })),
    /** Set mit zwei Kandidaten aus `SPRITE_WIDE_PNG`, beide mit `metadata.spritesheet` (2 × 2, Zellen 32 × 16, 2 fps). */
    createWideSpriteCandidateSet: (project: string, name: string) =>
      fillCandidateSet(project, name, 2, async (i, slug) => ({
        path: `${slug}_${i}.png`,
        data: new Blob([SPRITE_WIDE_PNG], { type: "image/png" }),
        metadata: { spritesheet: { columns: 2, rows: 2, fps: 2 } },
      })),
    setFavorite,
    setBuilt,
    /** Ein Kandidaten-Set mit seinen Kandidaten (Favorit, Wahl, Ziel, Entscheidung, Behalten, Thumbnails). */
    async candidateSet(id: string) {
      return unwrap(
        await client.api.GET("/candidate-sets/{id}", {
          params: { path: { id }, query: { limit: 200 } },
        }),
      );
    },
    /** Die Versionen eines Assets mit ihren Metadaten, z. B. um auf das Auslesen zu warten. */
    async versions(assetId: string) {
      return unwrap(
        await client.api.GET("/assets/{id}/versions", { params: { path: { id: assetId } } }),
      ).items;
    },
    /** Treffer der Suche (`GET /search`), z. B. um auf die Hintergrund-Jobs zu warten. */
    async search(query: Record<string, string>) {
      return unwrap(await client.api.GET("/search", { params: { query } })).items;
    },
    /** Setzt den Status einer Version (Agenten nur `draft` und `review`). */
    async setStatus(assetId: string, number: number, status: "draft" | "review") {
      return unwrap(
        await client.api.POST("/assets/{id}/versions/{n}/status", {
          params: { path: { id: assetId, n: number } },
          body: { status },
        }),
      );
    },
    /** Erledigt einen Thread, optional mit der Version, die ihn behebt (so meldet ein Agent „behoben“). */
    async resolveComment(commentId: string, version?: number) {
      return unwrap(
        await client.api.POST("/comments/{id}/resolve", {
          params: { path: { id: commentId } },
          body: { version },
        }),
      );
    },
    /** Die Kommentare eines Assets, älteste zuerst (heißt `commentsOf`, damit es nicht mit anderen Helfern kollidiert). */
    async commentsOf(assetId: string) {
      return unwrap(
        await client.api.GET("/assets/{id}/comments", { params: { path: { id: assetId } } }),
      ).items;
    },
  };
}

/**
 * Legt einen Agenten mit einem Token an (Lesen, Schreiben, Kommentieren) und liefert die Werkzeuge des Seeds in seinem
 * Namen: Was er anlegt, hat ihn als Urheber, wie bei ComfyUI oder der CLI.
 */
export async function seedAsAgent(baseUrl: string, handle: string, name: string) {
  const admin = seed(baseUrl);
  const agent = await admin.createAgent(handle, name);
  const { token } = unwrap(
    await admin.client.api.POST("/agents/{id}/tokens", {
      params: { path: { id: agent.id } },
      body: { name: "e2e", scopes: ["read", "write", "comment"] },
    }),
  );
  return { agent, ...seed(baseUrl, token) };
}

/**
 * Die Werkzeuge des Seeds im Namen des angemeldeten Menschen (ein Token des Benutzers der Sitzung des Browsers): Was sie
 * anlegen, kommentieren oder markieren, hat ihn als Urheber, anders als mit dem Admin-Token. So entsteht etwa der Thread,
 * den ein Agent später als erledigt meldet (Frage auf dem Start, `fix_reported`).
 */
export async function seedAsHuman(page: Page, baseUrl: string) {
  const res = await page.request.post("/api/v1/tokens", {
    headers: { Origin: new URL(baseUrl).origin },
    data: { name: "e2e", scopes: ["read", "write", "comment"] },
  });
  expect(res.status()).toBe(201);
  return seed(baseUrl, ((await res.json()) as { token: string }).token);
}

/**
 * Eine Frage „Behebt dein Feedback“ (`fix_reported`): Der angemeldete Mensch (`human`, siehe `seedAsHuman`) kommentiert
 * Version `on` (ohne Angabe `fixed`), und der Agent meldet den Thread in Version `fixed` als erledigt. Eine Version, die
 * nur in Prüfung ist, ist keine Frage (ADR 0021).
 */
export async function reportFix(
  human: ReturnType<typeof seed>,
  agent: ReturnType<typeof seed>,
  assetId: string,
  fixed: number,
  { on = fixed, body = "Please fix the colors." }: { on?: number; body?: string } = {},
) {
  const thread = await human.createComment(assetId, body, { version: on });
  await agent.resolveComment(thread.id, fixed);
  return thread;
}

/**
 * Legt einen Gast-Link mit der Session von `context` an (nur Menschen mit Session dürfen das, ADR 0019); der Header
 * `Origin` ist nötig, sonst lehnt der CSRF-Schutz das `POST` mit Cookie ab. `token` ist der letzte Teil von `url`.
 */
export async function createGuestLink(
  context: BrowserContext,
  assetId: string,
  options: { version?: number; expiresInDays?: number; label?: string } = {},
): Promise<ShareLinkCreated & { token: string }> {
  const res = await context.request.post("/api/v1/share-links", {
    headers: { Origin: originOf(context) },
    data: { assetId, ...options },
  });
  expect(res.status(), "Gast-Link anlegen").toBe(201);
  const link = (await res.json()) as ShareLinkCreated;
  return { ...link, token: new URL(link.url).pathname.split("/").at(-1) ?? "" };
}

/** Widerruft einen Gast-Link mit der Session von `context` (wie in der Linkliste am Asset). */
export async function revokeGuestLink(context: BrowserContext, id: string) {
  const res = await context.request.post(`/api/v1/share-links/${id}/revoke`, {
    headers: { Origin: originOf(context) },
  });
  expect(res.ok(), "Gast-Link widerrufen").toBe(true);
}

/**
 * Lässt einen Gast-Link ablaufen, ohne zu warten: `expires_at` direkt in der Datenbank des Test-Servers in die
 * Vergangenheit. SQLite im WAL-Modus verträgt den zweiten Schreiber neben dem Server; der löst den Link je Request auf.
 */
export function expireGuestLink(dataDir: string, id: string) {
  const db = openDb(dataDir);
  try {
    const changed = db.$client
      .prepare("UPDATE share_links SET expires_at = ? WHERE id = ?")
      .run(Date.now() - 60_000, id).changes;
    expect(changed, "abgelaufener Gast-Link").toBe(1);
  } finally {
    db.$client.close();
  }
}

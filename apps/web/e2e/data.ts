// Testdaten über die API, wie ein Agent oder die CLI sie anlegen würde (Bearer-Token des Test-Servers).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createKisteClient, unwrap } from "@kiste/api";
import { CANDIDATES_PER_REQUEST, PREVIEW_GLB_KIND, type ProjectRole, slugify } from "@kiste/core";
import type { Anchor } from "@kiste/core/anchors";
import { getProject, openDb, schema, setMember } from "@kiste/core/db";
import { expect, type Page } from "@playwright/test";
import { ADMIN_TOKEN } from "./fixtures.ts";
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

/** Zugangsdaten eines Menschen ohne Admin-Rechte (siehe `createMember`): dasselbe Passwort wie der Admin. */
export const MEMBER = { name: "E2E Member", handle: "e2e-member", password: ADMIN.password };
const MEMBER_ID = "e2e-member";

/** Eine Mitgliedschaft für `createMember`: Projekt per Slug, Rolle darin. */
export type Membership = { project: string; role: ProjectRole };

/**
 * Legt einen zweiten Menschen ohne Admin-Rechte an, direkt in der Datenbank des Test-Servers: Die API kennt bis zur
 * Benutzerverwaltung (M5) nur den ersten Admin. Er bekommt das Passwort des Admins (der Hash wird kopiert, `setupAdmin`
 * muss vorher gelaufen sein) und die Mitgliedschaften aus `memberships` (die Projekte müssen schon da sein). SQLite im
 * WAL-Modus verträgt den zweiten Schreiber neben dem Server. Mit `person` entsteht statt `MEMBER` ein weiterer Mensch
 * (ID gleich Handle, dasselbe Passwort). Zwischenstand, bis Einladungen ihn ersetzen (#197, #198).
 */
export function createMember(
  dataDir: string,
  memberships: Membership[] = [],
  person: { handle: string; name: string } = MEMBER,
) {
  const id = person === MEMBER ? MEMBER_ID : person.handle;
  const db = openDb(dataDir);
  try {
    const admin = db
      .select()
      .from(schema.users)
      .all()
      .find((user) => user.handle === ADMIN.handle);
    expect(admin?.passwordHash).toBeTruthy();
    db.insert(schema.users)
      .values({
        id,
        handle: person.handle,
        name: person.name,
        kind: "human",
        passwordHash: admin?.passwordHash,
        isAdmin: false,
      })
      .run();
    for (const { project, role } of memberships) {
      setMember(db, { projectId: getProject(db, project).id, userId: id, role });
    }
  } finally {
    db.$client.close();
  }
}

/**
 * Ändert die Rolle des Menschen aus `createMember` im Projekt (Slug), wie ein Admin es täte; der Server löst die Rolle je
 * Request auf und kennt sie ab der nächsten Anfrage. Zwischenstand wie `createMember`.
 */
export function setMemberRole(dataDir: string, project: string, role: ProjectRole) {
  const db = openDb(dataDir);
  try {
    setMember(db, { projectId: getProject(db, project).id, userId: MEMBER_ID, role });
  } finally {
    db.$client.close();
  }
}

/**
 * Die Werkzeuge des Seeds. Mit dem Admin-Token (Standard) entsteht alles ohne Benutzer; mit dem Token eines Agenten
 * (`seedAsAgent`) hat es ihn als Urheber, und nur so gibt es etwas im Eingang.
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

  /** Legt ein Set an und füllt es mit `n` Kandidaten, deren Hauptdatei `file(i, slug)` liefert (`i` zählt von 1). */
  async function fillCandidateSet(
    project: string,
    name: string,
    n: number,
    file: (i: number, slug: string) => Promise<{ path: string; data: Blob }>,
  ) {
    const slug = slugify(name);
    const set = unwrap(
      await client.api.POST("/projects/{project}/candidate-sets", {
        params: { path: { project } },
        body: { name, provenance: { tool: "comfyui", workflow: `${slug}.json` } },
      }),
    );
    const inputs = await Promise.all(
      Array.from({ length: n }, async (_, k) => {
        const i = k + 1;
        const { path, data } = await file(i, slug);
        const blob = await client.uploadBlob(data);
        return {
          files: [{ path, sha256: blob.sha256, role: "main" as const }],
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
     * Thumbnails entstehen per Job. Mehr als `CANDIDATES_PER_REQUEST` Kandidaten gehen in mehreren Requests.
     */
    createCandidateSet: (project: string, name: string, n: number) =>
      fillCandidateSet(project, name, n, async (i, slug) => ({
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
    /** Markiert Kandidaten eines Sets (z. B. als Favoriten), ohne sie im Raster anzuklicken. */
    async markCandidates(setId: string, ids: string[], mark: "none" | "favorite" | "rejected") {
      return unwrap(
        await client.api.PATCH("/candidate-sets/{id}/candidates", {
          params: { path: { id: setId } },
          body: { ids, mark },
        }),
      ).items;
    },
    /** Ein Kandidaten-Set mit seinen Kandidaten (Markierungen, Übernahme, Thumbnails), optional nur mit einer Markierung. */
    async candidateSet(id: string, mark?: "none" | "favorite" | "rejected") {
      return unwrap(
        await client.api.GET("/candidate-sets/{id}", {
          params: { path: { id }, query: { mark, limit: 200 } },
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

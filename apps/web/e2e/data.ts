// Test data through the API, the way an agent or the CLI would create it (bearer token of the test server).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CANDIDATES_PER_REQUEST, PREVIEW_GLB_KIND, slugify } from "@kiste/core";
import type { Anchor } from "@kiste/core/anchors";
import { openDb } from "@kiste/core/db";
import { type BrowserContext, expect, type Page } from "@playwright/test";
import { createKisteClient, type ShareLinkCreated, unwrap } from "@quirkfish/kiste-api";
import { ADMIN_TOKEN, originOf } from "./fixtures.ts";
import { png } from "./png.ts";

/** Credentials of the first admin, only for a test's throwaway server. */
export const ADMIN = { name: "E2E Admin", handle: "e2e-admin", password: "e2e-password-1234" };

/**
 * ComfyUI image from the core tests. A job puts the prompt from its metadata ("lowpoly spaceship hull, orange paint,
 * studio light") into the search; thumbnails are made by a job as well.
 */
export const COMFY_PNG = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/comfyui.png", import.meta.url)),
);

/** Box of 2 m × 1 m × 0.5 m made of 12 triangles (glTF binary) from the core tests. */
export const BOX_GLB = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/box.glb", import.meta.url)),
);

/**
 * `box.glb` plus its collision shape `Rumpf-convcolonly` (Godot: convex collision, not drawn), 10 % larger, from the
 * core tests.
 */
export const COLLISION_GLB = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/collision.glb", import.meta.url)),
);

/** Half a second of tone (440 Hz, mono, 8 kHz) as WAV and as FLAC from the core tests, about 8 KB each. */
export const TONE_WAV = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/tone.wav", import.meta.url)),
);
export const TONE_FLAC = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/tone.flac", import.meta.url)),
);
/** One second of video (WebM, 64 × 64, 30 fps, gradient red → blue), rendered with Blender, about 3 KB. */
export const CLIP_WEBM = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/clip.webm", import.meta.url)),
);
/** Portrait video (72 × 128, i.e. 9:16, six frames in one second, VP9), rendered with Blender. */
export const PORTRAIT_WEBM = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/portrait.webm", import.meta.url)),
);
/** Landscape video (128 × 72, i.e. 16:9, otherwise like `PORTRAIT_WEBM`). */
export const LANDSCAPE_WEBM = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/landscape.webm", import.meta.url)),
);
/**
 * Sprite sheet from the core tests: 64 × 64 pixels, 4 × 4 frames of 16 × 16, frame i in the color
 * red (i mod 4)·80 + 15, green ⌊i / 4⌋·80 + 15, blue 128 (`spriteColor`), with a 2-pixel transparent border per frame.
 */
export const SPRITE_PNG = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/sprite-4x4.png", import.meta.url)),
);
export const spriteColor = (i: number) => [(i % 4) * 80 + 15, Math.floor(i / 4) * 80 + 15, 128];
/**
 * Sprite sheet with non-square cells from the core tests: 64 × 32 pixels, 2 × 2 frames of 32 × 16, each filled
 * opaque to the edge with one color from `SPRITE_WIDE_COLORS`.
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
 * `box.glb` as a `.gltf` with everything embedded, the way Blender writes it with "glTF Embedded": the buffer as a
 * `data:` URI and a PNG texture from a buffer view (the loader turns it into a `blob:` URL).
 */
export function embeddedBoxGltf(texture: Uint8Array) {
  const jsonLength = BOX_GLB.readUInt32LE(12);
  const gltf = JSON.parse(BOX_GLB.subarray(20, 20 + jsonLength).toString("utf8"));
  const binStart = 20 + jsonLength + 8; // after the header of the BIN chunk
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
 * A box of 2 m × 1 m × 0.5 m made of 12 triangles as glTF binary with the node `Hull_Aft`. Unlike `box.glb`, whose
 * triangles face inwards (you see the inside of the back walls there), its faces point outwards: the front hides the
 * back, as with any closed model. `variant` only goes into the file's `generator` field: it does not change the
 * picture, but the file (and its hash) is a different one, like the candidates of a run. `animated` adds two clips
 * that move the box along X: "Slide" (0 → 3 m → 0 in 2 s) and an unnamed one (shown as "Clip 2").
 */
export function outwardBoxGlb(variant = 0, animated = false) {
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
  // Two triangles per side, counter-clockwise seen from outside: +Z, −Z, +X, −X, +Y, −Y.
  const indices = [
    [4, 5, 6, 4, 6, 7],
    [1, 0, 3, 1, 3, 2],
    [5, 1, 2, 5, 2, 6],
    [0, 4, 7, 0, 7, 3],
    [3, 7, 6, 3, 6, 2],
    [0, 1, 5, 0, 5, 4],
  ].flat();
  // Animation data behind the indices: key times, then one translation per key.
  const times = [0, 1, 2];
  const moves = [
    [0, 0, 0],
    [3, 0, 0],
    [0, 0, 0],
  ].flat();
  const geometryBytes = positions.length * 4 + indices.length * 2;
  const animationStart = geometryBytes + ((4 - (geometryBytes % 4)) % 4);
  const bin = Buffer.alloc(
    animated ? animationStart + (times.length + moves.length) * 4 : geometryBytes,
  );
  for (const [i, value] of positions.entries()) bin.writeFloatLE(value, i * 4);
  for (const [i, value] of indices.entries())
    bin.writeUInt16LE(value, positions.length * 4 + i * 2);
  if (animated) {
    for (const [i, value] of [...times, ...moves].entries())
      bin.writeFloatLE(value, animationStart + i * 4);
  }
  const animation = (name?: string) => ({
    ...(name && { name }),
    channels: [{ sampler: 0, target: { node: 0, path: "translation" } }],
    samplers: [{ input: 2, output: 3, interpolation: "LINEAR" }],
  });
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
      ...(animated
        ? [
            { bufferView: 2, componentType: 5126, count: 3, type: "SCALAR", min: [0], max: [2] },
            { bufferView: 3, componentType: 5126, count: 3, type: "VEC3" },
          ]
        : []),
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.length * 4, target: 34962 },
      {
        buffer: 0,
        byteOffset: positions.length * 4,
        byteLength: indices.length * 2,
        target: 34963,
      },
      ...(animated
        ? [
            { buffer: 0, byteOffset: animationStart, byteLength: times.length * 4 },
            {
              buffer: 0,
              byteOffset: animationStart + times.length * 4,
              byteLength: moves.length * 4,
            },
          ]
        : []),
    ],
    ...(animated && { animations: [animation("Slide"), animation()] }),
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

/** Sets up the first admin through the API; the response sets the session cookie in the page's browser. */
export async function setupAdmin(page: Page) {
  const res = await page.request.post("/api/v1/setup", {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    data: ADMIN,
  });
  expect(res.status()).toBe(201);
}

/**
 * The seed tools. With the admin token (default) everything is created without a user; with an agent's token
 * (`seedAsAgent`) the agent is the author, and only then are there questions on the start page (`GET /inbox`).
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
   * Creates a set and fills it with `n` candidates whose main file `file(i, slug)` returns (`i` counts from 1). `target`
   * is the set's target (ref or ID of an asset), without it the set has none; `raw` makes it a raw set (ADR 0021).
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
          provenance: { seed: 1000 + i, prompt: `${name} variant ${i}` },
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

  /** `createCandidateSet` of the result; `createRawCandidateSet` uses it too. */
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
        // A color per candidate; the first pixel carries the number so that every candidate is a blob of its own.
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
   * Sets the agent's favorite (ADR 0020, `PUT /candidate-sets/{id}/favorite`): it becomes the pick and the current
   * version of the target. Only with an agent's token (`seedAsAgent`); otherwise 403 `agent_only`.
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
   * Reports a built version (ADR 0021, `PUT /candidate-sets/{id}/built`): candidate `number` of a raw set became
   * version `version` of the target (the current one if omitted); without a target, `asset` names one. Only with an
   * agent's token (`seedAsAgent`).
   */
  const setBuilt = (
    setId: string,
    number: number,
    options: { asset?: string; version?: number } = {},
  ) => client.setBuilt(setId, { number, ...options });

  return {
    client,
    /** Asset with any main file; the asset type follows from its MIME type (`file.data.type`). */
    createFile: createAsset,
    async createProject(name: string) {
      return unwrap(await client.api.POST("/projects", { body: { name } }));
    },
    /** Agent (an identity of its own without a password); it then shows up in the admin area. */
    async createAgent(handle: string, name: string) {
      return unwrap(await client.api.POST("/agents", { body: { handle, name } }));
    },
    /** Image with ComfyUI metadata: after the jobs it has a thumbnail and a searchable prompt. */
    createImage: (project: string, name: string, tags?: string[]) =>
      createAsset(
        project,
        name,
        { path: `${name.toLowerCase()}.png`, data: new Blob([COMFY_PNG], { type: "image/png" }) },
        tags,
      ),
    /** Another version of an asset (becomes the current one): the same ComfyUI image under another file name. */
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
        { path: `${name.toLowerCase()}.txt`, data: new Blob(["Note"], { type: "text/plain" }) },
        tags,
      ),
    /** box.glb as the main file; after the job, polycount and bounding box are in the metadata. */
    createBox: (project: string, name: string) =>
      createAsset(project, name, {
        path: `${name.toLowerCase()}.glb`,
        data: new Blob([BOX_GLB], { type: "model/gltf-binary" }),
      }),
    /** `COLLISION_GLB` as the main file: viewer and stats show only the box, the collision shape is hidden. */
    createCollisionBox: (project: string, name: string) =>
      createAsset(project, name, {
        path: `${name.toLowerCase()}.glb`,
        data: new Blob([COLLISION_GLB], { type: "model/gltf-binary" }),
      }),
    /** `outwardBoxGlb` as the main file (node `Hull_Aft`, faces outwards); polycount and bounding box as with `createBox`. */
    createHull: (project: string, name: string) =>
      createAsset(project, name, {
        path: `${name.toLowerCase()}.glb`,
        data: new Blob([outwardBoxGlb()], { type: "model/gltf-binary" }),
      }),
    /** `outwardBoxGlb` with the clips "Slide" and an unnamed one. */
    createSlidingHull: (project: string, name: string) =>
      createAsset(project, name, {
        path: `${name.toLowerCase()}.glb`,
        data: new Blob([outwardBoxGlb(0, true)], { type: "model/gltf-binary" }),
      }),
    /** Like `createBox`, but as a `.gltf` with embedded buffer and embedded texture (`embeddedBoxGltf`). */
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
     * As from Blender: a `.blend` as the main file plus box.glb as the supplied 3D preview (rendition
     * `preview-glb`). The content of the `.blend` is only a placeholder; nobody reads it.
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
     * Comment on the current version (or the one chosen with `version`), or a reply to a root comment (`parentId`),
     * optionally with a location (`anchor`). It is created with the seed's token; with the admin token it has no author.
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
    /** The comments of an asset, oldest first (with location and state), e.g. to check placed pins. */
    async comments(assetId: string) {
      return unwrap(
        await client.api.GET("/assets/{id}/comments", { params: { path: { id: assetId } } }),
      ).items;
    },
    /**
     * Candidate set as from a ComfyUI run with `n` images (64 × 48): per candidate a PNG of its own with its own color,
     * seed `1000 + i` and prompt `<name> variant <i>` in the provenance, the workflow as shared provenance. Thumbnails
     * are made by a job. More than `CANDIDATES_PER_REQUEST` candidates go in several requests. `target` gives the set
     * a target (ref or ID) without needing a favorite; `raw` makes it a raw set.
     */
    createCandidateSet,
    /**
     * An agent's raw set (ADR 0021) like `createCandidateSet` with `raw` and the target `target` (ref or ID): the agent
     * built the target's current version from candidate 1, reports it with `set_built` and then makes #1 the favorite
     * (without a copy). The other candidates are not built. Only with an agent's token (`seedAsAgent`).
     */
    async createRawCandidateSet(project: string, name: string, n: number, target: string) {
      const created = await createCandidateSet(project, name, n, { target, raw: true });
      await setBuilt(created.set.id, 1);
      await setFavorite(created.set.id, 1);
      return created;
    },
    /** Like `createCandidateSet`, but the images are 4:1, i.e. much wider than the tile (4:3). */
    createWideCandidateSet: (project: string, name: string, n: number) =>
      fillCandidateSet(project, name, n, async (i, slug) => ({
        path: `${slug}_${i}.png`,
        data: new Blob([png(800, 200, (x) => [(x + i * 47) % 256, 60, 160, 255])], {
          type: "image/png",
        }),
      })),
    /**
     * Like `createCandidateSet`, but with models: per candidate `outwardBoxGlb` as the main file, all identical in the
     * picture and each a file of its own (`variant`). Identical models with the same camera show identical pictures;
     * that way a card that does not follow its camera stands out.
     */
    createModelCandidateSet: (project: string, name: string, n: number) =>
      fillCandidateSet(project, name, n, async (i, slug) => ({
        path: `${slug}_${i}.glb`,
        data: new Blob([outwardBoxGlb(i)], { type: "model/gltf-binary" }),
      })),
    /**
     * Candidate set of a sound run: candidate 1 is `TONE_WAV` (`audio/wav`), candidate 2 `TONE_FLAC` without a type
     * (like an upload for which Windows names none: `application/octet-stream`; the extension makes it audio). No
     * thumbnails. `target` gives the set a target (ref or ID).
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
    /** Sound as an asset: `TONE_WAV` as the main file (`<name>.wav`, lower case). */
    createAudio: (project: string, name: string) =>
      createAsset(project, name, {
        path: `${name.toLowerCase()}.wav`,
        data: new Blob([TONE_WAV], { type: "audio/wav" }),
      }),
    /**
     * Set with three candidates from the sprite sheet `SPRITE_PNG`: 1 and 2 with `metadata.spritesheet` (4 × 4, 4 fps,
     * so that a test sees every frame), 3 without a grid.
     */
    createSpriteCandidateSet: (project: string, name: string) =>
      fillCandidateSet(project, name, 3, async (i, slug) => ({
        path: `${slug}_${i}.png`,
        data: new Blob([SPRITE_PNG], { type: "image/png" }),
        metadata: i < 3 ? { spritesheet: { columns: 4, rows: 4, fps: 4 } } : undefined,
      })),
    /** Set with two candidates from `SPRITE_WIDE_PNG`, both with `metadata.spritesheet` (2 × 2, cells 32 × 16, 2 fps). */
    createWideSpriteCandidateSet: (project: string, name: string) =>
      fillCandidateSet(project, name, 2, async (i, slug) => ({
        path: `${slug}_${i}.png`,
        data: new Blob([SPRITE_WIDE_PNG], { type: "image/png" }),
        metadata: { spritesheet: { columns: 2, rows: 2, fps: 2 } },
      })),
    setFavorite,
    setBuilt,
    /** A candidate set with its candidates (favorite, pick, target, decision, keep, thumbnails). */
    async candidateSet(id: string) {
      return unwrap(
        await client.api.GET("/candidate-sets/{id}", {
          params: { path: { id }, query: { limit: 200 } },
        }),
      );
    },
    /** The versions of an asset with their metadata, e.g. to wait for metadata extraction. */
    async versions(assetId: string) {
      return unwrap(
        await client.api.GET("/assets/{id}/versions", { params: { path: { id: assetId } } }),
      ).items;
    },
    /** Search hits (`GET /search`), e.g. to wait for the background jobs. */
    async search(query: Record<string, string>) {
      return unwrap(await client.api.GET("/search", { params: { query } })).items;
    },
    /** Sets the status of a version (agents only `draft` and `review`). */
    async setStatus(assetId: string, number: number, status: "draft" | "review") {
      return unwrap(
        await client.api.POST("/assets/{id}/versions/{n}/status", {
          params: { path: { id: assetId, n: number } },
          body: { status },
        }),
      );
    },
    /** Resolves a thread, optionally with the version that fixes it (that is how an agent reports "fixed"). */
    async resolveComment(commentId: string, version?: number) {
      return unwrap(
        await client.api.POST("/comments/{id}/resolve", {
          params: { path: { id: commentId } },
          body: { version },
        }),
      );
    },
    /** The comments of an asset, oldest first (named `commentsOf` so it does not clash with other helpers). */
    async commentsOf(assetId: string) {
      return unwrap(
        await client.api.GET("/assets/{id}/comments", { params: { path: { id: assetId } } }),
      ).items;
    },
  };
}

/**
 * Creates an agent with a token (read, write, comment) and returns the seed tools in its name: what it creates has it
 * as the author, as with ComfyUI or the CLI.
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
 * The seed tools in the name of the signed-in human (a token of the browser session's user): what they create,
 * comment or mark has that human as the author, unlike with the admin token. This is how, for example, the thread is
 * created that an agent later reports as resolved (question on the start page, `fix_reported`). The token has every
 * scope, `verdict` included, so it can judge like the human in the browser.
 */
export async function seedAsHuman(page: Page, baseUrl: string) {
  const res = await page.request.post("/api/v1/tokens", {
    headers: { Origin: new URL(baseUrl).origin },
    // `verdict` too: the tests approve, reject and decide in the human's name (issue #35).
    data: { name: "e2e", scopes: ["read", "write", "comment", "verdict"] },
  });
  expect(res.status()).toBe(201);
  return seed(baseUrl, ((await res.json()) as { token: string }).token);
}

/**
 * A "fixes your feedback" question (`fix_reported`): the signed-in human (`human`, see `seedAsHuman`) comments on
 * version `on` (`fixed` if omitted), and the agent reports the thread as resolved in version `fixed`. A version that is
 * only in review is not a question (ADR 0021).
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
 * Creates a guest link with the session of `context` (only humans with a session may do that, ADR 0019); the `Origin`
 * header is needed, otherwise the CSRF protection rejects the `POST` with a cookie. `token` is the last part of `url`.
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
  expect(res.status(), "create guest link").toBe(201);
  const link = (await res.json()) as ShareLinkCreated;
  return { ...link, token: new URL(link.url).pathname.split("/").at(-1) ?? "" };
}

/** Revokes a guest link with the session of `context` (as in the link list on the asset). */
export async function revokeGuestLink(context: BrowserContext, id: string) {
  const res = await context.request.post(`/api/v1/share-links/${id}/revoke`, {
    headers: { Origin: originOf(context) },
  });
  expect(res.ok(), "revoke guest link").toBe(true);
}

/**
 * Lets a guest link expire without waiting: moves `expires_at` into the past directly in the test server's database.
 * SQLite in WAL mode tolerates the second writer next to the server, which resolves the link on every request.
 */
export function expireGuestLink(dataDir: string, id: string) {
  const db = openDb(dataDir);
  try {
    const changed = db.$client
      .prepare("UPDATE share_links SET expires_at = ? WHERE id = ?")
      .run(Date.now() - 60_000, id).changes;
    expect(changed, "expired guest link").toBe(1);
  } finally {
    db.$client.close();
  }
}

/**
 * Moves an asset or set to given times (creation, last activity, upload of its current version), directly in the test
 * server's database like `expireGuestLink`: the API only knows "now".
 */
export function setTimes(
  dataDir: string,
  items: { id: string; created: Date; updated?: Date; version?: Date }[],
) {
  const db = openDb(dataDir);
  try {
    const setAsset = db.$client.prepare(
      "UPDATE assets SET created_at = ?, updated_at = ? WHERE id = ?",
    );
    const setVersion = db.$client.prepare(
      "UPDATE versions SET created_at = ? WHERE id = (SELECT current_version_id FROM assets WHERE id = ?)",
    );
    // One write transaction from the start: the server's jobs (metadata, thumbnails) may be writing next to it.
    db.$client
      .transaction(() => {
        for (const { id, created, updated = created, version = created } of items) {
          expect(setAsset.run(created.getTime(), updated.getTime(), id).changes, id).toBe(1);
          setVersion.run(version.getTime(), id);
        }
      })
      .immediate();
  } finally {
    db.$client.close();
  }
}

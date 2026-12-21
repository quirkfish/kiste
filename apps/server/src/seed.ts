// Demo data for an empty Kiste: one project with generated images, a sound, a text, versions with statuses, comments
// and two candidate sets. It talks to a running server through the REST API with the admin token, the way an agent
// would, so it needs no dependency besides Node and works inside the image (`docker compose exec`) as well as next to
// `pnpm dev` (`pnpm seed`). It refuses to run on an instance that already has projects.
//
//   KISTE_ADMIN_TOKEN=<token> node apps/server/src/seed.ts [--url http://localhost:3000]
import { parseArgs } from "node:util";
import { crc32, deflateSync } from "node:zlib";

const USAGE = `Usage: KISTE_ADMIN_TOKEN=<admin token> node src/seed.ts [--url <server>]

Fills an empty Kiste with a small demo project. The server must be running; --url defaults to
http://localhost:$KISTE_PORT (3000).`;

const PROJECT = "Moonbase";
const AGENT = { handle: "demo-agent", name: "Demo agent" };

type Rgb = [number, number, number];
type Json = Record<string, unknown>;

// --- Generated files ---------------------------------------------------------------------------------------------

function pngChunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/**
 * An RGB PNG drawn pixel by pixel; no image library, so the script also runs in the runtime image. `pixel` works in a
 * `size` × `size` space, the file has twice the resolution.
 */
function png(size: number, pixel: (x: number, y: number) => Rgb): Buffer {
  const width = size * 2;
  const height = size * 2;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits per channel, RGB, not interlaced
  const stride = width * 3 + 1; // one filter byte per row
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x / 2, y / 2);
      rows.set([clamp(r), clamp(g), clamp(b)], y * stride + 1 + x * 3);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const scale = (c: Rgb, f: number): Rgb => [c[0] * f, c[1] * f, c[2] * f];

/** Deterministic hash noise in [0, 1): the same demo every time. */
function hash(x: number, y: number, seed = 0) {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise with cell size `cell`. */
function noise(x: number, y: number, cell: number, seed = 0) {
  const gx = Math.floor(x / cell);
  const gy = Math.floor(y / cell);
  const fx = x / cell - gx;
  const fy = y / cell - gy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const top = hash(gx, gy, seed) + (hash(gx + 1, gy, seed) - hash(gx, gy, seed)) * sx;
  const bottom =
    hash(gx, gy + 1, seed) + (hash(gx + 1, gy + 1, seed) - hash(gx, gy + 1, seed)) * sx;
  return top + (bottom - top) * sy;
}

/** Drawing space of the images; the files have twice the resolution (384 × 384). */
const SIZE = 192;

/** A wooden crate; `light` scales the brightness (version 1 is too dark, version 2 fixes it). */
function crate(light: number) {
  const wood: Rgb = [176, 112, 58];
  const dark: Rgb = [70, 40, 20];
  return png(SIZE, (x, y) => {
    const frame = x < 18 || x >= SIZE - 18 || y < 18 || y >= SIZE - 18;
    const brace = Math.abs(x - y) < 12 && !frame;
    const seam = !frame && !brace && y % 39 < 3;
    const grain = 0.8 + 0.3 * noise(x * 6, y, 24, frame ? 1 : 2);
    let c = scale(wood, grain * (frame || brace ? 0.85 : 1));
    if (seam) c = dark;
    const nail = [22, SIZE - 23].some((nx) =>
      [22, SIZE - 23].some((ny) => Math.hypot(x - nx, y - ny) < 4),
    );
    if (nail) c = [200, 200, 190];
    return scale(c, light);
  });
}

/** A tileable-looking moon surface with craters; one crater is cut off at the right edge (the comment is about it). */
function moonSurface() {
  const craters = [
    { x: 50, y: 60, r: 26 },
    { x: 130, y: 140, r: 34 },
    { x: 120, y: 40, r: 14 },
    { x: 60, y: 150, r: 12 },
    { x: 186, y: 92, r: 22 },
  ];
  return png(SIZE, (x, y) => {
    let v = 120 + 50 * noise(x, y, 16, 3) + 20 * noise(x, y, 5, 4);
    for (const c of craters) {
      const d = Math.hypot(x - c.x, y - c.y) / c.r;
      if (d < 0.85) v -= 45 * (1 - d) + 10;
      else if (d < 1.1) v += 35 * (1 - Math.abs(d - 0.97) / 0.13);
    }
    return [v, v, v * 1.04];
  });
}

/** A ringed planet in front of stars. */
function planet() {
  const cx = SIZE / 2;
  const cy = SIZE / 2;
  const r = 58;
  return png(SIZE, (x, y) => {
    const dx = (x - cx) / r;
    const dy = (y - cy) / r;
    const ring = Math.abs(dy * 3.2 + dx * 0.9) < 0.18 && Math.hypot(dx, dy) < 1.9;
    const d = Math.hypot(dx, dy);
    const space: Rgb = hash(x, y, 9) > 0.993 ? [230, 230, 255] : [12, 14, 34];
    if (d < 1) {
      const z = Math.sqrt(1 - d * d);
      const lambert = Math.max(0.08, -0.5 * dx - 0.4 * dy + 0.75 * z);
      const band = 0.5 + 0.5 * Math.sin(dy * 14 + noise(x, y, 12, 5) * 3);
      const c = mix([214, 120, 70], [240, 200, 140], band);
      if (ring && dy > -0.1 * dx) return mix(scale(c, lambert), [220, 210, 190], 0.7);
      return scale(c, lambert);
    }
    return ring ? [200, 190, 170] : space;
  });
}

/** A crystal icon; the hue changes per candidate. */
function crystal(hue: Rgb) {
  const cx = SIZE / 2;
  return png(SIZE, (x, y) => {
    const dx = (x - cx) / 46;
    const dy = (y - 100) / 80;
    const inside = Math.abs(dx) + Math.abs(dy) < 1;
    if (!inside) {
      const glow = Math.max(0, 1 - Math.hypot(dx * 0.6, dy * 0.8) / 1.4);
      return mix([24, 20, 36], hue, glow * 0.5);
    }
    const facet = (dx < 0 ? 0.75 : 1) * (dy < 0 ? 1.15 : 0.8);
    const edge = Math.abs(dx) < 0.04 || Math.abs(dy) < 0.03 ? 1.3 : 1;
    return scale(hue, facet * edge);
  });
}

/** A lunar lander; `body` changes per candidate. */
function lander(body: Rgb, legs: number) {
  return png(SIZE, (x, y) => {
    const sky: Rgb = hash(x, y, 11) > 0.995 ? [220, 220, 240] : [16, 18, 30];
    if (y > 160) return [110, 110, 112];
    const inBody = x > 60 && x < 132 && y > 62 && y < 118;
    const inTop = Math.hypot(x - 96, y - 62) < 26 && y < 62;
    const windowRing = Math.hypot(x - 96, y - 86) < 12;
    if (windowRing) return [120, 200, 230];
    if (inBody || inTop) return scale(body, 0.75 + 0.35 * (1 - x / SIZE));
    // Legs from the body's lower edge spread out to their feet, two pixels wide.
    const t = (y - 118) / (160 - 118);
    for (let i = 0; i < legs; i++) {
      const top = 66 + (i * 60) / (legs - 1);
      const foot = 44 + (i * 104) / (legs - 1);
      if (t >= 0 && t <= 1 && Math.abs(x - (top + (foot - top) * t)) < 1.5) return [180, 180, 186];
    }
    return sky;
  });
}

/** A short "airlock hiss" as 16-bit mono WAV: filtered noise with an envelope and a low thump. */
function airlockHiss() {
  const rate = 16_000;
  const samples = Math.round(rate * 1.2);
  const data = Buffer.alloc(samples * 2);
  let seed = 7;
  let low = 0;
  for (let i = 0; i < samples; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    const white = (seed >>> 0) / 2147483648 - 1;
    low += 0.25 * (white - low);
    const t = i / rate;
    const envelope = Math.min(1, t / 0.03) * Math.exp(-2.6 * t);
    const thump = Math.sin(2 * Math.PI * 55 * t) * Math.exp(-14 * t);
    const v = 0.55 * (white - low) * envelope + 0.5 * thump;
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32000), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "ascii");
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8, "ascii");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "ascii");
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

const LORE = `# Moonbase

A small mining outpost on the far side of the moon. Everything here is generated by the Kiste demo seed.

## Look

- Painted, slightly worn props
- Cold grey ground, warm interior light
- Crystals are the only saturated colour

## Open questions

1. Does the crate need a second, damaged variant?
2. Which lander do we take?
`;

// --- API ---------------------------------------------------------------------------------------------------------

class Api {
  // No parameter properties: Node's type stripping does not support them (ADR 0002).
  readonly base: string;
  readonly token: string;
  constructor(base: string, token: string) {
    this.base = base;
    this.token = token;
  }

  async call<T = Json>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.base}/api/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  }

  async blob(data: Buffer, mime: string) {
    const res = await fetch(`${this.base}/api/v1/blobs`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": mime },
      body: new Uint8Array(data),
    });
    if (!res.ok) throw new Error(`PUT /blobs: ${res.status} ${await res.text()}`);
    return ((await res.json()) as { sha256: string }).sha256;
  }

  async files(path: string, data: Buffer, mime: string) {
    return [{ path, sha256: await this.blob(data, mime), role: "main" }];
  }
}

type Created = { id: string; ref?: string; number?: number };

// --- Seed --------------------------------------------------------------------------------------------------------

async function seed(admin: Api, base: string) {
  const projects = await admin.call<{ items: unknown[] }>("GET", "/projects");
  if (projects.items.length > 0) {
    throw new Error(
      "This Kiste already has projects. The demo seed only fills an empty instance; start with a new data directory.",
    );
  }

  const project = await admin.call<Created & { slug: string }>("POST", "/projects", {
    name: PROJECT,
    description: "Demo project created by the seed script",
  });
  const agent = await admin.call<Created>("POST", "/agents", AGENT);
  const { token } = await admin.call<{ token: string }>("POST", `/agents/${agent.id}/tokens`, {
    name: "demo seed",
    scopes: ["read", "write", "comment"],
  });
  const bot = new Api(base, token);
  const p = project.slug;
  const comfy = (prompt: string, seed: number) => ({
    tool: "comfyui",
    workflow: "demo-painted.json",
    prompt,
    seed,
  });

  // A crate: the first version is rejected, the second approved.
  const crateAsset = await bot.call<Created>("POST", "/assets", {
    project: p,
    name: "Crate",
    description: "Wooden supply crate, painted style",
    tags: ["prop", "style/painted"],
    version: {
      files: await bot.files("crate.png", crate(0.45), "image/png"),
      note: "First pass",
      provenance: comfy("wooden supply crate, painted, game prop", 4711),
    },
  });
  await admin.call("POST", `/assets/${crateAsset.id}/versions/1/status`, {
    status: "rejected",
    reason: "Too dark: the planks disappear in the shadows.",
  });
  await bot.call("POST", `/assets/${crateAsset.id}/versions`, {
    files: await bot.files("crate.png", crate(1), "image/png"),
    note: "Brighter planks, same layout",
    provenance: comfy("wooden supply crate, painted, game prop, bright light", 4711),
  });
  await admin.call("POST", `/assets/${crateAsset.id}/versions/2/status`, { status: "approved" });

  // A texture in review with an open, anchored thread.
  const ground = await bot.call<Created>("POST", "/assets", {
    project: p,
    name: "Moon surface",
    description: "Tileable ground texture with craters",
    tags: ["texture", "environment"],
    version: {
      files: await bot.files("moon-surface.png", moonSurface(), "image/png"),
      note: "Tileable, 384 px",
      provenance: comfy("grey moon surface, craters, seamless texture, top-down", 1203),
    },
  });
  await bot.call("POST", `/assets/${ground.id}/versions/1/status`, { status: "review" });
  const thread = await admin.call<Created>("POST", `/assets/${ground.id}/comments`, {
    body: "This crater is cut off at the right edge, so the texture does not tile here.",
    anchor: { kind: "point", x: 0.96, y: 0.48 },
  });
  await bot.call("POST", `/assets/${ground.id}/comments`, {
    body: "Understood. The next version keeps craters away from the edges.",
    parentId: thread.id,
  });

  // An approved background.
  const sky = await bot.call<Created>("POST", "/assets", {
    project: p,
    name: "Ringed planet",
    description: "Background planet for the sky box",
    tags: ["background"],
    version: {
      files: await bot.files("ringed-planet.png", planet(), "image/png"),
      provenance: comfy("ringed gas giant, orange bands, starfield, painted", 88),
    },
  });
  await admin.call("POST", `/assets/${sky.id}/versions/1/status`, { status: "approved" });

  // A sound and a text.
  await bot.call("POST", "/assets", {
    project: p,
    name: "Airlock hiss",
    description: "Short hiss when the airlock opens",
    tags: ["sound", "sfx"],
    version: {
      files: await bot.files("airlock-hiss.wav", airlockHiss(), "audio/wav"),
      provenance: { tool: "demo-seed", note: "synthesized noise burst" },
    },
  });
  await bot.call("POST", "/assets", {
    project: p,
    name: "Moonbase lore",
    description: "Art direction notes for the demo project",
    tags: ["docs"],
    version: {
      files: await bot.files("moonbase.md", Buffer.from(LORE), "text/markdown"),
    },
  });

  // A run with the agent's favorite: it becomes the current version of a new asset right away.
  const hues: Rgb[] = [
    [90, 200, 255],
    [180, 110, 255],
    [80, 230, 170],
    [255, 120, 170],
  ];
  const crystals = await bot.call<Created>("POST", `/projects/${p}/candidate-sets`, {
    name: "Crystal",
    description: "First run for the crystal pickup icon.",
    tags: ["icon"],
    provenance: { tool: "comfyui", workflow: "demo-icons.json" },
  });
  await bot.call("POST", `/candidate-sets/${crystals.id}/candidates`, {
    candidates: await Promise.all(
      hues.map(async (hue, i) => ({
        files: await bot.files(`crystal_${i + 1}.png`, crystal(hue), "image/png"),
        provenance: { prompt: "glowing crystal, game pickup icon, painted", seed: 500 + i },
      })),
    ),
  });
  await bot.call("PUT", `/candidate-sets/${crystals.id}/favorite`, { number: 3 });

  // A run without a favorite: a question for the human on the start page.
  const landers: [Rgb, number][] = [
    [[200, 200, 210], 2],
    [[230, 170, 60], 3],
    [[90, 140, 200], 4],
  ];
  const run = await bot.call<Created>("POST", `/projects/${p}/candidate-sets`, {
    name: "Lander",
    description: "Which lander fits the look? I could not decide between these three.",
    tags: ["vehicle"],
    provenance: { tool: "comfyui", workflow: "demo-painted.json" },
  });
  await bot.call("POST", `/candidate-sets/${run.id}/candidates`, {
    candidates: await Promise.all(
      landers.map(async ([body, legs], i) => ({
        files: await bot.files(`lander_${i + 1}.png`, lander(body, legs), "image/png"),
        provenance: { prompt: "small lunar lander, side view, painted", seed: 900 + i },
      })),
    ),
  });

  return p;
}

async function main() {
  let url: string | undefined;
  try {
    ({
      values: { url },
    } = parseArgs({ options: { url: { type: "string" } } }));
  } catch (err) {
    console.error(`${(err as Error).message}\n\n${USAGE}`);
    process.exit(2);
  }
  const token = process.env.KISTE_ADMIN_TOKEN;
  if (!token) {
    console.error(`KISTE_ADMIN_TOKEN is not set.\n\n${USAGE}`);
    process.exit(2);
  }
  const base = (url ?? `http://localhost:${process.env.KISTE_PORT ?? 3000}`).replace(/\/+$/, "");
  try {
    const project = await seed(new Api(base, token), base);
    console.log(`Demo project created: ${base}/p/${project}`);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}

await main();

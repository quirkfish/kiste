// Generates the small test files for the metadata tests. Usage: node test/fixtures/make-fixtures.ts
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { Document, NodeIO } from "@gltf-transform/core";
import sharp from "sharp";

const dir = fileURLToPath(new URL(".", import.meta.url));

function chunk(type: string, data: Buffer) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "latin1"), data])));
  return Buffer.concat([head, data, crc]);
}

/** Inserts text chunks right after IHDR (like Pillow, which ComfyUI and A1111 use). */
function withText(png: Buffer, chunks: Buffer[]) {
  const afterIhdr = 8 + 12 + png.readUInt32BE(8);
  return Buffer.concat([png.subarray(0, afterIhdr), ...chunks, png.subarray(afterIhdr)]);
}
const tEXt = (keyword: string, text: string) =>
  chunk("tEXt", Buffer.from(`${keyword}\0${text}`, "latin1"));
const iTXt = (keyword: string, text: string) =>
  chunk(
    "iTXt",
    Buffer.concat([
      Buffer.from(`${keyword}\0\x01\0\0\0`, "latin1"),
      deflateSync(Buffer.from(text, "utf8")),
    ]),
  );

const png = await sharp({
  create: { width: 64, height: 48, channels: 4, background: { r: 255, g: 120, b: 0, alpha: 0.5 } },
})
  .png()
  .toBuffer();

// ComfyUI stores the API graph as `prompt` and the editor state as `workflow`.
const comfyPrompt = {
  "3": {
    class_type: "KSampler",
    inputs: {
      seed: 0, // replaced by a 64-bit value below
      steps: 24,
      cfg: 7.5,
      sampler_name: "dpmpp_2m",
      scheduler: "karras",
      denoise: 1,
      model: ["4", 0],
      positive: ["6", 0],
      negative: ["7", 0],
      latent_image: ["5", 0],
    },
  },
  "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "lowpolyMix_v2.safetensors" } },
  "5": { class_type: "EmptyLatentImage", inputs: { width: 64, height: 48, batch_size: 1 } },
  "6": {
    class_type: "CLIPTextEncode",
    inputs: { text: "lowpoly spaceship hull, orange paint, studio light", clip: ["4", 1] },
  },
  "7": {
    class_type: "CLIPTextEncode",
    inputs: { text: "blurry, text, watermark", clip: ["4", 1] },
  },
};
// 64-bit seed as in ComfyUI; as a number literal JavaScript would already round it.
const comfyJson = JSON.stringify(comfyPrompt).replace('"seed":0', '"seed":18446744073709551000');
writeFileSync(
  `${dir}comfyui.png`,
  withText(png, [
    tEXt("prompt", comfyJson),
    iTXt("workflow", JSON.stringify({ nodes: [{ id: 3, type: "KSampler" }] })),
  ]),
);

const a1111 = [
  "a cozy cabin in the woods, snow, warm light",
  "Negative prompt: blurry, lowres",
  'Steps: 28, Sampler: DPM++ 2M Karras, CFG scale: 6.5, Seed: 1234567890, Size: 64x48, Model hash: 6ce0161689, Model: dreamshaper_8, Lora hashes: "a: 1, b: 2", Version: v1.9.4',
].join("\n");
writeFileSync(`${dir}a1111.png`, withText(png, [tEXt("parameters", a1111)]));

// Truncated PNG: the signature is right, the image data is missing.
writeFileSync(`${dir}broken.png`, png.subarray(0, 40));

// Box 2 m × 1 m × 0.5 m made of 12 triangles, one material. The names ("Rumpf" = hull, "Szene" = scene) are baked
// into the committed .glb files and asserted by tests, so they stay.
const doc = new Document();
const buffer = doc.createBuffer();
const [x, y, z] = [1, 0.5, 0.25];
const positions = new Float32Array([
  -x,
  -y,
  -z,
  x,
  -y,
  -z,
  x,
  y,
  -z,
  -x,
  y,
  -z,
  -x,
  -y,
  z,
  x,
  -y,
  z,
  x,
  y,
  z,
  -x,
  y,
  z,
]);
const indices = new Uint16Array([
  0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4,
  3, 4, 0,
]);
const prim = doc
  .createPrimitive()
  .setAttribute(
    "POSITION",
    doc.createAccessor().setType("VEC3").setArray(positions).setBuffer(buffer),
  )
  .setIndices(doc.createAccessor().setType("SCALAR").setArray(indices).setBuffer(buffer))
  .setMaterial(doc.createMaterial("Rumpf"));
const node = doc.createNode("Rumpf").setMesh(doc.createMesh("Rumpf").addPrimitive(prim));
doc.createScene("Szene").addChild(node);
writeFileSync(`${dir}box.glb`, await new NodeIO().writeBinary(doc));

// As exported from Blender for Godot: the box and, around it, its convex collision shape `Rumpf-convcolonly`, a separate
// mesh without a material, 10 % larger. The viewer and the metrics show or count only the box.
const collisionDoc = new Document();
const collisionBuffer = collisionDoc.createBuffer();
const shape = (name: string, material?: string) => {
  const p = collisionDoc
    .createPrimitive()
    .setAttribute(
      "POSITION",
      collisionDoc.createAccessor().setType("VEC3").setArray(positions).setBuffer(collisionBuffer),
    )
    .setIndices(
      collisionDoc.createAccessor().setType("SCALAR").setArray(indices).setBuffer(collisionBuffer),
    );
  if (material) p.setMaterial(collisionDoc.createMaterial(material));
  return collisionDoc.createMesh(name).addPrimitive(p);
};
collisionDoc
  .createScene("Szene")
  .addChild(collisionDoc.createNode("Rumpf").setMesh(shape("Rumpf", "Rumpf")))
  .addChild(
    collisionDoc
      .createNode("Rumpf-convcolonly")
      .setMesh(shape("Rumpf-convcolonly"))
      .setScale([1.1, 1.1, 1.1]),
  );
writeFileSync(`${dir}collision.glb`, await new NodeIO().writeBinary(collisionDoc));

// Audio: half a second of tone (440 Hz, mono, 16 bit, 8 kHz) as WAV and as FLAC, about 8 KB each. This script writes the
// FLAC itself (without an encoder): frames with VERBATIM subframes, so uncompressed but valid with CRC-8 and CRC-16.
const RATE = 8000;
const samples = Int16Array.from({ length: RATE / 2 }, (_, i) =>
  Math.round(0.4 * 32767 * Math.sin((2 * Math.PI * 440 * i) / RATE)),
);

const wav = Buffer.alloc(44 + samples.length * 2);
wav.write("RIFF", 0, "latin1");
wav.writeUInt32LE(wav.length - 8, 4);
wav.write("WAVEfmt ", 8, "latin1");
wav.writeUInt32LE(16, 16); // length of the fmt chunk
wav.writeUInt16LE(1, 20); // PCM
wav.writeUInt16LE(1, 22); // channels
wav.writeUInt32LE(RATE, 24);
wav.writeUInt32LE(RATE * 2, 28); // bytes per second
wav.writeUInt16LE(2, 32); // bytes per sample
wav.writeUInt16LE(16, 34); // bits per sample
wav.write("data", 36, "latin1");
wav.writeUInt32LE(samples.length * 2, 40);
samples.forEach((sample, i) => {
  wav.writeInt16LE(sample, 44 + i * 2);
});
writeFileSync(`${dir}tone.wav`, wav);

/** CRC-8 of the frame header (polynomial 0x07) and CRC-16 of the whole frame (polynomial 0x8005), both from 0, MSB first. */
function flacCrc(bytes: Uint8Array, width: 8 | 16, polynomial: number) {
  const top = 1 << (width - 1);
  const mask = (1 << width) - 1;
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << (width - 8);
    for (let bit = 0; bit < 8; bit++)
      crc = crc & top ? ((crc << 1) ^ polynomial) & mask : (crc << 1) & mask;
  }
  return crc;
}

const BLOCK = 1000; // samples per frame; 4 frames
const frames: Buffer[] = [];
for (let n = 0; n * BLOCK < samples.length; n++) {
  const block = samples.subarray(n * BLOCK, (n + 1) * BLOCK);
  const head = Buffer.from([
    0xff,
    0xf8, // sync, fixed block size
    0x74, // block size: 16 bits at the end of the header (0111); rate 8 kHz (0100)
    0x08, // mono (0000), 16 bit (100), reserved 0
    n, // frame number (UTF-8 coded, one byte here)
    (block.length - 1) >> 8,
    (block.length - 1) & 0xff,
  ]);
  const body = Buffer.alloc(1 + block.length * 2);
  body[0] = 0x02; // subframe VERBATIM (000001), no wasted bits
  block.forEach((sample, i) => {
    body.writeInt16BE(sample, 1 + i * 2);
  });
  const frame = Buffer.concat([head, Buffer.from([flacCrc(head, 8, 0x07)]), body]);
  const crc = Buffer.alloc(2);
  crc.writeUInt16BE(flacCrc(frame, 16, 0x8005));
  frames.push(Buffer.concat([frame, crc]));
}
// STREAMINFO (34 bytes): block and frame sizes, rate, channels, bits, total number of samples; MD5 0 = unknown.
const info = Buffer.alloc(34);
info.writeUInt16BE(BLOCK, 0);
info.writeUInt16BE(BLOCK, 2);
const frameSizes = frames.map((frame) => frame.length);
info.writeUIntBE(Math.min(...frameSizes), 4, 3);
info.writeUIntBE(Math.max(...frameSizes), 7, 3);
// 20 bits rate, 3 bits channels − 1, 5 bits bits − 1, 36 bits samples: 64 bits in total from byte 10.
info.writeBigUInt64BE(
  (BigInt(RATE) << 44n) | (0n << 41n) | (15n << 36n) | BigInt(samples.length),
  10,
);
const flac = Buffer.concat([
  Buffer.from("fLaC", "latin1"),
  Buffer.from([0x80, 0, 0, 34]), // last metadata block, type STREAMINFO, length 34
  info,
  ...frames,
]);
writeFileSync(`${dir}tone.flac`, flac);

// Sprite sheet (`metadata.spritesheet = { columns: 4, rows: 4 }`): 64 × 64 pixels, 16 frames of 16 × 16, each in its
// own colour (frame i: red (i mod 4)·80 + 15, green ⌊i / 4⌋·80 + 15, blue 128), with a transparent border of 2 pixels
// around each frame (alpha as in effects from `wan_alpha_t2v`).
const SPRITE_CELL = 16;
const SPRITE_GRID = 4;
const spriteSize = SPRITE_CELL * SPRITE_GRID;
const spritePixels = Buffer.alloc(spriteSize * spriteSize * 4);
for (let y = 0; y < spriteSize; y++) {
  for (let x = 0; x < spriteSize; x++) {
    const cx = x % SPRITE_CELL;
    const cy = y % SPRITE_CELL;
    if (cx < 2 || cy < 2 || cx >= SPRITE_CELL - 2 || cy >= SPRITE_CELL - 2) continue;
    const i = Math.floor(y / SPRITE_CELL) * SPRITE_GRID + Math.floor(x / SPRITE_CELL);
    spritePixels.set(
      [(i % 4) * 80 + 15, Math.floor(i / 4) * 80 + 15, 128, 255],
      (y * spriteSize + x) * 4,
    );
  }
}
writeFileSync(
  `${dir}sprite-4x4.png`,
  await sharp(spritePixels, { raw: { width: spriteSize, height: spriteSize, channels: 4 } })
    .png()
    .toBuffer(),
);

// Sprite sheet with non-square cells (`metadata.spritesheet = { columns: 2, rows: 2 }`): 64 × 32 pixels, 4 frames of
// 32 × 16, each opaque up to the edge in its own strong colour (`SPRITE_WIDE_COLORS`, frame i), so that a test finds the
// frame's edges in the image.
const SPRITE_WIDE_COLORS = [
  [230, 40, 40],
  [40, 200, 40],
  [40, 80, 230],
  [230, 200, 30],
];
const wideCell = { width: 32, height: 16 };
const wideSize = { width: wideCell.width * 2, height: wideCell.height * 2 };
const widePixels = Buffer.alloc(wideSize.width * wideSize.height * 4);
for (let y = 0; y < wideSize.height; y++) {
  for (let x = 0; x < wideSize.width; x++) {
    const i = Math.floor(y / wideCell.height) * 2 + Math.floor(x / wideCell.width);
    widePixels.set([...(SPRITE_WIDE_COLORS[i] ?? []), 255], (y * wideSize.width + x) * 4);
  }
}
writeFileSync(
  `${dir}sprite-32x16.png`,
  await sharp(widePixels, { raw: { ...wideSize, channels: 4 } })
    .png()
    .toBuffer(),
);

// A miniature as OBJ and STL: a box 20 × 16 × 41.3 mm (x, y, z), Z up, standing on Z = 0, as from a CAD program. The
// OBJ has a material (`mini.mtl`) with a texture (`mini-texture.png`, 8 × 8, orange with a blue quarter); both STLs
// (binary and ASCII) describe the same box with 12 triangles.
const MINI_VERTICES = [
  [-10, -8, 0],
  [10, -8, 0],
  [10, 8, 0],
  [-10, 8, 0],
  [-10, -8, 41.3],
  [10, -8, 41.3],
  [10, 8, 41.3],
  [-10, 8, 41.3],
] as const;
/** The six sides as quads (corners from 1, counter-clockwise seen from outside). */
const MINI_QUADS = [
  [1, 4, 3, 2],
  [5, 6, 7, 8],
  [1, 2, 6, 5],
  [2, 3, 7, 6],
  [3, 4, 8, 7],
  [4, 1, 5, 8],
] as const;
writeFileSync(
  `${dir}mini-zup-mm.obj`,
  [
    "# Miniature, millimetres, Z up",
    "mtllib mini.mtl",
    ...MINI_VERTICES.map((v) => `v ${v.join(" ")}`),
    "vt 0 0",
    "vt 1 0",
    "vt 1 1",
    "vt 0 1",
    "o Body",
    "usemtl paint",
    ...MINI_QUADS.map((q) => `f ${q.map((i, n) => `${i}/${n + 1}`).join(" ")}`),
    "",
  ].join("\n"),
);
writeFileSync(
  `${dir}mini.mtl`,
  ["newmtl paint", "Kd 1 1 1", "map_Kd mini-texture.png", ""].join("\n"),
);
const texturePixels = Buffer.alloc(8 * 8 * 3);
for (let i = 0; i < 64; i++) {
  const blue = i % 8 < 4 && i < 32;
  texturePixels.set(blue ? [30, 60, 230] : [240, 140, 30], i * 3);
}
writeFileSync(
  `${dir}mini-texture.png`,
  await sharp(texturePixels, { raw: { width: 8, height: 8, channels: 3 } })
    .png()
    .toBuffer(),
);
const miniTriangles = MINI_QUADS.flatMap(([a, b, c, d]) => [
  [a, b, c],
  [a, c, d],
]).map((corners) => corners.map((i) => MINI_VERTICES[i - 1] as readonly number[]));
const normalOf = ([p = [], q = [], r = []]: (readonly number[])[]) => {
  const u = [0, 1, 2].map((k) => (q[k] ?? 0) - (p[k] ?? 0));
  const w = [0, 1, 2].map((k) => (r[k] ?? 0) - (p[k] ?? 0));
  const [ux = 0, uy = 0, uz = 0] = u;
  const [wx = 0, wy = 0, wz = 0] = w;
  const n = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
  const length = Math.hypot(...n) || 1;
  return n.map((v) => v / length);
};
const stl = Buffer.alloc(84 + miniTriangles.length * 50);
stl.write("mini, mm, Z up", 0, "latin1");
stl.writeUInt32LE(miniTriangles.length, 80);
miniTriangles.forEach((triangle, t) => {
  [...normalOf(triangle), ...triangle.flat()].forEach((value, k) => {
    stl.writeFloatLE(value, 84 + t * 50 + k * 4);
  });
});
writeFileSync(`${dir}mini.stl`, stl);
writeFileSync(
  `${dir}mini-ascii.stl`,
  [
    "solid mini",
    ...miniTriangles.flatMap((triangle) => [
      `  facet normal ${normalOf(triangle).join(" ")}`,
      "    outer loop",
      ...triangle.map((v) => `      vertex ${v.join(" ")}`),
      "    endloop",
      "  endfacet",
    ]),
    "endsolid mini",
    "",
  ].join("\n"),
);

console.log("Test files written:", dir);

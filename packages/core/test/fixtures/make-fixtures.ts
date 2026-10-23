// Erzeugt die kleinen Testdateien für die Metadaten-Tests. Aufruf: node test/fixtures/make-fixtures.ts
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

/** Fügt Textchunks direkt hinter IHDR ein (wie Pillow, das ComfyUI und A1111 verwenden). */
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

// ComfyUI speichert den API-Graphen als `prompt`, den Editor-Zustand als `workflow`.
const comfyPrompt = {
  "3": {
    class_type: "KSampler",
    inputs: {
      seed: 0, // wird unten durch einen 64-Bit-Wert ersetzt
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
// 64-Bit-Seed wie bei ComfyUI; als Zahl-Literal wäre er in JavaScript schon gerundet.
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

// Abgeschnittene PNG: Signatur stimmt, Bilddaten fehlen.
writeFileSync(`${dir}broken.png`, png.subarray(0, 40));

// Quader 2 m × 1 m × 0,5 m aus 12 Dreiecken, ein Material.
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

// Wie aus Blender für Godot: der Quader und darüber seine konvexe Kollisionsform `Rumpf-convcolonly` (#272), ein eigenes
// Mesh ohne Material, um 10 % größer. Viewer und Kennzahlen zeigen bzw. zählen nur den Quader.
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

// Audio (#274): eine halbe Sekunde Ton (440 Hz, Mono, 16 Bit, 8 kHz) als WAV und als FLAC, je rund 8 KB. Das FLAC schreibt
// dieses Skript selbst (ohne Encoder): Frames mit VERBATIM-Subframes, also unkomprimiert, aber gültig mit CRC-8 und CRC-16.
const RATE = 8000;
const samples = Int16Array.from({ length: RATE / 2 }, (_, i) =>
  Math.round(0.4 * 32767 * Math.sin((2 * Math.PI * 440 * i) / RATE)),
);

const wav = Buffer.alloc(44 + samples.length * 2);
wav.write("RIFF", 0, "latin1");
wav.writeUInt32LE(wav.length - 8, 4);
wav.write("WAVEfmt ", 8, "latin1");
wav.writeUInt32LE(16, 16); // Länge des fmt-Chunks
wav.writeUInt16LE(1, 20); // PCM
wav.writeUInt16LE(1, 22); // Kanäle
wav.writeUInt32LE(RATE, 24);
wav.writeUInt32LE(RATE * 2, 28); // Bytes pro Sekunde
wav.writeUInt16LE(2, 32); // Bytes pro Abtastwert
wav.writeUInt16LE(16, 34); // Bits pro Abtastwert
wav.write("data", 36, "latin1");
wav.writeUInt32LE(samples.length * 2, 40);
samples.forEach((sample, i) => {
  wav.writeInt16LE(sample, 44 + i * 2);
});
writeFileSync(`${dir}tone.wav`, wav);

/** CRC-8 des Frame-Kopfs (Polynom 0x07) und CRC-16 des ganzen Frames (Polynom 0x8005), beide ab 0, MSB zuerst. */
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

const BLOCK = 1000; // Abtastwerte je Frame; 4 Frames
const frames: Buffer[] = [];
for (let n = 0; n * BLOCK < samples.length; n++) {
  const block = samples.subarray(n * BLOCK, (n + 1) * BLOCK);
  const head = Buffer.from([
    0xff,
    0xf8, // Sync, feste Blockgröße
    0x74, // Blockgröße: 16 Bit am Ende des Kopfs (0111); Rate 8 kHz (0100)
    0x08, // Mono (0000), 16 Bit (100), reserviert 0
    n, // Frame-Nummer (UTF-8-codiert, hier ein Byte)
    (block.length - 1) >> 8,
    (block.length - 1) & 0xff,
  ]);
  const body = Buffer.alloc(1 + block.length * 2);
  body[0] = 0x02; // Subframe VERBATIM (000001), ohne Wasted Bits
  block.forEach((sample, i) => {
    body.writeInt16BE(sample, 1 + i * 2);
  });
  const frame = Buffer.concat([head, Buffer.from([flacCrc(head, 8, 0x07)]), body]);
  const crc = Buffer.alloc(2);
  crc.writeUInt16BE(flacCrc(frame, 16, 0x8005));
  frames.push(Buffer.concat([frame, crc]));
}
// STREAMINFO (34 Byte): Block- und Framegrößen, Rate, Kanäle, Bits, Gesamtzahl der Abtastwerte; MD5 0 = unbekannt.
const info = Buffer.alloc(34);
info.writeUInt16BE(BLOCK, 0);
info.writeUInt16BE(BLOCK, 2);
const frameSizes = frames.map((frame) => frame.length);
info.writeUIntBE(Math.min(...frameSizes), 4, 3);
info.writeUIntBE(Math.max(...frameSizes), 7, 3);
// 20 Bit Rate, 3 Bit Kanäle − 1, 5 Bit Bits − 1, 36 Bit Abtastwerte: zusammen 64 Bit ab Byte 10.
info.writeBigUInt64BE(
  (BigInt(RATE) << 44n) | (0n << 41n) | (15n << 36n) | BigInt(samples.length),
  10,
);
const flac = Buffer.concat([
  Buffer.from("fLaC", "latin1"),
  Buffer.from([0x80, 0, 0, 34]), // letzter Metadatenblock, Typ STREAMINFO, Länge 34
  info,
  ...frames,
]);
writeFileSync(`${dir}tone.flac`, flac);

// Sprite-Sheet (`metadata.spritesheet = { columns: 4, rows: 4 }`): 64 × 64 Pixel, 16 Frames zu 16 × 16, jeder in einer
// eigenen Farbe (Frame i: Rot (i mod 4)·80 + 15, Grün ⌊i / 4⌋·80 + 15, Blau 128), mit einem durchsichtigen Rand von
// 2 Pixeln um jedes Frame (Alpha wie bei Effekten aus `wan_alpha_t2v`).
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

// Sprite-Sheet mit nicht-quadratischen Zellen (`metadata.spritesheet = { columns: 2, rows: 2 }`): 64 × 32 Pixel, 4 Frames
// zu 32 × 16, jeder bis an den Rand deckend in einer eigenen, kräftigen Farbe (`SPRITE_WIDE_COLORS`, Frame i), damit ein
// Test die Ränder des Frames im Bild findet (#280).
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

// Eine Miniatur als OBJ und STL (#286): ein Quader 20 × 16 × 41,3 mm (x, y, z), Z oben, auf Z = 0 stehend, wie aus einem
// CAD-Programm. Das OBJ hat ein Material (`mini.mtl`) mit einer Textur (`mini-texture.png`, 8 × 8, Orange mit blauem
// Viertel); beide STL (binär und ASCII) beschreiben denselben Quader mit 12 Dreiecken.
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
/** Die sechs Seiten als Vierecke (Ecken ab 1, gegen den Uhrzeigersinn von außen gesehen). */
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
    "# Miniatur, Millimeter, Z oben",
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

console.log("Testdateien geschrieben:", dir);

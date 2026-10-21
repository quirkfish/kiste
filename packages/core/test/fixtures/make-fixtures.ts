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

console.log("Testdateien geschrieben:", dir);

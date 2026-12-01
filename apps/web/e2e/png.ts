// Small PNG images for the E2E tests, without a library: pixel by pixel from a function.
import { crc32, deflateSync } from "node:zlib";

export type Rgba = [red: number, green: number, blue: number, alpha: number];

function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/** PNG with 8 bits per channel (RGBA); `pixel(x, y)` returns the color. Uniform images stay small, even when large. */
export function png(width: number, height: number, pixel: (x: number, y: number) => Rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA, default compression, default filter method, not interlaced

  const rows = Buffer.alloc((width * 4 + 1) * height); // one filter byte (0) per row before the pixels
  for (let y = 0; y < height; y++) {
    const start = y * (width * 4 + 1) + 1;
    for (let x = 0; x < width; x++) rows.set(pixel(x, y), start + x * 4);
  }
  // As a `Uint8Array` (instead of a `Buffer`) so that it is a valid `BlobPart`.
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(rows)),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

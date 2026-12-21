import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import { createAsset, createProject, createVersion, openDb, registerBlob } from "./db/index.ts";
import { MAX_MEDIA_READS, mediaDuration, type ReadAt } from "./media-duration.ts";
import { applyAutoMetadata, MAX_METADATA_BYTES } from "./metadata.ts";
import { type BlobStore, createLocalBlobStore } from "./storage.ts";

// --- Fixtures, built byte by byte ------------------------------------------------------------------------------------

const u32le = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u32be = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const u16le = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};

/** PCM WAV: `seconds` of silence at 8 kHz, mono, 16 bit; extra chunks before `data` if asked. */
function wav(
  seconds: number,
  { listBefore = false, dataSize }: { listBefore?: boolean; dataSize?: number } = {},
) {
  const rate = 8000;
  const samples = Buffer.alloc(rate * 2 * seconds);
  const fmt = Buffer.concat([
    Buffer.from("fmt "),
    u32le(16),
    u16le(1),
    u16le(1),
    u32le(rate),
    u32le(rate * 2),
    u16le(2),
    u16le(16),
  ]);
  // An odd-sized chunk: RIFF pads it to an even length.
  const list = listBefore
    ? Buffer.concat([Buffer.from("LIST"), u32le(3), Buffer.from("abc\0")])
    : Buffer.alloc(0);
  const data = Buffer.concat([Buffer.from("data"), u32le(dataSize ?? samples.length), samples]);
  const body = Buffer.concat([Buffer.from("WAVE"), fmt, list, data]);
  return Buffer.concat([Buffer.from("RIFF"), u32le(body.length), body]);
}

/** STREAMINFO with sample rate and total samples. */
function streamInfo(rate: number, samples: number) {
  const info = Buffer.alloc(34);
  info.writeUInt16BE(4096, 0);
  info.writeUInt16BE(4096, 2);
  // rate (20 bits), channels - 1 (3 bits), bits - 1 (5 bits), samples (36 bits)
  info.writeUInt32BE(
    ((rate << 12) | (1 << 9) | (15 << 4) | Math.floor(samples / 2 ** 32)) >>> 0,
    10,
  );
  info.writeUInt32BE(samples % 2 ** 32, 14);
  return info;
}

const flac = (rate: number, samples: number) =>
  Buffer.concat([
    Buffer.from("fLaC"),
    Buffer.from([0x80, 0, 0, 34]),
    streamInfo(rate, samples),
    Buffer.alloc(200),
  ]);

/** An Ogg page (no CRC: the reader does not check it). */
function oggPage(serial: number, granule: bigint, packet: Buffer, headerType = 0) {
  const header = Buffer.alloc(27);
  header.write("OggS", 0);
  header[5] = headerType;
  header.writeBigInt64LE(granule, 6);
  header.writeUInt32LE(serial, 14);
  const lacing: number[] = [];
  let rest = packet.length;
  while (rest >= 255) {
    lacing.push(255);
    rest -= 255;
  }
  lacing.push(rest);
  header[26] = lacing.length;
  return Buffer.concat([header, Buffer.from(lacing), packet]);
}

function ogg(codec: "vorbis" | "opus" | "flac", finalGranule: bigint, filler = 1000) {
  const head =
    codec === "vorbis"
      ? Buffer.concat([
          Buffer.from([1]),
          Buffer.from("vorbis"),
          u32le(0),
          Buffer.from([2]),
          u32le(44_100),
          Buffer.alloc(13),
        ])
      : codec === "opus"
        ? Buffer.concat([
            Buffer.from("OpusHead"),
            Buffer.from([1, 2]),
            u16le(312),
            u32le(48_000),
            Buffer.alloc(3),
          ])
        : Buffer.concat([
            Buffer.from([0x7f]),
            Buffer.from("FLAC"),
            Buffer.from([1, 0, 0, 1]),
            Buffer.from("fLaC"),
            Buffer.from([0, 0, 0, 34]),
            streamInfo(48_000, 0),
          ]);
  const pages = [oggPage(7, 0n, head, 2)];
  // A second logical stream whose larger granule must not count.
  pages.push(oggPage(9, 0n, Buffer.from("OpusHead-other"), 2));
  pages.push(oggPage(7, finalGranule / 2n, Buffer.alloc(filler)));
  pages.push(oggPage(7, finalGranule, Buffer.alloc(100), 4));
  pages.push(oggPage(9, 10n ** 12n, Buffer.alloc(50), 4));
  // A page where no packet ends (granule -1) comes last.
  pages.push(oggPage(7, -1n, Buffer.alloc(10)));
  return Buffer.concat(pages);
}

const box = (type: string, ...children: Buffer[]) => {
  const body = Buffer.concat(children);
  return Buffer.concat([u32be(8 + body.length), Buffer.from(type), body]);
};
function mvhd(timescale: number, duration: number, version: 0 | 1 = 0) {
  if (version === 0) {
    return box(
      "mvhd",
      Buffer.from([0, 0, 0, 0]),
      u32be(0),
      u32be(0),
      u32be(timescale),
      u32be(duration),
      Buffer.alloc(80),
    );
  }
  const d = Buffer.alloc(8);
  d.writeBigUInt64BE(BigInt(duration));
  return box(
    "mvhd",
    Buffer.from([1, 0, 0, 0]),
    Buffer.alloc(16),
    u32be(timescale),
    d,
    Buffer.alloc(80),
  );
}

/** MP4 with `moov` after a large `mdat` (the usual layout without "fast start"). */
const mp4 = (moovFirst: boolean, mdatBytes = 3 * 1024 * 1024, header = mvhd(1000, 83_500)) => {
  const ftyp = box("ftyp", Buffer.from("isom"), u32be(512), Buffer.from("isomiso2mp41"));
  const moov = box("moov", header, box("trak", Buffer.alloc(40)));
  const mdat = box("mdat", Buffer.alloc(mdatBytes));
  return Buffer.concat(moovFirst ? [ftyp, moov, mdat] : [ftyp, mdat, moov]);
};

/** EBML element with an ID (its bytes as written) and a body; the size is an 8-byte vint. */
const ebml = (id: number[], ...children: Buffer[]) => {
  const body = Buffer.concat(children);
  const size = Buffer.alloc(8);
  size.writeBigUInt64BE(BigInt(body.length) | (1n << 56n));
  return Buffer.concat([Buffer.from(id), size, body]);
};
function webm(
  durationMs: number | undefined,
  { unknownSegmentSize = false, float32 = false } = {},
) {
  const header = ebml([0x1a, 0x45, 0xdf, 0xa3], ebml([0x42, 0x82], Buffer.from("webm")));
  const scale = ebml([0x2a, 0xd7, 0xb1], Buffer.from([0x0f, 0x42, 0x40])); // 1,000,000 ns
  const duration = Buffer.alloc(float32 ? 4 : 8);
  if (float32) duration.writeFloatBE(durationMs ?? 0);
  else duration.writeDoubleBE(durationMs ?? 0);
  const info = ebml(
    [0x15, 0x49, 0xa9, 0x66],
    scale,
    ...(durationMs === undefined ? [] : [ebml([0x44, 0x89], duration)]),
    ebml([0x4d, 0x80], Buffer.from("test")),
  );
  const seekHead = ebml([0x11, 0x4d, 0x9b, 0x74], Buffer.alloc(30));
  const cluster = ebml([0x1f, 0x43, 0xb6, 0x75], Buffer.alloc(5000));
  const body = Buffer.concat([seekHead, ebml([0xec], Buffer.alloc(100)), info, cluster]);
  const segmentId = Buffer.from([0x18, 0x53, 0x80, 0x67]);
  const size = Buffer.alloc(8);
  size.writeBigUInt64BE(
    unknownSegmentSize ? 0x01ffffffffffffffn : BigInt(body.length) | (1n << 56n),
  );
  return Buffer.concat([header, segmentId, size, body]);
}

/** MPEG-1 layer III, 128 kbit/s, 44.1 kHz, stereo: 417 bytes per frame (without padding), 1152 samples. */
const MP3_HEADER = Buffer.from([0xff, 0xfb, 0x90, 0x00]);
const mp3Frame = (payload?: Buffer) => {
  const frame = Buffer.alloc(417);
  MP3_HEADER.copy(frame);
  payload?.copy(frame, 4 + 32);
  return frame;
};
function id3v2(bytes: number) {
  const header = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);
  header[6] = (bytes >> 21) & 0x7f;
  header[7] = (bytes >> 14) & 0x7f;
  header[8] = (bytes >> 7) & 0x7f;
  header[9] = bytes & 0x7f;
  return Buffer.concat([header, Buffer.alloc(bytes)]);
}
/** CBR: `frames` frames after an ID3v2 tag (and some junk before the first frame), an ID3v1 tag at the end. */
const mp3Cbr = (frames: number) =>
  Buffer.concat([
    id3v2(1000),
    Buffer.from([0, 0, 0xff, 0x00]),
    ...Array.from({ length: frames }, () => mp3Frame()),
    Buffer.concat([Buffer.from("TAG"), Buffer.alloc(125)]),
  ]);
/** VBR with a Xing header in the first frame that names `frames`. */
const mp3Xing = (frames: number, tag = "Xing") =>
  Buffer.concat([
    mp3Frame(Buffer.concat([Buffer.from(tag), u32be(1), u32be(frames)])),
    ...Array.from({ length: 5 }, () => mp3Frame()),
  ]);
const mp3Vbri = (frames: number) =>
  Buffer.concat([
    mp3Frame(Buffer.concat([Buffer.from("VBRI"), Buffer.alloc(6), u32be(0), u32be(frames)])),
    ...Array.from({ length: 5 }, () => mp3Frame()),
  ]);

/** A `ReadAt` over a buffer that records what was read. */
function reader(data: Buffer) {
  const reads: { offset: number; length: number }[] = [];
  const read: ReadAt = async (offset, length) => {
    reads.push({ offset, length });
    return data.subarray(offset, offset + length);
  };
  return { read, reads, duration: () => mediaDuration(read, data.length) };
}
const durationOf = (data: Buffer) => reader(data).duration();

// --- Tests ------------------------------------------------------------------------------------------------------------

describe("mediaDuration", () => {
  test("WAV: data size over byte rate, odd chunks padded, streaming size 0 runs to the end", async () => {
    expect(await durationOf(wav(3))).toBe(3);
    expect(await durationOf(wav(2, { listBefore: true }))).toBe(2);
    expect(await durationOf(wav(2, { dataSize: 0 }))).toBe(2);
    expect(await durationOf(wav(2, { dataSize: 0xffffffff }))).toBe(2);
  });

  test("FLAC: total samples over sample rate; unknown total → none", async () => {
    expect(await durationOf(flac(44_100, 44_100 * 90 + 22_050))).toBe(90.5);
    expect(await durationOf(flac(44_100, 0))).toBeUndefined();
  });

  test("MP3: Xing, Info and VBRI frame counts, CBR from the size without the ID3 tags", async () => {
    // 1152 samples per frame at 44.1 kHz.
    expect(await durationOf(mp3Xing(3828))).toBe(99.997);
    expect(await durationOf(mp3Xing(3828, "Info"))).toBe(99.997);
    expect(await durationOf(mp3Vbri(1914))).toBe(49.998);
    // 100 frames of 417 bytes at 128 kbit/s
    expect(await durationOf(mp3Cbr(100))).toBe(2.606);
  });

  test("Ogg: last granule of the first stream, for Vorbis, Opus (with pre-skip) and FLAC", async () => {
    expect(await durationOf(ogg("vorbis", 44_100n * 61n))).toBe(61);
    expect(await durationOf(ogg("opus", 48_000n * 10n + 312n))).toBe(10);
    expect(await durationOf(ogg("flac", 48_000n * 5n))).toBe(5);
  });

  test("MP4: mvhd in moov, before or after a large mdat, version 0 and 1, reading only headers", async () => {
    expect(await durationOf(mp4(true))).toBe(83.5);
    const late = reader(mp4(false));
    expect(await late.duration()).toBe(83.5);
    expect(late.reads.reduce((sum, r) => sum + r.length, 0)).toBeLessThan(1024);
    expect(await durationOf(mp4(false, 100, mvhd(90_000, 90_000 * 7200, 1)))).toBe(7200);
    // Unknown duration (all ones) and timescale 0: none.
    expect(await durationOf(mp4(true, 100, mvhd(1000, 0xffffffff)))).toBeUndefined();
    expect(await durationOf(mp4(true, 100, mvhd(0, 1000)))).toBeUndefined();
  });

  test("MP4: a fragmented file takes the duration from mvex/mehd", async () => {
    const mehd = box("mehd", Buffer.from([0, 0, 0, 0]), u32be(12_000));
    const file = Buffer.concat([
      box("ftyp", Buffer.from("iso6"), u32be(0)),
      box("moov", mvhd(1000, 0), box("mvex", mehd)),
      box("moof", Buffer.alloc(20)),
    ]);
    expect(await durationOf(file)).toBe(12);
  });

  test("WebM: Duration times TimecodeScale, as float64 or float32, with an unknown segment size", async () => {
    expect(await durationOf(webm(12_345))).toBe(12.345);
    expect(await durationOf(webm(1500, { float32: true }))).toBe(1.5);
    expect(await durationOf(webm(4000, { unknownSegmentSize: true }))).toBe(4);
    // Recorded live (MediaRecorder): no Duration.
    expect(await durationOf(webm(undefined))).toBeUndefined();
  });

  const samples: [string, Buffer][] = [
    ["WAV", wav(1)],
    ["FLAC", flac(44_100, 44_100)],
    ["MP3 Xing", mp3Xing(100)],
    ["MP3 CBR", mp3Cbr(20)],
    ["Ogg", ogg("vorbis", 44_100n)],
    ["MP4", mp4(true, 2000)],
    ["MP4 late moov", mp4(false, 2000)],
    ["WebM", webm(1000)],
  ];

  test.each(samples)("%s cut short or damaged: no duration, no error", async (_name, data) => {
    for (const length of [0, 3, 11, 12, 20, 40, 64, 100, Math.floor(data.length / 2)]) {
      const value = await durationOf(data.subarray(0, length));
      // Cut in the middle, a CBR MP3 or a WAV with its header intact can still give a (shorter) duration.
      if (value !== undefined) expect(value).toBeGreaterThan(0);
    }
    const garbled = Buffer.from(data);
    for (let i = 4; i < Math.min(garbled.length, 400); i += 7) garbled[i] = 0xff;
    await expect(durationOf(garbled)).resolves.not.toThrow();
  });

  test("unknown formats and random bytes: none", async () => {
    expect(await durationOf(Buffer.from("just some text, not audio at all"))).toBeUndefined();
    expect(await durationOf(Buffer.alloc(5000))).toBeUndefined();
    expect(await durationOf(Buffer.alloc(5000, 0xff))).toBeUndefined();
  });

  test("a crafted file cannot make it read without end", async () => {
    // 10,000 empty `free` boxes in front of `moov`: the walk stops early.
    const free = Buffer.concat(Array.from({ length: 10_000 }, () => box("free")));
    const file = Buffer.concat([
      box("ftyp", Buffer.from("isom")),
      free,
      box("moov", mvhd(1000, 1000)),
    ]);
    const crafted = reader(file);
    expect(await crafted.duration()).toBeUndefined();
    expect(crafted.reads.length).toBeLessThanOrEqual(MAX_MEDIA_READS);
    // A box that claims to be shorter than its own header.
    const broken = Buffer.concat([u32be(4), Buffer.from("ftyp"), Buffer.alloc(100)]);
    expect(await durationOf(broken)).toBeUndefined();
  });

  test("an aborted signal rejects", async () => {
    const { read } = reader(wav(1));
    await expect(mediaDuration(read, 100, AbortSignal.abort(new Error("time")))).rejects.toThrow(
      "time",
    );
  });
});

describe("applyAutoMetadata: audio and video", () => {
  function setup() {
    const dataDir = mkdtempSync(join(tmpdir(), "kiste-media-"));
    const db = openDb(dataDir);
    const local = createLocalBlobStore(join(dataDir, "blobs"));
    const ranges: (object | undefined)[] = [];
    const blobs: BlobStore = {
      ...local,
      get: (sha256, range) => {
        ranges.push(range);
        return local.get(sha256, range);
      },
    };
    const asset = createAsset(db, { project: createProject(db, { name: "P" }).id, name: "A" });
    const version = async (path: string, data: Buffer, mime: string) => {
      const { sha256, size } = await local.put(Readable.from([data]));
      registerBlob(db, { sha256, size, mime });
      return createVersion(db, { assetId: asset.id, files: [{ path, sha256, role: "main" }] }).id;
    };
    return { db, blobs, ranges, version };
  }

  test.each([
    ["clip.wav", "audio/wav", wav(2), 2],
    ["song.mp3", "audio/mpeg", mp3Xing(3828), 99.997],
    ["song.ogg", "application/octet-stream", ogg("vorbis", 44_100n * 3n), 3],
    ["clip.mp4", "video/mp4", mp4(false), 83.5],
    ["clip.webm", "video/webm", webm(2500), 2.5],
  ])(
    "%s (%s) gets media.durationSeconds, read in ranges only",
    async (path, mime, data, expected) => {
      const { db, blobs, ranges, version } = setup();
      const auto = (await applyAutoMetadata(db, blobs, await version(path, data, mime))).metadata
        .auto;
      expect(auto).toEqual({ media: { durationSeconds: expected } });
      expect(ranges.length).toBeGreaterThan(0);
      expect(ranges.every((range) => range !== undefined)).toBe(true);
    },
  );

  test("a broken audio file: no media key and no warning", async () => {
    const { db, blobs, version } = setup();
    const id = await version("broken.wav", Buffer.from("RIFF\0\0\0\0WAVE"), "audio/wav");
    expect((await applyAutoMetadata(db, blobs, id)).metadata).toEqual({});
  });

  test("a video above the metadata size limit is still read (only its headers)", async () => {
    const { db, blobs } = setup();
    const data = mp4(false);
    const { sha256 } = await blobs.put(Readable.from([data]));
    // The row claims more than the limit (a long film); `moov` is found before the walk reaches the claimed end.
    registerBlob(db, { sha256, size: MAX_METADATA_BYTES + 1, mime: "video/mp4" });
    const asset = createAsset(db, { project: createProject(db, { name: "Big" }).id, name: "V" });
    const id = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "v.mp4", sha256, role: "main" }],
    }).id;
    expect((await applyAutoMetadata(db, blobs, id)).metadata.auto).toEqual({
      media: { durationSeconds: 83.5 },
    });
  });
});

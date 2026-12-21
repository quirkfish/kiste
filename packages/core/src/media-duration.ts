// Duration of audio and video files (F-5, #52), read from container headers with ranged reads instead of loading the
// file: WAV, FLAC, MP3, Ogg (Vorbis, Opus, FLAC), MP4/MOV and WebM/Matroska. The files are uploaded and not
// trustworthy: every read is capped (`MAX_MEDIA_READ_BYTES`, `MAX_MEDIA_READS`), every loop is bounded by the bytes
// read, and the reader awaits between two reads, so it neither holds the event loop nor memory (ADR 0037). A file that
// is unknown, truncated or broken simply has no duration: `undefined`, never an exception.

/** Reads up to `length` bytes at `offset` (fewer at the end of the file). */
export type ReadAt = (offset: number, length: number) => Promise<Buffer>;

/** No single read is larger; the MP3 frame search and the Ogg tail use at most this much. */
export const MAX_MEDIA_READ_BYTES = 256 * 1024;
/** At most this many reads per file (box and element walks read a header each). */
export const MAX_MEDIA_READS = 64;
/** Container walks (RIFF chunks, MP4 boxes, Matroska elements, ID3 tags) stop after this many entries. */
const MAX_WALK_STEPS = 48;

/** The value stored under `metadata.auto.media`. */
export type MediaInfo = { durationSeconds: number };

class OutOfReads extends Error {}

/** A `ReadAt` that counts reads and checks `signal` before each one. */
function budgeted(read: ReadAt, signal?: AbortSignal): ReadAt {
  let reads = 0;
  return async (offset, length) => {
    signal?.throwIfAborted();
    if (++reads > MAX_MEDIA_READS) throw new OutOfReads();
    if (!Number.isSafeInteger(offset) || offset < 0) return Buffer.alloc(0);
    return read(offset, Math.min(length, MAX_MEDIA_READ_BYTES));
  };
}

/** A plausible duration rounded to milliseconds, otherwise `undefined`. */
const seconds = (value: number) =>
  Number.isFinite(value) && value > 0 && value < 1e9 ? Math.round(value * 1000) / 1000 : undefined;

const ascii = (buf: Buffer, start: number, end: number) => buf.toString("latin1", start, end);

/**
 * The duration of `size` bytes readable through `read`, or `undefined`. The format comes from the first bytes, not
 * from the MIME type. Throws only when `signal` fires (the time limit).
 */
export async function mediaDuration(
  read: ReadAt,
  size: number,
  signal?: AbortSignal,
): Promise<number | undefined> {
  const at = budgeted(read, signal);
  try {
    const head = await at(0, 64);
    if (head.length < 12) return undefined;
    const tag = ascii(head, 0, 4);
    if (tag === "RIFF" && ascii(head, 8, 12) === "WAVE") return await wavDuration(at, size);
    if (tag === "fLaC")
      return ((head[4] as number) & 0x7f) === 0 ? flacStreamInfo(head.subarray(8)) : undefined;
    if (tag === "OggS") return await oggDuration(at, size);
    if (head.readUInt32BE(0) === 0x1a45dfa3) return await matroskaDuration(at, size);
    if (MP4_TOP_BOXES.has(ascii(head, 4, 8))) return await mp4Duration(at, size);
    return await mp3Duration(at, size);
  } catch (err) {
    if (signal?.aborted) throw err;
    return undefined;
  }
}

// --- WAV -------------------------------------------------------------------------------------------------------------

/** RIFF chunks: `fmt ` gives bytes per second, `data` the length of the samples. */
async function wavDuration(at: ReadAt, size: number) {
  let byteRate = 0;
  for (let pos = 12, step = 0; pos + 8 <= size && step < MAX_WALK_STEPS; step++) {
    const header = await at(pos, 24);
    if (header.length < 8) return undefined;
    const id = ascii(header, 0, 4);
    const length = header.readUInt32LE(4);
    if (id === "fmt ") {
      if (header.length < 20) return undefined;
      byteRate = header.readUInt32LE(16);
    } else if (id === "data") {
      // Streaming writers leave the size at 0 or 0xFFFFFFFF; then the data runs to the end of the file.
      const available = size - (pos + 8);
      const bytes = length === 0 || length === 0xffffffff ? available : Math.min(length, available);
      return byteRate > 0 ? seconds(bytes / byteRate) : undefined;
    }
    pos += 8 + length + (length % 2);
  }
  return undefined;
}

// --- FLAC ------------------------------------------------------------------------------------------------------------

/** STREAMINFO: sample rate (20 bits) and total samples (36 bits); 0 samples means unknown. */
function flacStreamInfo(info: Buffer) {
  if (info.length < 18) return undefined;
  const rate = (info.readUInt32BE(10) >>> 12) & 0xfffff;
  const samples = ((info[13] as number) & 0x0f) * 2 ** 32 + info.readUInt32BE(14);
  return rate > 0 && samples > 0 ? seconds(samples / rate) : undefined;
}

// --- Ogg -------------------------------------------------------------------------------------------------------------

/**
 * The first page names the codec and its sample rate; the last page of the same stream has the final granule position
 * (samples). Only the last `MAX_MEDIA_READ_BYTES` are searched for it.
 */
async function oggDuration(at: ReadAt, size: number) {
  const first = await at(0, 512);
  if (first.length < 28) return undefined;
  const serial = first.readUInt32LE(14);
  const segments = first[26] as number;
  const packet = first.subarray(27 + segments);
  let rate = 0;
  let preSkip = 0;
  if (packet[0] === 1 && ascii(packet, 1, 7) === "vorbis" && packet.length >= 16) {
    rate = packet.readUInt32LE(12);
  } else if (ascii(packet, 0, 8) === "OpusHead" && packet.length >= 12) {
    rate = 48_000; // Opus granules always count 48 kHz
    preSkip = packet.readUInt16LE(10);
  } else if (packet[0] === 0x7f && ascii(packet, 1, 5) === "FLAC" && packet.length >= 30) {
    rate = (packet.readUInt32BE(27) >>> 12) & 0xfffff;
  }
  if (rate <= 0) return undefined;

  const tailStart = Math.max(0, size - MAX_MEDIA_READ_BYTES);
  const tail = await at(tailStart, size - tailStart);
  for (let i = tail.lastIndexOf("OggS"); i >= 0; i = i > 0 ? tail.lastIndexOf("OggS", i - 1) : -1) {
    if (i + 27 > tail.length || tail.readUInt32LE(i + 14) !== serial) continue;
    const granule = tail.readBigInt64LE(i + 6);
    // -1: no packet ends on this page.
    if (granule < 0n) continue;
    return seconds((Number(granule) - preSkip) / rate);
  }
  return undefined;
}

// --- MP4 / MOV -------------------------------------------------------------------------------------------------------

/** Top-level boxes an MP4 or QuickTime file starts with. */
const MP4_TOP_BOXES = new Set(["ftyp", "moov", "mdat", "free", "skip", "wide", "pnot"]);

type Box = { type: string; start: number; body: number; end: number };

/** The boxes in `[start, end)`, read header by header; `onBox` returns a value to stop. */
async function walkBoxes<T>(
  at: ReadAt,
  start: number,
  end: number,
  onBox: (box: Box) => Promise<T | undefined>,
): Promise<T | undefined> {
  for (let pos = start, step = 0; pos + 8 <= end && step < MAX_WALK_STEPS; step++) {
    const header = await at(pos, 16);
    if (header.length < 8) return undefined;
    let length = header.readUInt32BE(0);
    let body = pos + 8;
    if (length === 1) {
      if (header.length < 16) return undefined;
      length = Number(header.readBigUInt64BE(8));
      body = pos + 16;
    } else if (length === 0) {
      length = end - pos;
    }
    if (length < body - pos) return undefined;
    const box = { type: ascii(header, 4, 8), start: pos, body, end: Math.min(pos + length, end) };
    const found = await onBox(box);
    if (found !== undefined) return found;
    pos += length;
  }
  return undefined;
}

/** `mvhd` in `moov`: duration over timescale; a fragmented file has it in `mvex/mehd` instead. */
async function mp4Duration(at: ReadAt, size: number) {
  return walkBoxes(at, 0, size, async (top) => {
    if (top.type !== "moov") return undefined;
    let timescale = 0;
    let duration = 0;
    await walkBoxes(at, top.body, top.end, async (child) => {
      if (child.type === "mvhd") {
        const mvhd = await at(child.body, 32);
        const v1 = mvhd[0] === 1;
        if (mvhd.length < (v1 ? 32 : 20)) return true;
        timescale = mvhd.readUInt32BE(v1 ? 20 : 12);
        const value = v1 ? mvhd.readBigUInt64BE(24) : BigInt(mvhd.readUInt32BE(16));
        // All ones means "unknown" in both versions.
        const unknown = v1 ? value === 0xffffffffffffffffn : value === 0xffffffffn;
        duration = unknown ? 0 : Number(value);
        return duration > 0 ? true : undefined;
      }
      if (child.type === "mvex" && timescale > 0) {
        return walkBoxes(at, child.body, child.end, async (box) => {
          if (box.type !== "mehd") return undefined;
          const mehd = await at(box.body, 12);
          const v1 = mehd[0] === 1;
          if (mehd.length < (v1 ? 12 : 8)) return true;
          duration = v1 ? Number(mehd.readBigUInt64BE(4)) : mehd.readUInt32BE(4);
          return true;
        });
      }
      return undefined;
    });
    return timescale > 0 ? (seconds(duration / timescale) ?? null) : null;
  }).then((value) => value ?? undefined);
}

// --- WebM / Matroska -------------------------------------------------------------------------------------------------

const EBML_SEGMENT = 0x18538067;
const EBML_INFO = 0x1549a966;
const EBML_CLUSTER = 0x1f43b675;
const EBML_TIMECODE_SCALE = 0x2ad7b1;
const EBML_DURATION = 0x4489;

/** A variable-length integer at `pos`: its value (marker bit removed unless `keepMarker`) and its length. */
function vint(buf: Buffer, pos: number, keepMarker: boolean) {
  const first = buf[pos];
  if (first === undefined || first === 0) return undefined;
  const length = Math.clz32(first) - 23;
  if (pos + length > buf.length) return undefined;
  let value = keepMarker ? first : first & (0xff >> length);
  let allOnes = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    const byte = buf[pos + i] as number;
    value = value * 256 + byte;
    if (byte !== 0xff) allOnes = false;
  }
  return { value, length, unknown: !keepMarker && allOnes };
}

type Element = { id: number; body: number; end: number };

/** The element header at `pos` (ID and size); an unknown size runs to `end`. */
async function element(at: ReadAt, pos: number, end: number): Promise<Element | undefined> {
  const header = await at(pos, 12);
  const id = vint(header, 0, true);
  const length = id && vint(header, id.length, false);
  if (!id || !length) return undefined;
  const body = pos + id.length + length.length;
  return { id: id.value, body, end: length.unknown ? end : Math.min(body + length.value, end) };
}

/** EBML header, then `Segment`, in it `Info` with `TimecodeScale` (ns, default 1 ms) and `Duration` (a float). */
async function matroskaDuration(at: ReadAt, size: number) {
  const ebml = await element(at, 0, size);
  if (!ebml) return undefined;
  const segment = await element(at, ebml.end, size);
  if (!segment || segment.id !== EBML_SEGMENT) return undefined;
  for (let pos = segment.body, step = 0; pos < segment.end && step < MAX_WALK_STEPS; step++) {
    const child = await element(at, pos, segment.end);
    if (!child || child.id === EBML_CLUSTER) return undefined;
    if (child.id === EBML_INFO) {
      const info = await at(child.body, child.end - child.body);
      let scale = 1_000_000;
      let duration: number | undefined;
      for (let p = 0; p < info.length; ) {
        const id = vint(info, p, true);
        const length = id && vint(info, p + id.length, false);
        if (!id || !length || length.unknown) break;
        const body = p + id.length + length.length;
        if (body + length.value > info.length) break;
        if (id.value === EBML_TIMECODE_SCALE && length.value >= 1 && length.value <= 6) {
          scale = info.readUIntBE(body, length.value);
        } else if (id.value === EBML_DURATION && (length.value === 4 || length.value === 8)) {
          duration = length.value === 4 ? info.readFloatBE(body) : info.readDoubleBE(body);
        }
        p = body + length.value;
      }
      return duration === undefined ? undefined : seconds((duration * scale) / 1e9);
    }
    pos = child.end;
  }
  return undefined;
}

// --- MP3 -------------------------------------------------------------------------------------------------------------

const MP3_BITRATES: Record<string, number[]> = {
  // MPEG-1 layers I, II, III; MPEG-2/2.5 layer I, layers II and III (kbit/s, index 1 to 14).
  "1-1": [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  "1-2": [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  "1-3": [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  "2-1": [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  "2-2": [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const MP3_SAMPLE_RATES = [44_100, 48_000, 32_000];

type Mp3Frame = {
  mpeg1: boolean;
  layer: number;
  bitrate: number;
  sampleRate: number;
  mono: boolean;
  length: number;
  samples: number;
};

/** The MPEG audio frame header at `pos`, or `undefined` if there is none (free format counts as none). */
function mp3Frame(buf: Buffer, pos: number): Mp3Frame | undefined {
  if (pos + 4 > buf.length) return undefined;
  const header = buf.readUInt32BE(pos);
  if (header >>> 21 !== 0x7ff) return undefined;
  const version = (header >>> 19) & 3; // 0: 2.5, 2: 2, 3: 1
  const layer = 4 - ((header >>> 17) & 3);
  const bitrateIndex = (header >>> 12) & 15;
  const rateIndex = (header >>> 10) & 3;
  if (
    version === 1 ||
    layer === 4 ||
    bitrateIndex === 0 ||
    bitrateIndex === 15 ||
    rateIndex === 3
  ) {
    return undefined;
  }
  const mpeg1 = version === 3;
  const table = mpeg1 ? `1-${layer}` : layer === 1 ? "2-1" : "2-2";
  const bitrate = (MP3_BITRATES[table]?.[bitrateIndex - 1] ?? 0) * 1000;
  const sampleRate = (MP3_SAMPLE_RATES[rateIndex] ?? 0) / (mpeg1 ? 1 : version === 2 ? 2 : 4);
  const padding = (header >>> 9) & 1;
  const samples = layer === 1 ? 384 : layer === 3 && !mpeg1 ? 576 : 1152;
  const length =
    layer === 1
      ? (Math.floor((12 * bitrate) / sampleRate) + padding) * 4
      : Math.floor(((samples / 8) * bitrate) / sampleRate) + padding;
  return { mpeg1, layer, bitrate, sampleRate, mono: ((header >>> 6) & 3) === 3, length, samples };
}

/**
 * Skips ID3v2 tags, finds the first frame (confirmed by the frame after it) within `MAX_MEDIA_READ_BYTES`, then takes
 * the frame count from a Xing/Info or VBRI header; without one the file counts as constant bitrate.
 */
async function mp3Duration(at: ReadAt, size: number) {
  let start = 0;
  for (let step = 0; step < MAX_WALK_STEPS; step++) {
    const id3 = await at(start, 10);
    if (id3.length < 10 || ascii(id3, 0, 3) !== "ID3") break;
    const tagSize =
      ((id3[6] as number) << 21) |
      ((id3[7] as number) << 14) |
      ((id3[8] as number) << 7) |
      (id3[9] as number);
    start += 10 + tagSize + ((id3[5] as number) & 0x10 ? 10 : 0);
  }
  const buf = await at(start, MAX_MEDIA_READ_BYTES);
  let frame: Mp3Frame | undefined;
  let offset = 0;
  for (; offset + 4 <= buf.length; offset++) {
    if (buf[offset] !== 0xff) continue;
    const candidate = mp3Frame(buf, offset);
    if (!candidate) continue;
    const next = offset + candidate.length;
    // The next frame confirms it, unless the file ends right there.
    if (next + 4 > buf.length ? start + next >= size : mp3Frame(buf, next)) {
      frame = candidate;
      break;
    }
  }
  if (!frame) return undefined;

  const sideInfo =
    frame.layer !== 3 ? 0 : frame.mpeg1 ? (frame.mono ? 17 : 32) : frame.mono ? 9 : 17;
  const xing = offset + 4 + sideInfo;
  const tag = ascii(buf, xing, xing + 4);
  if (
    (tag === "Xing" || tag === "Info") &&
    xing + 12 <= buf.length &&
    buf.readUInt32BE(xing + 4) & 1
  ) {
    return seconds((buf.readUInt32BE(xing + 8) * frame.samples) / frame.sampleRate);
  }
  const vbri = offset + 4 + 32;
  if (ascii(buf, vbri, vbri + 4) === "VBRI" && vbri + 18 <= buf.length) {
    return seconds((buf.readUInt32BE(vbri + 14) * frame.samples) / frame.sampleRate);
  }
  // An ID3v1 tag (128 bytes, "TAG") at the end is not audio.
  const last = size >= 128 ? await at(size - 128, 3) : Buffer.alloc(0);
  const end = ascii(last, 0, 3) === "TAG" ? size - 128 : size;
  return seconds(((end - start - offset) * 8) / frame.bitrate);
}

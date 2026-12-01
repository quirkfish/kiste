// Metrics of OBJ and STL models: triangles, meshes, materials and bounding box, read as a stream of chunks without
// holding the file in memory or copying it several times. The files are uploaded and not trustworthy: no regular
// expressions on lines, every line at most `MAX_LINE_BYTES` long, a few bits of memory per vertex, and the reader checks
// `signal` (time limit) between two chunks instead of running synchronously to the end.
import { isHiddenByEngine, MAX_HINT_NAME_LENGTH } from "./engine-hints.ts";
import type { MeshFormat } from "./index.ts";

/** A line (with `\` continuations) may not be longer; otherwise the file counts as unreadable. */
export const MAX_LINE_BYTES = 1024 * 1024;
/** At most this many distinct material names (`usemtl`) are counted. */
const MAX_MATERIAL_NAMES = 10_000;

/** The metrics as stored under `metadata.auto.model`. */
export type MeshMetrics = {
  meshes: number;
  triangles: number;
  materials: number;
  /** OBJ names textures only in the `.mtl`, STL has none: always 0. */
  textures: number;
  animations: number;
  /** In file units and file axes; missing without faces. */
  boundingBox?: { min: number[]; max: number[]; size: number[] };
  source: MeshFormat;
  /** The file names no unit: the dimensions are file units, to be read with `metadata.model.unit` (meters if omitted). */
  unitAssumed: true;
  /** How many OBJ objects (`o`/`g`) a game engine does not draw (`isHiddenByEngine`); only if there are any. */
  hiddenNodes?: number;
};

/** Opens the file (twice for OBJ, if needed) as a stream of chunks. */
export type OpenStream = () => Promise<AsyncIterable<Uint8Array>>;

const isSpace = (byte: number) => byte === 32 || (byte >= 9 && byte <= 13);

class Box {
  min = [Infinity, Infinity, Infinity];
  max = [-Infinity, -Infinity, -Infinity];
  add(x: number, y: number, z: number) {
    // Non-finite values (`nan`, `inf`) do not count; the viewer could not show them either.
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    const { min, max } = this;
    if (x < (min[0] as number)) min[0] = x;
    if (y < (min[1] as number)) min[1] = y;
    if (z < (min[2] as number)) min[2] = z;
    if (x > (max[0] as number)) max[0] = x;
    if (y > (max[1] as number)) max[1] = y;
    if (z > (max[2] as number)) max[2] = z;
  }
  get result(): MeshMetrics["boundingBox"] {
    if (!((this.min[0] as number) <= (this.max[0] as number))) return undefined;
    return {
      min: [...this.min],
      max: [...this.max],
      size: this.max.map((v, i) => v - (this.min[i] as number)),
    };
  }
}

/**
 * Splits a stream into lines (without `\n`, without a trailing `\r`). A line ending in `\` continues in the next one
 * (as in three.js's OBJLoader: without a space in between). Only what spans the boundary of two chunks is copied;
 * `line` reads the other lines directly in the chunk.
 */
class LineSplitter {
  private carry: Buffer | undefined;
  private pending: Buffer | undefined;
  private readonly line: (buf: Buffer, start: number, end: number) => void;
  constructor(line: (buf: Buffer, start: number, end: number) => void) {
    this.line = line;
  }

  push(chunk: Buffer) {
    let start = 0;
    if (this.carry) {
      const nl = chunk.indexOf(10);
      if (nl === -1) {
        this.carry = this.capped(Buffer.concat([this.carry, chunk]));
        return;
      }
      const joined = this.capped(Buffer.concat([this.carry, chunk.subarray(0, nl)]));
      this.carry = undefined;
      this.complete(joined, 0, joined.length);
      start = nl + 1;
    }
    for (let nl = chunk.indexOf(10, start); nl !== -1; nl = chunk.indexOf(10, start)) {
      this.complete(chunk, start, nl);
      start = nl + 1;
    }
    if (start < chunk.length) this.carry = this.capped(Buffer.from(chunk.subarray(start)));
  }

  finish() {
    const rest = this.carry;
    this.carry = undefined;
    if (rest) this.complete(rest, 0, rest.length);
    const pending = this.pending;
    this.pending = undefined;
    if (pending) this.line(pending, 0, pending.length);
  }

  private capped(buf: Buffer) {
    if (buf.length > MAX_LINE_BYTES) throw new Error(`line longer than ${MAX_LINE_BYTES} bytes`);
    return buf;
  }

  private complete(buf: Buffer, start: number, end: number) {
    let [b, s, e] = [buf, start, end];
    if (e > s && b[e - 1] === 13) e--;
    if (this.pending) {
      b = this.capped(Buffer.concat([this.pending, b.subarray(s, e)]));
      [s, e] = [0, b.length];
      this.pending = undefined;
    }
    if (e > s && b[e - 1] === 92) {
      this.pending = Buffer.from(b.subarray(s, e - 1));
      return;
    }
    this.line(b, s, e);
  }
}

/** One bit per vertex, grows as needed. */
class BitSet {
  bits = new Uint8Array(1024);
  set(i: number) {
    const byte = i >> 3;
    if (byte >= this.bits.length) {
      const grown = new Uint8Array(Math.max(this.bits.length * 2, byte + 1));
      grown.set(this.bits);
      this.bits = grown;
    }
    this.bits[byte] = (this.bits[byte] as number) | (1 << (i & 7));
  }
  has(i: number) {
    return (((this.bits[i >> 3] ?? 0) >> (i & 7)) & 1) === 1;
  }
  or(other: BitSet) {
    for (let i = 0; i < other.bits.length; i++) {
      if (other.bits[i]) this.setByte(i, other.bits[i] as number);
    }
  }
  private setByte(byte: number, value: number) {
    if (byte >= this.bits.length) this.set(byte * 8);
    this.bits[byte] = (this.bits[byte] as number) | value;
  }
}

/** Reads the tokens of a line one after another: `next()` returns start and end of the next one, or `undefined`. */
class Tokens {
  pos: number;
  readonly buf: Buffer;
  readonly end: number;
  constructor(buf: Buffer, start: number, end: number) {
    this.buf = buf;
    this.pos = start;
    this.end = end;
  }
  next(): [number, number] | undefined {
    const { buf, end } = this;
    let s = this.pos;
    while (s < end && isSpace(buf[s] as number)) s++;
    if (s >= end) return undefined;
    let e = s;
    while (e < end && !isSpace(buf[e] as number)) e++;
    this.pos = e;
    return [s, e];
  }
  float(): number {
    const token = this.next();
    // Like three.js (`parseFloat`): a missing or broken value is NaN and does not count in the bounding box.
    return token ? Number.parseFloat(this.buf.toString("latin1", token[0], token[1])) : Number.NaN;
  }
  /** The rest of the line without surrounding whitespace, as UTF-8, at most `max` bytes. */
  rest(max: number): string {
    const { buf, end } = this;
    let s = this.pos;
    let e = end;
    while (s < e && isSpace(buf[s] as number)) s++;
    while (e > s && isSpace(buf[e - 1] as number)) e--;
    return buf.toString("utf8", s, Math.min(e, s + max));
  }
}

const equalsAscii = (buf: Buffer, s: number, e: number, word: string) => {
  if (e - s !== word.length) return false;
  for (let i = 0; i < word.length; i++) {
    if (buf[s + i] !== word.charCodeAt(i)) return false;
  }
  return true;
};

/**
 * The vertex of a token like `7`, `-1`, `7/2`, `7//3` (before the first `/`), from 0, resolved against the number of
 * vertices read so far (`count`): negative values count from the end. As in three.js there is no lookahead to later
 * vertices. Invalid (no index, 0, out of range) is an error.
 */
function vertexIndex(buf: Buffer, s: number, e: number, count: number): number {
  let i = s;
  const negative = buf[i] === 45;
  if (negative) i++;
  let value = 0;
  let digits = 0;
  for (; i < e && buf[i] !== 47; i++) {
    const digit = (buf[i] as number) - 48;
    if (digit < 0 || digit > 9 || digits >= 15) throw new Error("invalid face index");
    value = value * 10 + digit;
    digits++;
  }
  if (digits === 0 || value === 0) throw new Error("invalid face index");
  const index = negative ? count - value : value - 1;
  if (index < 0 || index >= count) throw new Error("face references an unknown vertex");
  return index;
}

/** An object (`o`/`g`) as in three.js's OBJLoader; the first one exists without a name and takes the first name. */
type ObjObject = { hidden: boolean; faces: boolean; declared: boolean };

/** First pass through an OBJ: counts, the overall box and which vertices visible faces use. */
class ObjScanner {
  vertices = 0;
  triangles = 0;
  meshes = 0;
  hiddenNodes = 0;
  readonly materials = new Set<string>();
  readonly all = new Box();
  /** Vertices of visible faces in named objects. */
  readonly visible = new BitSet();
  /** Vertices of faces before the first `o`/`g`: whether they are visible is decided only by the first name. */
  readonly initial = new BitSet();
  private initialTriangles = 0;
  private object: ObjObject = { hidden: false, faces: false, declared: false };

  readonly splitter = new LineSplitter((buf, start, end) => this.line(buf, start, end));

  private line(buf: Buffer, start: number, end: number) {
    const tokens = new Tokens(buf, start, end);
    const keyword = tokens.next();
    if (!keyword) return;
    const [ks, ke] = keyword;
    const first = buf[ks];
    if (ke - ks === 1 && first === 118) {
      // v x y z
      this.all.add(tokens.float(), tokens.float(), tokens.float());
      this.vertices++;
    } else if (ke - ks === 1 && first === 102) {
      this.face(tokens);
    } else if (ke - ks === 1 && (first === 111 || first === 103)) {
      // Enough bytes for `MAX_HINT_NAME_LENGTH` characters in UTF-8 plus one: longer names are never a hint.
      this.startObject(tokens.rest((MAX_HINT_NAME_LENGTH + 1) * 4));
    } else if (equalsAscii(buf, ks, ke, "usemtl")) {
      if (this.materials.size < MAX_MATERIAL_NAMES) this.materials.add(tokens.rest(1024));
    }
  }

  private face(tokens: Tokens) {
    const { object } = this;
    const target = !object.declared ? this.initial : object.hidden ? undefined : this.visible;
    let corners = 0;
    for (let token = tokens.next(); token; token = tokens.next()) {
      const index = vertexIndex(tokens.buf, token[0], token[1], this.vertices);
      target?.set(index);
      corners++;
    }
    if (corners < 3) return;
    // A polygon with n corners becomes a fan of n − 2 triangles (like three.js).
    if (!object.declared) this.initialTriangles += corners - 2;
    else if (!object.hidden) this.triangles += corners - 2;
    object.faces = true;
  }

  private startObject(name: string) {
    const hidden = isHiddenByEngine(name);
    if (hidden) this.hiddenNodes++;
    if (!this.object.declared) {
      // three.js renames the first, unnamed object instead of starting a new one: its faces belong to the name.
      this.settleInitial(hidden);
      this.object = { hidden, faces: this.object.faces, declared: true };
      return;
    }
    this.closeObject();
    this.object = { hidden, faces: false, declared: true };
  }

  private settleInitial(hidden: boolean) {
    if (!hidden) {
      this.visible.or(this.initial);
      this.triangles += this.initialTriangles;
    }
    this.initialTriangles = 0;
    this.initial.bits = new Uint8Array(0);
  }

  private closeObject() {
    if (this.object.faces && !this.object.hidden) this.meshes++;
  }

  finish() {
    this.splitter.finish();
    if (!this.object.declared) this.settleInitial(false);
    this.closeObject();
  }

  /** Do visible faces use all vertices? Then the overall box is the one we want. */
  allVisible() {
    for (let i = 0; i < this.vertices; i++) if (!this.visible.has(i)) return false;
    return true;
  }
}

/** Second pass (only with unused or hidden vertices): the box of the visible vertices. */
class ObjBoxScanner {
  private vertex = 0;
  private readonly used: BitSet;
  readonly box = new Box();
  constructor(used: BitSet) {
    this.used = used;
  }
  readonly splitter = new LineSplitter((buf, start, end) => {
    const tokens = new Tokens(buf, start, end);
    const keyword = tokens.next();
    if (!keyword || keyword[1] - keyword[0] !== 1 || buf[keyword[0]] !== 118) return;
    if (this.used.has(this.vertex)) this.box.add(tokens.float(), tokens.float(), tokens.float());
    this.vertex++;
  });
}

async function each(open: OpenStream, signal: AbortSignal, push: (chunk: Buffer) => void) {
  for await (const chunk of await open()) {
    signal.throwIfAborted();
    push(
      Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length),
    );
  }
  signal.throwIfAborted();
}

/** Metrics of an OBJ. An error (broken face, line too long) or `signal` aborts with an exception. */
export async function objMetrics(open: OpenStream, signal: AbortSignal): Promise<MeshMetrics> {
  const scan = new ObjScanner();
  await each(open, signal, (chunk) => scan.splitter.push(chunk));
  scan.finish();
  let box = scan.all.result;
  if (box && !scan.allVisible()) {
    const second = new ObjBoxScanner(scan.visible);
    await each(open, signal, (chunk) => second.splitter.push(chunk));
    second.splitter.finish();
    box = second.box.result;
  }
  return {
    meshes: scan.meshes,
    triangles: scan.triangles,
    materials: scan.materials.size,
    textures: 0,
    animations: 0,
    ...(box && { boundingBox: box }),
    source: "obj",
    unitAssumed: true,
    ...(scan.hiddenNodes > 0 && { hiddenNodes: scan.hiddenNodes }),
  };
}

const STL_HEADER = 84;
const STL_RECORD = 50;

/** Does the file start (after whitespace) with `solid`? Then it is ASCII, unless the size exactly fits a binary one. */
function startsWithSolid(head: Buffer) {
  let i = 0;
  while (i < head.length && isSpace(head[i] as number)) i++;
  return head.toString("latin1", i, i + 5).toLowerCase() === "solid";
}

/**
 * Metrics of an STL, binary or ASCII (`size`: size of the file). It is binary if the size exactly fits the number of
 * triangles in the header or the file does not start with `solid` (like three.js); a binary file that is too short is
 * broken.
 */
export async function stlMetrics(
  open: OpenStream,
  size: number,
  signal: AbortSignal,
): Promise<MeshMetrics> {
  const box = new Box();
  let triangles = 0;
  let meshes = 0;
  let mode: "binary" | "ascii" | undefined;
  let head = Buffer.alloc(0);
  // Binary: triangles according to the header, the partial triangle across the boundary of two chunks, triangles read.
  let expected = 0;
  const record = Buffer.alloc(STL_RECORD);
  let filled = 0;
  const ascii = new LineSplitter((buf, start, end) => {
    const tokens = new Tokens(buf, start, end);
    const keyword = tokens.next();
    if (!keyword) return;
    const [s, e] = keyword;
    if (equalsAscii(buf, s, e, "vertex")) box.add(tokens.float(), tokens.float(), tokens.float());
    else if (equalsAscii(buf, s, e, "facet")) triangles++;
    else if (equalsAscii(buf, s, e, "solid")) meshes++;
  });
  const triangle = (buf: Buffer, at: number) => {
    for (let corner = 0; corner < 3; corner++) {
      const o = at + 12 + corner * 12;
      box.add(buf.readFloatLE(o), buf.readFloatLE(o + 4), buf.readFloatLE(o + 8));
    }
    triangles++;
  };
  const binary = (chunk: Buffer) => {
    let pos = 0;
    if (filled > 0) {
      const take = Math.min(STL_RECORD - filled, chunk.length);
      chunk.copy(record, filled, 0, take);
      filled += take;
      pos = take;
      if (filled < STL_RECORD) return;
      if (triangles < expected) triangle(record, 0);
      filled = 0;
    }
    for (; pos + STL_RECORD <= chunk.length && triangles < expected; pos += STL_RECORD) {
      triangle(chunk, pos);
    }
    if (pos < chunk.length && triangles < expected) {
      chunk.copy(record, 0, pos);
      filled = chunk.length - pos;
    }
  };
  const decide = (bytes: Buffer, complete: boolean) => {
    if (bytes.length >= STL_HEADER) {
      expected = bytes.readUInt32LE(80);
      if (size === STL_HEADER + expected * STL_RECORD || !startsWithSolid(bytes)) {
        if (size < STL_HEADER + expected * STL_RECORD) throw new Error("binary STL is truncated");
        mode = "binary";
        binary(bytes.subarray(STL_HEADER));
        return;
      }
    } else if (!complete) return;
    if (!startsWithSolid(bytes)) throw new Error("not an STL file");
    mode = "ascii";
    ascii.push(bytes);
  };
  await each(open, signal, (chunk) => {
    if (mode === "binary") binary(chunk);
    else if (mode === "ascii") ascii.push(chunk);
    else {
      head = Buffer.concat([head, chunk]);
      decide(head, false);
    }
  });
  if (!mode) decide(head, true);
  if (mode === "ascii") ascii.finish();
  if (mode === "binary" && triangles > 0) meshes = 1;
  const boundingBox = box.result;
  return {
    meshes,
    triangles,
    materials: 0,
    textures: 0,
    animations: 0,
    ...(boundingBox && { boundingBox }),
    source: "stl",
    unitAssumed: true,
  };
}

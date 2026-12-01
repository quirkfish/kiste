// Waveform of audio files (F-35), computed in the browser: the file comes from the version's source, Web Audio
// (`decodeAudioData`) decodes it, `peaks` combines the samples into buckets. No server work, no dependency; it works for
// every format the browser can decode. No React (the components live in `components/audio-waveform.tsx`).

/** Min/max per bucket, normalized to the loudest value of the file (-1 … 1); silence stays 0. */
export type Peaks = { min: Float32Array; max: Float32Array };

/** Larger files get no waveform (only the play button): loading and decoding cost too much memory. */
export const WAVEFORM_MAX_BYTES = 20 * 1024 * 1024;

/** The loader computes this many buckets per file; tile and player combine them to their width when drawing. */
export const PEAK_BUCKETS = 1024;

/** At most this many files load and decode at the same time. */
export const MAX_PARALLEL_DECODES = 2;

/**
 * Min/max of the samples per bucket, averaged over all channels (mono mix) and normalized to the loudest value. If there
 * are more buckets than samples, each bucket gets the sample at its position (no empty gaps).
 */
export function peaks(channelData: readonly Float32Array[], buckets: number): Peaks {
  const min = new Float32Array(buckets);
  const max = new Float32Array(buckets);
  const length = Math.min(...channelData.map((channel) => channel.length));
  if (channelData.length === 0 || length === 0 || buckets <= 0) return { min, max };
  const sample = (index: number) => {
    let sum = 0;
    for (const channel of channelData) sum += channel[index] ?? 0;
    return sum / channelData.length;
  };
  let loudest = 0;
  for (let bucket = 0; bucket < buckets; bucket++) {
    const start = Math.floor((bucket * length) / buckets);
    const end = Math.max(start + 1, Math.floor(((bucket + 1) * length) / buckets));
    let low = Number.POSITIVE_INFINITY;
    let high = Number.NEGATIVE_INFINITY;
    for (let index = start; index < end; index++) {
      const value = sample(index);
      if (value < low) low = value;
      if (value > high) high = value;
    }
    min[bucket] = low;
    max[bucket] = high;
    loudest = Math.max(loudest, Math.abs(low), Math.abs(high));
  }
  if (loudest > 0) {
    for (let bucket = 0; bucket < buckets; bucket++) {
      min[bucket] = (min[bucket] ?? 0) / loudest;
      max[bucket] = (max[bucket] ?? 0) / loudest;
    }
  }
  return { min, max };
}

/** Finished results per file (`sha256`, otherwise URL), for the session; `null`: no waveform (error). */
const done = new Map<string, Peaks | null>();
/** Running computations: several tiles of the same file share one; it aborts when nobody wants it anymore. */
const jobs = new Map<
  string,
  { controller: AbortController; users: number; result: Promise<Peaks | null> }
>();

let running = 0;
const waiting: (() => void)[] = [];

/** Waits for one of the `MAX_PARALLEL_DECODES` slots; an abort removes the waiter from the queue. */
function acquire(signal: AbortSignal): Promise<void> {
  if (running < MAX_PARALLEL_DECODES) {
    running++;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const start = () => {
      signal.removeEventListener("abort", cancel);
      running++;
      resolve();
    };
    const cancel = () => {
      waiting.splice(waiting.indexOf(start), 1);
      reject(signal.reason);
    };
    waiting.push(start);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

function release() {
  running--;
  waiting.shift()?.();
}

/** A context for decoding only (no output, needs no gesture); 22.05 kHz is enough for the shape and saves memory. */
let decoder: OfflineAudioContext | undefined;

async function compute(url: string, signal: AbortSignal): Promise<Peaks | null> {
  await acquire(signal);
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) return null;
    const data = await response.arrayBuffer();
    signal.throwIfAborted();
    decoder ??= new OfflineAudioContext(1, 1, 22050);
    const buffer = await decoder.decodeAudioData(data);
    signal.throwIfAborted();
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) =>
      buffer.getChannelData(index),
    );
    return peaks(channels, PEAK_BUCKETS);
  } finally {
    release();
  }
}

/**
 * The peaks of the file at `url`; `key` is its cache key (`sha256`). A second call with the same key does not load
 * again. Errors (loading, decoding, no Web Audio) silently yield `null`. If `signal` aborts and nobody else wants the
 * file, loading aborts; then the cache remembers nothing.
 */
export function loadPeaks(key: string, url: string, signal: AbortSignal): Promise<Peaks | null> {
  const known = done.get(key);
  if (known !== undefined) return Promise.resolve(known);
  if (typeof OfflineAudioContext === "undefined") return Promise.resolve(null);
  let job = jobs.get(key);
  if (!job) {
    const controller = new AbortController();
    const result = compute(url, controller.signal).then(
      (value) => {
        done.set(key, value);
        return value;
      },
      () => {
        if (!controller.signal.aborted) done.set(key, null);
        return null;
      },
    );
    const created = { controller, users: 0, result };
    void result.finally(() => {
      if (jobs.get(key) === created) jobs.delete(key);
    });
    jobs.set(key, created);
    job = created;
  }
  const shared = job;
  shared.users++;
  signal.addEventListener(
    "abort",
    () => {
      shared.users--;
      if (shared.users === 0) {
        shared.controller.abort();
        if (jobs.get(key) === shared) jobs.delete(key);
      }
    },
    { once: true },
  );
  return shared.result;
}

/** Peaks already computed (for the first draw without waiting); `undefined` while there are none. */
export function cachedPeaks(key: string): Peaks | null | undefined {
  return done.get(key);
}

/** Clears cache and queue (tests). */
export function resetWaveforms() {
  done.clear();
  for (const job of jobs.values()) job.controller.abort();
  jobs.clear();
  waiting.length = 0;
  running = 0;
  decoder = undefined;
}

/**
 * Draws the peaks over the whole canvas area (in device pixels), per column a stroke from min to max around the centre.
 * Left of `progress` (0 … 1) in `played`, right in `color`.
 */
export function drawWaveform(
  canvas: HTMLCanvasElement,
  { min, max }: Peaks,
  { color, played, progress = 0 }: { color: string; played?: string; progress?: number },
) {
  const ratio = globalThis.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
  const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.clearRect(0, 0, width, height);
  const buckets = min.length;
  const middle = height / 2;
  const split = Math.round(progress * width);
  for (let x = 0; x < width; x++) {
    const start = Math.floor((x * buckets) / width);
    const end = Math.max(start + 1, Math.floor(((x + 1) * buckets) / width));
    let low = 0;
    let high = 0;
    for (let bucket = start; bucket < end; bucket++) {
      low = Math.min(low, min[bucket] ?? 0);
      high = Math.max(high, max[bucket] ?? 0);
    }
    const top = middle - high * middle;
    const bottom = middle - low * middle;
    // At least one pixel: silence stays visible as a centre line.
    const size = Math.max(ratio, bottom - top);
    context.fillStyle = played && x < split ? played : color;
    context.fillRect(x, (top + bottom - size) / 2, 1, size);
  }
}

// Wellenform von Audiodateien (F-35), im Browser berechnet: Die Datei kommt aus der Quelle der Version, Web Audio
// (`decodeAudioData`) dekodiert sie, `peaks` fasst die Samples zu Eimern zusammen. Keine Serverarbeit, keine Abhängigkeit;
// es gilt für jedes Format, das der Browser dekodieren kann. Ohne React (die Komponenten stehen in
// `components/audio-waveform.tsx`).

/** Min/Max je Eimer, normiert auf den lautesten Wert der Datei (-1 … 1); Stille bleibt 0. */
export type Peaks = { min: Float32Array; max: Float32Array };

/** Größere Dateien bekommen keine Wellenform (nur den Abspielknopf): Laden und Dekodieren kosten zu viel Speicher. */
export const WAVEFORM_MAX_BYTES = 20 * 1024 * 1024;

/** So viele Eimer berechnet der Lader je Datei; Kachel und Player fassen sie beim Zeichnen auf ihre Breite zusammen. */
export const PEAK_BUCKETS = 1024;

/** Höchstens so viele Dateien laden und dekodieren gleichzeitig. */
export const MAX_PARALLEL_DECODES = 2;

/**
 * Min/Max der Samples je Eimer, über alle Kanäle gemittelt (Mono-Mix) und auf den lautesten Wert normiert. Gibt es mehr
 * Eimer als Samples, bekommt jeder Eimer das Sample an seiner Stelle (keine leeren Lücken).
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

/** Fertige Ergebnisse je Datei (`sha256`, sonst Adresse), für die Sitzung; `null`: keine Wellenform (Fehler). */
const done = new Map<string, Peaks | null>();
/** Laufende Berechnungen: Mehrere Kacheln derselben Datei teilen sich eine; sie bricht ab, wenn keine sie mehr will. */
const jobs = new Map<
  string,
  { controller: AbortController; users: number; result: Promise<Peaks | null> }
>();

let running = 0;
const waiting: (() => void)[] = [];

/** Wartet auf einen der `MAX_PARALLEL_DECODES` Plätze; ein Abbruch nimmt den Wartenden aus der Schlange. */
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

/** Ein Kontext nur zum Dekodieren (ohne Ausgabe, braucht keine Geste); 22,05 kHz genügen für die Form und sparen Speicher. */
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
 * Die Peaks der Datei unter `url`; `key` ist ihr Cache-Schlüssel (`sha256`). Ein zweiter Aufruf mit demselben Schlüssel
 * lädt nicht noch einmal. Fehler (Laden, Dekodieren, kein Web Audio) ergeben still `null`. Bricht `signal` ab und will
 * sonst niemand die Datei, bricht das Laden ab; dann merkt sich der Cache nichts.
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

/** Schon berechnete Peaks (für das erste Zeichnen ohne Warten); `undefined`, solange nichts da ist. */
export function cachedPeaks(key: string): Peaks | null | undefined {
  return done.get(key);
}

/** Leert Cache und Schlange (Tests). */
export function resetWaveforms() {
  done.clear();
  for (const job of jobs.values()) job.controller.abort();
  jobs.clear();
  waiting.length = 0;
  running = 0;
  decoder = undefined;
}

/**
 * Zeichnet die Peaks über die ganze Fläche des Canvas (in Gerätepixeln), je Spalte ein Strich von Min bis Max um die
 * Mitte. Links von `progress` (0 … 1) in `played`, rechts in `color`.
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
    // Mindestens ein Pixel: Stille bleibt als Mittellinie sichtbar.
    const size = Math.max(ratio, bottom - top);
    context.fillStyle = played && x < split ? played : color;
    context.fillRect(x, (top + bottom - size) / 2, 1, size);
  }
}

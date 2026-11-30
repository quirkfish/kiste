import type { VersionFile } from "@kiste/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Viewer } from "@/components/asset-detail/viewer";
import { AudioWaveformOverlay, type WaveTarget } from "@/components/audio-waveform";
import { EntryPreview } from "@/components/inbox/inbox-list";
import {
  loadPeaks,
  MAX_PARALLEL_DECODES,
  PEAK_BUCKETS,
  peaks,
  resetWaveforms,
  WAVEFORM_MAX_BYTES,
} from "@/lib/waveform";
import { hit, inboxEntry, version } from "./test-utils";

const f32 = (...values: number[]) => Float32Array.from(values);
const round = (values: Float32Array) =>
  Array.from(values, (value) => Math.round(value * 100) / 100);

describe("peaks", () => {
  test("Stille bleibt 0 (keine Division durch 0)", () => {
    const result = peaks([new Float32Array(100)], 4);
    expect(Array.from(result.min)).toEqual([0, 0, 0, 0]);
    expect(Array.from(result.max)).toEqual([0, 0, 0, 0]);
  });

  test("Sinus: Min/Max je Eimer, auf den lautesten Wert normiert", () => {
    // Eine Periode mit Amplitude 0,5 in 400 Samples, zwei Eimer: oben die positive, unten die negative Halbwelle.
    const sine = Float32Array.from(
      { length: 400 },
      (_, i) => 0.5 * Math.sin((2 * Math.PI * i) / 400),
    );
    const result = peaks([sine], 2);
    expect(round(result.max)).toEqual([1, 0]);
    expect(round(result.min)).toEqual([0, -1]);
  });

  test("Stereo wird zu Mono gemittelt; Mono bleibt, wie es ist", () => {
    expect(round(peaks([f32(0.2, -0.4, 0.8, 0)], 2).max)).toEqual([0.25, 1]);
    expect(round(peaks([f32(0.2, -0.4, 0.8, 0)], 2).min)).toEqual([-0.5, 0]);
    // Links laut, rechts still: der Mix halbiert, die Normierung gleicht es aus.
    const stereo = peaks([f32(1, -1, 0.5, -0.5), f32(0, 0, 0, 0)], 2);
    expect(round(stereo.max)).toEqual([1, 0.5]);
    expect(round(stereo.min)).toEqual([-1, -0.5]);
    // Gegenphasig hebt sich auf.
    expect(Array.from(peaks([f32(1, -1), f32(-1, 1)], 2).max)).toEqual([0, 0]);
  });

  test("mehr Eimer als Samples: jeder Eimer hat das Sample an seiner Stelle", () => {
    const result = peaks([f32(0.5, -1, 0.25)], 6);
    expect(round(result.max)).toEqual([0.5, 0.5, -1, -1, 0.25, 0.25]);
    expect(round(result.min)).toEqual([0.5, 0.5, -1, -1, 0.25, 0.25]);
    expect(Array.from(peaks([], 3).max)).toEqual([0, 0, 0]);
    expect(Array.from(peaks([new Float32Array(0)], 3).max)).toEqual([0, 0, 0]);
  });
});

// jsdom hat weder Web Audio noch Canvas-Zeichnen noch IntersectionObserver: Ersatz, der zählt, was passiert.
const observed = new Map<Element, IntersectionObserverCallback>();
class FakeIntersectionObserver {
  callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }
  observe(element: Element) {
    observed.set(element, this.callback);
  }
  unobserve() {}
  disconnect() {
    for (const [element, callback] of observed) {
      if (callback === this.callback) observed.delete(element);
    }
  }
}
/** Die Kachel kommt ins Bild. */
function scrollIntoView(element: Element) {
  const callback = observed.get(element);
  if (!callback) throw new Error("Element wird nicht beobachtet");
  act(() =>
    callback(
      [{ isIntersecting: true, target: element } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver,
    ),
  );
}

let decode: (data: ArrayBuffer) => Promise<AudioBuffer>;
const decodeAudioData = vi.fn((data: ArrayBuffer) => decode(data));
class FakeOfflineAudioContext {
  decodeAudioData = decodeAudioData;
}
const tone = {
  numberOfChannels: 2,
  getChannelData: (channel: number) =>
    Float32Array.from({ length: 4096 }, (_, i) => (channel ? 0 : Math.sin(i / 10))),
} as unknown as AudioBuffer;

/** Adressen, die `fetch` bekam; Dateien liefern ein paar Bytes, Renditions eine Liste. */
let fetched: string[] = [];
let renditions: unknown[] = [];
let fileResponse: (url: string, signal?: AbortSignal | null) => Promise<Response>;
const fillRect = vi.fn();

beforeEach(() => {
  resetWaveforms();
  observed.clear();
  fetched = [];
  renditions = [];
  decode = async () => tone;
  fileResponse = async () => new Response(new Uint8Array(16));
  decodeAudioData.mockClear();
  fillRect.mockClear();
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      fetched.push(url);
      if (url.includes("/renditions")) {
        return Response.json({ status: renditions.length ? "done" : "none", items: renditions });
      }
      return fileResponse(url, init?.signal ?? (input instanceof Request ? input.signal : null));
    }),
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => ({ clearRect: vi.fn(), fillRect, fillStyle: "" }) as unknown as RenderingContext,
  );
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("maybe");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const fileFetches = () => fetched.filter((url) => url.includes("/files/"));

function Tile({ thumbnail = null, target }: { thumbnail?: string | null; target: WaveTarget }) {
  return (
    <div data-testid="tile" className="relative">
      <AudioWaveformOverlay thumbnail={thumbnail} id={target.key} resolve={() => target} />
    </div>
  );
}
const target = (key: string, size = 8044): WaveTarget => ({
  key,
  url: `/api/v1/assets/a/versions/1/files/${key}.wav`,
  size,
});
const overlays = () => [...document.querySelectorAll('[data-slot="audio-waveform"]')];
const drawn = () => document.querySelectorAll('canvas[data-waveform="drawn"]');

describe("Wellenform der Kachel", () => {
  test("lädt erst, wenn die Kachel sichtbar ist, und zeichnet dann", async () => {
    render(<Tile target={target("a")} />);
    const [box] = overlays();
    if (!box) throw new Error("keine Wellenform-Fläche");
    await act(async () => {});
    expect(fileFetches()).toEqual([]);
    expect(drawn()).toHaveLength(0);

    scrollIntoView(box);
    await waitFor(() => expect(drawn()).toHaveLength(1));
    expect(fileFetches()).toEqual(["/api/v1/assets/a/versions/1/files/a.wav"]);
    expect(decodeAudioData).toHaveBeenCalledTimes(1);
    expect(fillRect).toHaveBeenCalled();
    // Rein dekorativ: der Knopf bleibt die Bedienung.
    expect(document.querySelector("canvas")?.getAttribute("aria-hidden")).toBe("true");
  });

  test("Cache je sha256: dieselbe Datei in einer zweiten Kachel lädt nicht noch einmal", async () => {
    render(
      <>
        <Tile target={target("same")} />
        <Tile target={target("same")} />
      </>,
    );
    const [first, second] = overlays();
    if (!first || !second) throw new Error("zwei Flächen erwartet");
    scrollIntoView(first);
    scrollIntoView(second);
    await waitFor(() => expect(drawn()).toHaveLength(2));
    expect(fileFetches()).toHaveLength(1);
    cleanup();

    // Auch nach dem Verlassen der Seite (für die Sitzung).
    render(<Tile target={target("same")} />);
    const [again] = overlays();
    if (!again) throw new Error("keine Fläche");
    scrollIntoView(again);
    await waitFor(() => expect(drawn()).toHaveLength(1));
    expect(fileFetches()).toHaveLength(1);
    expect(decodeAudioData).toHaveBeenCalledTimes(1);
  });

  test("Datei über dem Limit: kein Laden, nur der Knopf", async () => {
    render(<Tile target={target("big", WAVEFORM_MAX_BYTES + 1)} />);
    const [box] = overlays();
    if (!box) throw new Error("keine Fläche");
    scrollIntoView(box);
    await act(async () => {});
    expect(fetched).toEqual([]);
    expect(document.querySelector("canvas")).toBeNull();
  });

  test("Dekodierfehler: still keine Wellenform, auch nicht beim nächsten Mal", async () => {
    decode = async () => {
      throw new DOMException("Unable to decode audio data", "EncodingError");
    };
    render(<Tile target={target("broken")} />);
    const [box] = overlays();
    if (!box) throw new Error("keine Fläche");
    scrollIntoView(box);
    await waitFor(() => expect(decodeAudioData).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(document.querySelector("canvas")).toBeNull();
    // Die Fläche bleibt durchsichtig: Darunter steht das Thumbnail mit dem Symbol des Typs.
    expect(box.className).not.toContain("bg-secondary");
    cleanup();
    render(<Tile target={target("broken")} />);
    const [again] = overlays();
    if (!again) throw new Error("keine Fläche");
    scrollIntoView(again);
    await act(async () => {});
    expect(fileFetches()).toHaveLength(1);
  });

  test("ein vorhandenes Thumbnail (thumb-256) hat Vorrang: keine Wellenform, kein Laden", async () => {
    render(<Tile thumbnail={"e".repeat(64)} target={target("thumb")} />);
    await act(async () => {});
    expect(overlays()).toHaveLength(0);
    expect(observed.size).toBe(0);
    expect(fetched).toEqual([]);
  });

  test("Verlassen der Seite bricht das Laden ab", async () => {
    let signal: AbortSignal | null | undefined;
    fileResponse = (_url, given) => {
      signal = given;
      return new Promise(() => {});
    };
    const { unmount } = render(<Tile target={target("slow")} />);
    const [box] = overlays();
    if (!box) throw new Error("keine Fläche");
    scrollIntoView(box);
    await waitFor(() => expect(signal).toBeTruthy());
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
  });
});

test(`höchstens ${MAX_PARALLEL_DECODES} Dateien gleichzeitig; ein Abbruch in der Schlange gibt den Platz frei`, async () => {
  const pending: ((response: Response) => void)[] = [];
  fileResponse = () => new Promise((resolve) => pending.push(resolve));
  const controllers = ["1", "2", "3", "4"].map(() => new AbortController());
  const results = ["1", "2", "3", "4"].map((key, i) =>
    loadPeaks(key, `/files/${key}`, controllers[i]?.signal as AbortSignal),
  );
  await act(async () => {});
  expect(fileFetches()).toEqual(["/files/1", "/files/2"]);
  // Die dritte gibt auf, bevor sie dran ist; die vierte rückt nach, sobald die erste fertig ist.
  controllers[2]?.abort();
  pending[0]?.(new Response(new Uint8Array(4)));
  await waitFor(() => expect(fileFetches()).toEqual(["/files/1", "/files/2", "/files/4"]));
  expect((await results[0])?.max).toHaveLength(PEAK_BUCKETS);
  expect(await results[2]).toBeNull();
});

test("Eingang: ein Audio-Set zeigt die Wellenform von Kandidat 1, wie das Thumbnail", async () => {
  const entry = inboxEntry("space-boys", "Jump", { kind: "candidate_set", type: "audio" });
  const take: VersionFile = {
    path: "jump.wav",
    mime: "audio/wav",
    size: 8044,
    role: "main",
    sha256: "e".repeat(64),
  };
  fileResponse = async (url) =>
    url.endsWith("/versions/1")
      ? Response.json(version(entry.assetId, 1, { files: [take] }))
      : new Response(new Uint8Array(16));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <EntryPreview entry={entry} />
    </QueryClientProvider>,
  );
  const [box] = overlays();
  if (!box) throw new Error("keine Wellenform-Fläche");
  scrollIntoView(box);
  await waitFor(() => expect(drawn()).toHaveLength(1));
  expect(fileFetches()).toEqual([`/api/v1/assets/${entry.assetId}/versions/1/files/jump.wav`]);
});

describe("Wellenform im Player", () => {
  const ASSET = hit("space-boys", "Hangar Ambience", { type: "audio" });
  const file: VersionFile = {
    path: "take.wav",
    mime: "audio/wav",
    size: 8044,
    role: "main",
    sha256: "f".repeat(64),
  };
  const take = version(ASSET.id, 2, { files: [file] });

  function show() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <Viewer asset={ASSET} version={take} />
      </QueryClientProvider>,
    );
  }

  test("Klick auf die Wellenform setzt currentTime; das Gespielte ist eingefärbt", async () => {
    const seek = vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set");
    show();
    await screen.findByRole("region", { name: "Audio player" });
    await waitFor(() => expect(drawn()).toHaveLength(1));
    expect(fileFetches()).toEqual([`/api/v1/assets/${ASSET.id}/versions/2/files/take.wav`]);
    const strip = document.querySelector('[data-slot="audio-waveform-player"]') as HTMLElement;
    expect(strip.getAttribute("aria-hidden")).toBe("true");
    const player = document.querySelector("audio") as HTMLAudioElement;
    Object.defineProperty(player, "duration", { value: 10, configurable: true });
    vi.spyOn(strip, "getBoundingClientRect").mockReturnValue({ left: 100, width: 200 } as DOMRect);
    fireEvent.click(strip, { clientX: 150 });
    expect(seek).toHaveBeenCalledWith(2.5);
    fireEvent.click(strip, { clientX: 400 });
    expect(seek).toHaveBeenLastCalledWith(10);
  });

  test("ein Thumbnail der Version (thumb-1024) steht statt der Wellenform da", async () => {
    renditions = [
      { kind: "thumb-1024", sha256: "d".repeat(64), mime: "image/png", size: 10, source: "agent" },
    ];
    show();
    await screen.findByRole("region", { name: "Audio player" });
    const image = await waitFor(() => {
      const found = document.querySelector('[data-slot="audio-waveform-player"] img');
      if (!found) throw new Error("kein Bild");
      return found;
    });
    expect(image.getAttribute("src")).toContain("d".repeat(64));
    expect(fileFetches()).toEqual([]);
    expect(document.querySelector("canvas")).toBeNull();
  });
});

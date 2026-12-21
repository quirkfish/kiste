import type { VersionFile } from "@quirkfish/kiste-api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Viewer } from "@/components/asset-detail/viewer";
import { AudioWaveformOverlay, type WaveTarget } from "@/components/audio-waveform";
import {
  loadPeaks,
  MAX_PARALLEL_DECODES,
  PEAK_BUCKETS,
  peaks,
  resetWaveforms,
  WAVEFORM_MAX_BYTES,
} from "@/lib/waveform";
import { hit, version } from "./test-utils";

const f32 = (...values: number[]) => Float32Array.from(values);
const round = (values: Float32Array) =>
  Array.from(values, (value) => Math.round(value * 100) / 100);

describe("peaks", () => {
  test("silence stays 0 (no division by 0)", () => {
    const result = peaks([new Float32Array(100)], 4);
    expect(Array.from(result.min)).toEqual([0, 0, 0, 0]);
    expect(Array.from(result.max)).toEqual([0, 0, 0, 0]);
  });

  test("sine: min/max per bucket, normalised to the loudest value", () => {
    // One period with amplitude 0.5 in 400 samples, two buckets: the positive half-wave on top, the negative below.
    const sine = Float32Array.from(
      { length: 400 },
      (_, i) => 0.5 * Math.sin((2 * Math.PI * i) / 400),
    );
    const result = peaks([sine], 2);
    expect(round(result.max)).toEqual([1, 0]);
    expect(round(result.min)).toEqual([0, -1]);
  });

  test("stereo is averaged to mono; mono stays as it is", () => {
    expect(round(peaks([f32(0.2, -0.4, 0.8, 0)], 2).max)).toEqual([0.25, 1]);
    expect(round(peaks([f32(0.2, -0.4, 0.8, 0)], 2).min)).toEqual([-0.5, 0]);
    // Left loud, right silent: the mix halves it, the normalisation evens it out.
    const stereo = peaks([f32(1, -1, 0.5, -0.5), f32(0, 0, 0, 0)], 2);
    expect(round(stereo.max)).toEqual([1, 0.5]);
    expect(round(stereo.min)).toEqual([-1, -0.5]);
    // Opposite phases cancel out.
    expect(Array.from(peaks([f32(1, -1), f32(-1, 1)], 2).max)).toEqual([0, 0]);
  });

  test("more buckets than samples: each bucket has the sample at its position", () => {
    const result = peaks([f32(0.5, -1, 0.25)], 6);
    expect(round(result.max)).toEqual([0.5, 0.5, -1, -1, 0.25, 0.25]);
    expect(round(result.min)).toEqual([0.5, 0.5, -1, -1, 0.25, 0.25]);
    expect(Array.from(peaks([], 3).max)).toEqual([0, 0, 0]);
    expect(Array.from(peaks([new Float32Array(0)], 3).max)).toEqual([0, 0, 0]);
  });
});

// jsdom has neither Web Audio nor canvas drawing nor IntersectionObserver: stand-ins that count what happens.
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
/** The tile scrolls into view. */
function scrollIntoView(element: Element) {
  const callback = observed.get(element);
  if (!callback) throw new Error("element is not observed");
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

/** Addresses `fetch` received; files return a few bytes, renditions a list. */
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

describe("tile waveform", () => {
  test("loads only once the tile is visible, then draws", async () => {
    render(<Tile target={target("a")} />);
    const [box] = overlays();
    if (!box) throw new Error("no waveform area");
    await act(async () => {});
    expect(fileFetches()).toEqual([]);
    expect(drawn()).toHaveLength(0);

    scrollIntoView(box);
    await waitFor(() => expect(drawn()).toHaveLength(1));
    expect(fileFetches()).toEqual(["/api/v1/assets/a/versions/1/files/a.wav"]);
    expect(decodeAudioData).toHaveBeenCalledTimes(1);
    expect(fillRect).toHaveBeenCalled();
    // Purely decorative: the button remains the control.
    expect(document.querySelector("canvas")?.getAttribute("aria-hidden")).toBe("true");
  });

  test("cache per sha256: the same file in a second tile does not load again", async () => {
    render(
      <>
        <Tile target={target("same")} />
        <Tile target={target("same")} />
      </>,
    );
    const [first, second] = overlays();
    if (!first || !second) throw new Error("expected two areas");
    scrollIntoView(first);
    scrollIntoView(second);
    await waitFor(() => expect(drawn()).toHaveLength(2));
    expect(fileFetches()).toHaveLength(1);
    cleanup();

    // Also after leaving the page (for the session).
    render(<Tile target={target("same")} />);
    const [again] = overlays();
    if (!again) throw new Error("no area");
    scrollIntoView(again);
    await waitFor(() => expect(drawn()).toHaveLength(1));
    expect(fileFetches()).toHaveLength(1);
    expect(decodeAudioData).toHaveBeenCalledTimes(1);
  });

  test("file above the limit: no loading, only the button", async () => {
    render(<Tile target={target("big", WAVEFORM_MAX_BYTES + 1)} />);
    const [box] = overlays();
    if (!box) throw new Error("no area");
    scrollIntoView(box);
    await act(async () => {});
    expect(fetched).toEqual([]);
    expect(document.querySelector("canvas")).toBeNull();
  });

  test("decoding error: silently no waveform, not the next time either", async () => {
    decode = async () => {
      throw new DOMException("Unable to decode audio data", "EncodingError");
    };
    render(<Tile target={target("broken")} />);
    const [box] = overlays();
    if (!box) throw new Error("no area");
    scrollIntoView(box);
    await waitFor(() => expect(decodeAudioData).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(document.querySelector("canvas")).toBeNull();
    // The area stays transparent: the thumbnail with the type icon shows underneath.
    expect(box.className).not.toContain("bg-secondary");
    cleanup();
    render(<Tile target={target("broken")} />);
    const [again] = overlays();
    if (!again) throw new Error("no area");
    scrollIntoView(again);
    await act(async () => {});
    expect(fileFetches()).toHaveLength(1);
  });

  test("an existing thumbnail (thumb-256) takes precedence: no waveform, no loading", async () => {
    render(<Tile thumbnail={"e".repeat(64)} target={target("thumb")} />);
    await act(async () => {});
    expect(overlays()).toHaveLength(0);
    expect(observed.size).toBe(0);
    expect(fetched).toEqual([]);
  });

  test("leaving the page aborts the loading", async () => {
    let signal: AbortSignal | null | undefined;
    fileResponse = (_url, given) => {
      signal = given;
      return new Promise(() => {});
    };
    const { unmount } = render(<Tile target={target("slow")} />);
    const [box] = overlays();
    if (!box) throw new Error("no area");
    scrollIntoView(box);
    await waitFor(() => expect(signal).toBeTruthy());
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
  });
});

test(`at most ${MAX_PARALLEL_DECODES} files at once; an abort in the queue frees the slot`, async () => {
  const pending: ((response: Response) => void)[] = [];
  fileResponse = () => new Promise((resolve) => pending.push(resolve));
  const controllers = ["1", "2", "3", "4"].map(() => new AbortController());
  const results = ["1", "2", "3", "4"].map((key, i) =>
    loadPeaks(key, `/files/${key}`, controllers[i]?.signal as AbortSignal),
  );
  await act(async () => {});
  expect(fileFetches()).toEqual(["/files/1", "/files/2"]);
  // The third gives up before its turn; the fourth moves up as soon as the first is done.
  controllers[2]?.abort();
  pending[0]?.(new Response(new Uint8Array(4)));
  await waitFor(() => expect(fileFetches()).toEqual(["/files/1", "/files/2", "/files/4"]));
  expect((await results[0])?.max).toHaveLength(PEAK_BUCKETS);
  expect(await results[2]).toBeNull();
});

describe("waveform in the player", () => {
  const ASSET = hit("moonbase", "Hangar Ambience", { type: "audio" });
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

  test("clicking the waveform sets currentTime; the played part is coloured", async () => {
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

  test("a version thumbnail (thumb-1024) shows instead of the waveform", async () => {
    renditions = [
      { kind: "thumb-1024", sha256: "d".repeat(64), mime: "image/png", size: 10, source: "agent" },
    ];
    show();
    await screen.findByRole("region", { name: "Audio player" });
    const image = await waitFor(() => {
      const found = document.querySelector('[data-slot="audio-waveform-player"] img');
      if (!found) throw new Error("no image");
      return found;
    });
    expect(image.getAttribute("src")).toContain("d".repeat(64));
    expect(fileFetches()).toEqual([]);
    expect(document.querySelector("canvas")).toBeNull();
  });
});

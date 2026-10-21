import type { Candidate, VersionFile } from "@kiste/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AssetSourceProvider } from "@/components/asset-detail/asset-source-context";
import { pickViewer, Viewer, type ViewerProps } from "@/components/asset-detail/viewer";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import type { AssetSource } from "@/lib/asset-source";
import { formatDuration, isAudio } from "@/lib/audio";
import { candidate, fakeServer, hit, hitRow, project, renderApp, version } from "./test-utils";

// jsdom spielt nichts ab: `canPlayType` sagt, was der Test will, `play`/`pause` schalten `paused` und melden die
// Ereignisse wie ein Browser.
let canPlay: CanPlayTypeResult = "maybe";
const playing = new WeakSet<HTMLMediaElement>();
beforeEach(() => {
  canPlay = "maybe";
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockImplementation(() => canPlay);
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    return !playing.has(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    if (!playing.has(this)) {
      playing.add(this);
      this.dispatchEvent(new Event("play"));
      this.dispatchEvent(new Event("playing"));
    }
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    if (playing.delete(this)) this.dispatchEvent(new Event("pause"));
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const audioFile = (path: string, mime: string): VersionFile => ({
  path,
  mime,
  size: 8086,
  role: "main",
  sha256: path.padEnd(64, "0"),
});

describe("Audio-Viewer", () => {
  const ASSET = hit("space-boys", "Hangar Ambience", { type: "audio" });
  const take = version(ASSET.id, 3, { files: [audioFile("take 1.flac", "audio/flac")] });

  function show(props: ViewerProps, source?: AssetSource) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const viewer = <Viewer {...props} />;
    return render(
      <QueryClientProvider client={client}>
        {source ? <AssetSourceProvider value={source}>{viewer}</AssetSourceProvider> : viewer}
      </QueryClientProvider>,
    );
  }
  const player = () => document.querySelector("audio") as HTMLAudioElement;

  test("Session-Quelle: Player mit der Adresse der Datei, Dateiinfo, Dauer, Schleife und Download", async () => {
    show({ asset: ASSET, version: take });
    const region = await screen.findByRole("region", { name: "Audio player" });
    const url = `/api/v1/assets/${ASSET.id}/versions/3/files/take%201.flac`;
    expect(player().getAttribute("src")).toBe(url);
    expect(player().hasAttribute("controls")).toBe(true);
    expect(player().getAttribute("preload")).toBe("metadata");
    expect(within(region).getByText("take 1.flac")).toBeTruthy();
    expect(within(region).getByText("audio/flac · 7.9 KB")).toBeTruthy();
    expect(within(region).getByRole("link", { name: "Download" }).getAttribute("href")).toBe(url);

    // Die Dauer kommt mit den Metadaten der Datei.
    Object.defineProperty(player(), "duration", { value: 75.4, configurable: true });
    fireEvent.loadedMetadata(player());
    expect(within(region).getByText("audio/flac · 7.9 KB · 1:15")).toBeTruthy();

    const loop = within(region).getByRole("button", { name: "Loop" });
    expect(loop.getAttribute("aria-pressed")).toBe("false");
    expect(player().loop).toBe(false);
    fireEvent.click(loop);
    expect(loop.getAttribute("aria-pressed")).toBe("true");
    expect(player().loop).toBe(true);
  });

  test("kamen Metadaten oder Fehler schon vor dem Einhängen, gelten sie trotzdem", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(1);
    vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(3725);
    show({ asset: ASSET, version: take });
    expect(await screen.findByText("audio/flac · 7.9 KB · 1:02:05")).toBeTruthy();
    cleanup();

    // jsdom kennt `error` nicht; für diesen Fall ein Fehler „Format nicht unterstützt“.
    Object.defineProperty(HTMLMediaElement.prototype, "error", {
      configurable: true,
      get: () => ({ code: 4 }),
    });
    try {
      show({ asset: ASSET, version: take });
      expect(await screen.findByRole("alert")).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Audio player" })).toBeNull();
    } finally {
      Reflect.deleteProperty(HTMLMediaElement.prototype, "error");
    }
  });

  test("Gast-Quelle: Player und Download über die Adressen der Quelle", async () => {
    const BASE = "/api/v1/shared/t0ken/files/";
    const guest: AssetSource = {
      fileUrl: (path) => `${BASE}${encodeURIComponent(path)}`,
      renditionUrl: (rendition) => `/api/v1/shared/t0ken/renditions/${rendition.kind}`,
      renditions: () => ({
        queryKey: ["guest", "renditions"],
        queryFn: async () => ({ status: "none", items: [] }),
      }),
      fileKey: (file) => ["guest", file.path],
    };
    show(
      {
        asset: { name: "Hangar Ambience", type: "audio" },
        version: {
          number: 3,
          metadata: {},
          files: [{ path: "take 1.flac", mime: "audio/flac", size: 8086, role: "main" }],
        },
      },
      guest,
    );
    await screen.findByRole("region", { name: "Audio player" });
    expect(player().getAttribute("src")).toBe(`${BASE}take%201.flac`);
    expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
      `${BASE}take%201.flac`,
    );
  });

  test("Format, das der Browser nicht kann: Hinweis und Dateiinfo mit Download statt eines Players", async () => {
    canPlay = "";
    show({ asset: ASSET, version: take });
    expect(
      (await screen.findByRole("alert")).textContent?.includes(
        "Your browser cannot play this audio format",
      ),
    ).toBe(true);
    expect(player()).toBeNull();
    expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
      `/api/v1/assets/${ASSET.id}/versions/3/files/take%201.flac`,
    );
    // Der Hinweis „noch keine Vorschau“ widerspräche dem Hinweis oben.
    expect(screen.queryByText("There is no preview for this file type yet.")).toBeNull();
  });

  test("scheitert das Laden (error), weicht der Player dem Hinweis", async () => {
    show({ asset: ASSET, version: take });
    await screen.findByRole("region", { name: "Audio player" });
    fireEvent.error(player());
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Audio player" })).toBeNull();
    expect(screen.getByRole("link", { name: "Download" })).toBeTruthy();
  });

  test("Audio auch ohne Typ des Uploaders (Endung) und auf „Audio“ gestellte Assets", () => {
    const other = { name: "x", type: "other" as const };
    const flac = {
      number: 1,
      metadata: {},
      files: [audioFile("a.flac", "application/octet-stream")],
    };
    expect(isAudio(other, flac)).toBe(true);
    expect(pickViewer({ asset: other, version: flac })).not.toBe(FileInfoViewer);
    const zip = { number: 1, metadata: {}, files: [audioFile("a.zip", "application/zip")] };
    expect(isAudio(other, zip)).toBe(false);
    expect(isAudio({ type: "audio" }, zip)).toBe(true);
    // Schreibweisen wie `audio/x-wav` sind Audio.
    expect(isAudio(other, { files: [audioFile("a.wav", "audio/x-wav")] })).toBe(true);
  });

  test("formatDuration", () => {
    expect(formatDuration(0.5)).toBe("0:01");
    expect(formatDuration(75.4)).toBe("1:15");
    expect(formatDuration(3725)).toBe("1:02:05");
    expect(formatDuration(Number.NaN)).toBeUndefined();
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBeUndefined();
  });
});

describe("Kontaktabzug mit Audio", () => {
  const SPACE = project("space-boys", { name: "Space Boys" });
  const SET = hit("space-boys", "Engine Run", {
    id: "set1",
    kind: "candidate_set",
    type: "audio",
    currentVersion: 3,
  });
  const PATH = "/p/space-boys/sets/engine-run";
  const takes: Candidate[] = [1, 2, 3].map((n) =>
    candidate("set1", n, {
      thumbnailSha256: null,
      files: [audioFile(`engine_${n}.${n === 2 ? "flac" : "wav"}`, n === 2 ? "" : "audio/wav")],
    }),
  );

  async function open(path = PATH) {
    fakeServer({ loggedIn: true, projects: [SPACE], assets: [SET], versions: { set1: takes } });
    const router = renderApp(path);
    await screen.findByRole("heading", { name: "Engine Run", level: 1 });
    await screen.findByRole("list", { name: "Candidates" });
    return router;
  }
  const tile = (n: number) => document.querySelector(`li[data-number="${n}"]`) as HTMLElement;
  const audioOf = (n: number) => tile(n).querySelector("audio") as HTMLAudioElement;
  const checkbox = (n: number) =>
    within(tile(n)).getByRole("checkbox", { name: `Select candidate ${n}` }) as HTMLInputElement;

  test("jede Kachel hat einen Abspielknopf; ein zweiter Start stoppt den ersten; der Klick wählt nichts aus", async () => {
    const router = await open();
    for (const n of [1, 2, 3]) {
      expect(within(tile(n)).getByRole("button", { name: `Play candidate ${n}` })).toBeTruthy();
    }
    // Die Datei lädt erst beim Abspielen; die Adresse ist die des Kandidaten.
    expect(audioOf(1).getAttribute("preload")).toBe("none");
    expect(audioOf(1).getAttribute("src")).toBe(
      "/api/v1/assets/set1/versions/1/files/engine_1.wav",
    );
    expect(audioOf(2).getAttribute("src")).toBe(
      "/api/v1/assets/set1/versions/2/files/engine_2.flac",
    );

    fireEvent.click(within(tile(1)).getByRole("button", { name: "Play candidate 1" }));
    await within(tile(1)).findByRole("button", { name: "Pause candidate 1" });
    expect(audioOf(1).paused).toBe(false);

    fireEvent.click(within(tile(2)).getByRole("button", { name: "Play candidate 2" }));
    await within(tile(2)).findByRole("button", { name: "Pause candidate 2" });
    expect(audioOf(2).paused).toBe(false);
    expect(audioOf(1).paused).toBe(true);
    expect(within(tile(1)).getByRole("button", { name: "Play candidate 1" })).toBeTruthy();

    // Weder ausgewählt noch geöffnet.
    expect([1, 2, 3].map((n) => checkbox(n).checked)).toEqual([false, false, false]);
    expect(router.state.location.search).toEqual({});

    // Pause auf demselben Knopf.
    fireEvent.click(within(tile(2)).getByRole("button", { name: "Pause candidate 2" }));
    await within(tile(2)).findByRole("button", { name: "Play candidate 2" });
    expect(audioOf(2).paused).toBe(true);
  });

  test("Kürzel: Leertaste wählt weiter aus, auf dem Knopf gehört sie ihm; k spielt die hervorgehobene Kachel", async () => {
    await open();
    const press = (target: Element, key: string) =>
      fireEvent.keyDown(target, { key, bubbles: true, cancelable: true });

    // Leertaste auf der Seite: wie bisher Auswahl der hervorgehobenen Kachel.
    press(document.body, " ");
    await waitFor(() => expect(checkbox(1).checked).toBe(true));
    // Leertaste auf dem Abspielknopf: kein Kürzel (der Browser löst den Knopf aus).
    const play2 = within(tile(2)).getByRole("button", { name: "Play candidate 2" });
    play2.focus();
    press(play2, " ");
    expect(checkbox(2).checked).toBe(false);
    // Der Fokus auf dem Knopf macht die Kachel zum Cursor; `k` spielt sie ab und hält sie wieder an.
    await waitFor(() => expect(tile(2).getAttribute("aria-current")).toBe("true"));
    expect(document.activeElement).toBe(play2);
    press(document.body, "k");
    await within(tile(2)).findByRole("button", { name: "Pause candidate 2" });
    press(document.body, "k");
    await within(tile(2)).findByRole("button", { name: "Play candidate 2" });
  });

  test("Einzelansicht: der Player des Kandidaten, k spielt und hält an", async () => {
    fakeServer({ loggedIn: true, projects: [SPACE], assets: [SET], versions: { set1: takes } });
    renderApp(`${PATH}?c=2`);
    await screen.findByRole("heading", { name: "Candidate 2 of 3", level: 2 });
    await screen.findByRole("region", { name: "Audio player" });
    const audio = document.querySelector("[data-slot=candidate-view] audio") as HTMLAudioElement;
    expect(audio.getAttribute("src")).toBe("/api/v1/assets/set1/versions/2/files/engine_2.flac");
    fireEvent.keyDown(document.body, { key: "k", bubbles: true, cancelable: true });
    await waitFor(() => expect(audio.paused).toBe(false));
    fireEvent.keyDown(document.body, { key: "k", bubbles: true, cancelable: true });
    await waitFor(() => expect(audio.paused).toBe(true));
    // Pfeile auf dem Player spulen, statt zum nächsten Kandidaten zu blättern.
    fireEvent.keyDown(audio, { key: "ArrowRight", bubbles: true, cancelable: true });
    expect(screen.getByRole("heading", { name: "Candidate 2 of 3", level: 2 })).toBeTruthy();
  });
});

test("Bibliothek: die Karte eines Audio-Assets spielt die Hauptdatei der aktuellen Version ab", async () => {
  const SPACE = project("space-boys", { name: "Space Boys" });
  const HANGAR = hit("space-boys", "Hangar Ambience", { type: "audio", currentVersion: 2 });
  const NOTES = hit("space-boys", "Notes", { type: "text", currentVersion: 1 });
  fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [HANGAR, NOTES],
    versions: {
      [HANGAR.id]: [
        version(HANGAR.id, 1, { files: [audioFile("old.ogg", "audio/ogg")] }),
        version(HANGAR.id, 2, { files: [audioFile("hangar loop.ogg", "audio/ogg")] }),
      ],
    },
  });
  const router = renderApp("/bibliothek?view=grid");
  const card = await waitFor(() => hitRow("Hangar Ambience"));
  expect(hitRow("Notes").queryByRole("button", { name: /^Play/ })).toBeNull();
  fireEvent.click(card.getByRole("button", { name: "Play Hangar Ambience" }));
  await card.findByRole("button", { name: "Pause Hangar Ambience" });
  const audio = document.querySelector(`li[data-hit-id="${HANGAR.id}"] audio`) as HTMLAudioElement;
  expect(audio.getAttribute("src")).toBe(
    `/api/v1/assets/${HANGAR.id}/versions/2/files/hangar%20loop.ogg`,
  );
  expect(audio.paused).toBe(false);
  // Die Karte öffnet sich nicht und wird nicht ausgewählt.
  expect(router.state.location.pathname).toBe("/bibliothek");
  expect(screen.queryByRole("region", { name: "Selection" })).toBeNull();
});

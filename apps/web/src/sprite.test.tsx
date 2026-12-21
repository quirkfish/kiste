import type { Candidate, VersionFile } from "@quirkfish/kiste-api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Viewer, type ViewerProps } from "@/components/asset-detail/viewer";
import {
  clockFrame,
  hitSheet,
  sheetFields,
  sheetFromFields,
  versionSheet,
  wrap,
} from "@/lib/sprite-sheet";
import {
  candidate,
  fakeServer,
  hit,
  hitRow,
  project,
  renderApp,
  scrollToEnd,
  version,
} from "./test-utils";

const png = (path: string): VersionFile => ({
  path,
  mime: "image/png",
  size: 4096,
  role: "main",
  sha256: path.padEnd(64, "0"),
});
const SHEET = { columns: 4, rows: 4, frames: 13, fps: 10 };

/** The drawn rectangle per `drawImage`; jsdom has no canvas, so the test gives it a context. */
let draws: number[][] = [];
beforeEach(() => {
  draws = [];
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        imageSmoothingEnabled: true,
        clearRect: () => {},
        drawImage: (...args: unknown[]) => draws.push(args.slice(1) as number[]),
      }) as unknown as CanvasRenderingContext2D,
  );
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
});

/** The canvas's hidden image "loads" with these dimensions (jsdom loads no images). */
function load(img: Element, width: number, height: number) {
  Object.defineProperty(img, "naturalWidth", { value: width });
  Object.defineProperty(img, "naturalHeight", { value: height });
  fireEvent.load(img);
}

describe("rules", () => {
  test("clockFrame and wrap: shared clock from epoch, wrapping around", () => {
    expect(clockFrame(1000, 1000, 10, 13)).toBe(0);
    expect(clockFrame(1000, 1099, 10, 13)).toBe(0);
    expect(clockFrame(1000, 1100, 10, 13)).toBe(1);
    expect(clockFrame(1000, 2300, 10, 13)).toBe(0);
    expect(wrap(-1, 13)).toBe(12);
  });

  test("fields ↔ grid: empty fields are left out, nonsense gives nothing", () => {
    expect(sheetFromFields({ columns: "4", rows: "4", frames: "", fps: "24" })).toEqual({
      columns: 4,
      rows: 4,
      fps: 24,
    });
    expect(sheetFromFields({ columns: "4", rows: "4", frames: "17", fps: "" })).toBeUndefined();
    expect(sheetFromFields({ columns: "", rows: "4", frames: "", fps: "" })).toBeUndefined();
    expect(sheetFields(SHEET)).toEqual({ columns: "4", rows: "4", frames: "13", fps: "10" });
    expect(sheetFields()).toEqual({ columns: "", rows: "", frames: "", fps: "24" });
  });

  test("versionSheet only for raster images; hitSheet only for image assets", () => {
    const meta = { spritesheet: SHEET };
    expect(versionSheet({ files: [png("a.png")], metadata: meta })).toEqual(SHEET);
    const svg = { ...png("a.svg"), mime: "image/svg+xml" };
    expect(versionSheet({ files: [svg], metadata: meta })).toBeUndefined();
    expect(
      versionSheet({ files: [png("a.png")], metadata: { spritesheet: { columns: 0 } } }),
    ).toBeUndefined();
    expect(hitSheet({ kind: "asset", type: "image", spritesheet: SHEET })).toEqual(SHEET);
    expect(hitSheet({ kind: "candidate_set", type: "image", spritesheet: SHEET })).toBeUndefined();
  });
});

describe("flipbook in the viewer", () => {
  const BOOM = hit("moonbase", "Boom");
  const withSheet = version(BOOM.id, 1, {
    files: [png("boom.png")],
    metadata: { spritesheet: SHEET },
  });

  function show(props: ViewerProps) {
    fakeServer({ loggedIn: true, assets: [BOOM], versions: { [BOOM.id]: [withSheet] } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <Viewer {...props} />
      </QueryClientProvider>,
    );
  }
  const counter = () => document.querySelector("[data-slot=sprite-counter]")?.textContent;
  const button = (name: string) => screen.getByRole("button", { name });

  test("plays, pauses, steps (buttons and keys); the frame rate changes the timing", async () => {
    show({ asset: BOOM, version: withSheet });
    const stage = await screen.findByRole("application", { name: "Flipbook: Boom" });
    // Pixel-exact: the canvas draws exactly one cell without smoothing.
    load(document.querySelector("[data-slot=sprite-player] img") as Element, 64, 64);
    await waitFor(() => expect(draws.length).toBeGreaterThan(0));
    const canvas = document.querySelector("canvas") as HTMLCanvasElement;
    expect([canvas.width, canvas.height]).toEqual([16, 16]);

    // It plays by itself; Pause stops it.
    expect(button("Pause")).toBeTruthy();
    fireEvent.click(button("Pause"));
    fireEvent.keyDown(stage, { key: "Home" });
    expect(counter()).toBe("1 / 13");

    // Single frame forward and back, also via the stage keys; back from the first is the last.
    fireEvent.click(button("Next frame"));
    expect(counter()).toBe("2 / 13");
    fireEvent.keyDown(stage, { key: "ArrowRight" });
    expect(counter()).toBe("3 / 13");
    expect(draws.at(-1)).toEqual([32, 0, 16, 16, 0, 0, 16, 16]);
    fireEvent.keyDown(stage, { key: "ArrowLeft" });
    fireEvent.keyDown(stage, { key: "ArrowLeft" });
    fireEvent.click(button("Previous frame"));
    expect(counter()).toBe("13 / 13");
    expect(draws.at(-1)).toEqual([0, 48, 16, 16, 0, 0, 16, 16]);

    // Timing: 10 fps is 100 ms per frame, 4 fps is 250 ms.
    vi.useFakeTimers();
    fireEvent.keyDown(stage, { key: " " });
    expect(button("Pause")).toBeTruthy();
    act(() => vi.advanceTimersByTime(100));
    expect(counter()).toBe("1 / 13");
    act(() => vi.advanceTimersByTime(300));
    expect(counter()).toBe("4 / 13");
    fireEvent.change(screen.getByRole("spinbutton", { name: "Frame rate (frames per second)" }), {
      target: { value: "4" },
    });
    act(() => vi.advanceTimersByTime(200));
    expect(counter()).toBe("4 / 13");
    act(() => vi.advanceTimersByTime(50));
    expect(counter()).toBe("5 / 13");

    // Without looping it stops at the last frame.
    fireEvent.click(button("Loop"));
    act(() => vi.advanceTimersByTime(250 * 20));
    expect(counter()).toBe("13 / 13");
    expect(button("Play")).toBeTruthy();
  });

  test("background is selectable; 'Whole sheet' shows the normal image and back", async () => {
    show({ asset: BOOM, version: withSheet });
    const stage = await screen.findByRole("application", { name: "Flipbook: Boom" });
    expect(stage.dataset.background).toBe("checker");
    fireEvent.click(button("Dark"));
    expect(stage.dataset.background).toBe("dark");
    expect(button("Dark").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(button("Whole sheet"));
    expect(await screen.findByRole("application", { name: "Image view: Boom" })).toBeTruthy();
    expect(screen.queryByRole("application", { name: "Flipbook: Boom" })).toBeNull();
    fireEvent.click(button("Whole sheet"));
    expect(await screen.findByRole("application", { name: "Flipbook: Boom" })).toBeTruthy();
  });

  test("without a (valid) grid the normal image, and no grid setup outside the detail page", async () => {
    for (const metadata of [{}, { spritesheet: { columns: 4, rows: 4, frames: 99 } }]) {
      show({ asset: BOOM, version: { ...withSheet, metadata } });
      expect(await screen.findByRole("application", { name: "Image view: Boom" })).toBeTruthy();
      expect(document.querySelector("[data-slot=sprite-player]")).toBeNull();
      expect(screen.queryByRole("button", { name: "Play as sprite sheet" })).toBeNull();
      cleanup();
    }
  });
});

describe("adding the grid", () => {
  const SPACE = project("moonbase", { name: "Moonbase" });

  test("on the detail page: live preview, Save writes metadata.spritesheet and takes effect at once", async () => {
    const BOOM = hit("moonbase", "Boom");
    const server = fakeServer({
      loggedIn: true,
      projects: [SPACE],
      assets: [BOOM],
      versions: { [BOOM.id]: [version(BOOM.id, 1, { files: [png("boom.png")] })] },
    });
    renderApp("/p/moonbase/a/boom");
    fireEvent.click(await screen.findByRole("button", { name: "Play as sprite sheet" }));
    const form = screen.getByRole("form", { name: "Sprite sheet grid" });
    const save = within(form).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText("Columns"), { target: { value: "4" } });
    fireEvent.change(within(form).getByLabelText("Rows"), { target: { value: "2" } });
    // The preview runs before anything is saved.
    expect(screen.getByRole("application", { name: "Flipbook: Boom" })).toBeTruthy();
    expect(document.querySelector("[data-slot=sprite-counter]")?.textContent).toMatch(/ \/ 8$/);
    fireEvent.change(within(form).getByLabelText("Frames"), { target: { value: "7" } });
    expect(document.querySelector("[data-slot=sprite-counter]")?.textContent).toMatch(/ \/ 7$/);
    fireEvent.click(save);

    await waitFor(() =>
      expect(screen.queryByRole("form", { name: "Sprite sheet grid" })).toBeNull(),
    );
    const patches = server.filter((c) => c.route === `PATCH /assets/${BOOM.id}/versions/1`);
    expect(patches.map((c) => c.body)).toEqual([
      { spritesheet: { columns: 4, rows: 2, frames: 7, fps: 24 } },
    ]);
    expect(screen.getByRole("application", { name: "Flipbook: Boom" })).toBeTruthy();
    expect(screen.getByText("Grid saved.")).toBeTruthy();
  });

  test("without the editor role: trying it out yes, saving no", async () => {
    const BOOM = hit("moonbase", "Boom");
    fakeServer({
      loggedIn: true,
      projects: [{ ...SPACE, role: "commenter" }],
      me: { isAdmin: false },
      assets: [BOOM],
      versions: { [BOOM.id]: [version(BOOM.id, 1, { files: [png("boom.png")] })] },
    });
    renderApp("/p/moonbase/a/boom");
    fireEvent.click(await screen.findByRole("button", { name: "Play as sprite sheet" }));
    const form = screen.getByRole("form", { name: "Sprite sheet grid" });
    expect(within(form).getByText("You can try it out; editors can save it.")).toBeTruthy();
    expect(within(form).queryByRole("button", { name: "Save" })).toBeNull();
  });

  test("in a candidate set: 'apply to all candidates', then the tiles play", async () => {
    const SET = hit("moonbase", "VFX Run", { id: "set1", kind: "candidate_set" });
    const shots: Candidate[] = [1, 2, 3].map((n) =>
      candidate("set1", n, { files: [png(`boom_${n}.png`)], thumbnailSha256: null }),
    );
    const server = fakeServer({
      loggedIn: true,
      projects: [SPACE],
      assets: [SET],
      versions: { set1: shots },
    });
    renderApp("/p/moonbase/sets/vfx-run?c=2");
    fireEvent.click(await screen.findByRole("button", { name: "Play as sprite sheet" }));
    const form = screen.getByRole("form", { name: "Sprite sheet grid" });
    fireEvent.change(within(form).getByLabelText("Columns"), { target: { value: "4" } });
    fireEvent.change(within(form).getByLabelText("Rows"), { target: { value: "4" } });
    fireEvent.click(within(form).getByRole("button", { name: "Apply to all 3 candidates" }));
    await screen.findByText("Grid saved for 3 candidates.");
    expect(
      server.filter((c) => c.route.startsWith("PATCH /assets/set1/versions/")).map((c) => c.route),
    ).toEqual([1, 2, 3].map((n) => `PATCH /assets/set1/versions/${n}`));

    // Back in the grid: every tile has its flipbook, and 'Play all' is there.
    fireEvent.keyDown(document.body, { key: "Escape", bubbles: true, cancelable: true });
    await screen.findByRole("list", { name: "Candidates" });
    await waitFor(() =>
      expect(document.querySelectorAll("[data-slot=sprite-thumb]")).toHaveLength(3),
    );
    expect(screen.getByRole("button", { name: "Play all" })).toBeTruthy();
  });
});

describe("tiles", () => {
  const SPACE = project("moonbase", { name: "Moonbase" });
  const SET = hit("moonbase", "VFX Run", { id: "set1", kind: "candidate_set" });
  const shots: Candidate[] = [1, 2, 3].map((n) =>
    candidate("set1", n, {
      files: [png(`boom_${n}.png`)],
      thumbnailSha256: `${n}`.repeat(64),
      metadata: n === 3 ? {} : { spritesheet: { columns: 2, rows: 2, fps: 20 } },
    }),
  );
  const tile = (n: number) => document.querySelector(`li[data-number="${n}"]`) as HTMLElement;
  const thumb = (n: number) => tile(n).querySelector<HTMLElement>("[data-slot=sprite-thumb]");

  async function open() {
    fakeServer({
      loggedIn: true,
      projects: [SPACE],
      assets: [SET],
      versions: { set1: shots },
      renditions: {
        "set1/1": { status: "done", items: [rendition("thumb-1024", "a")] },
        "set1/2": { status: "done", items: [] },
      },
    });
    renderApp("/p/moonbase/sets/vfx-run");
    await screen.findByRole("list", { name: "Candidates" });
    act(() => scrollToEnd());
  }
  const rendition = (kind: string, c: string) => ({
    kind,
    sha256: c.repeat(64),
    source: "generated" as const,
    size: 10,
    mime: "image/png",
  });

  test("animates on hover and focus, from thumb-1024 or the original; nothing without a grid", async () => {
    await open();
    expect(thumb(3)).toBeNull();
    expect(thumb(1)?.dataset.playing).toBeUndefined();
    fireEvent.pointerEnter(tile(1));
    await waitFor(() => expect(thumb(1)?.dataset.playing).toBe("true"));
    const canvas = await waitFor(() => {
      const found = thumb(1)?.querySelector("img");
      if (!found) throw new Error("no image");
      return found;
    });
    expect(canvas.getAttribute("src")).toBe(`/api/v1/blobs/${"a".repeat(64)}`);
    fireEvent.pointerLeave(tile(1));
    await waitFor(() => expect(thumb(1)?.dataset.playing).toBeUndefined());

    // Focus (keyboard) like hover; without thumb-1024 the original.
    act(() => (tile(2).querySelector("a") as HTMLElement).focus());
    await waitFor(() => expect(thumb(2)?.dataset.playing).toBe("true"));
    await waitFor(() =>
      expect(thumb(2)?.querySelector("img")?.getAttribute("src")).toBe(
        "/api/v1/assets/set1/versions/2/files/boom_2.png",
      ),
    );
  });

  test("'Play all' starts all sprite tiles in step and stops them", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Play all" }));
    expect(screen.getByRole("button", { name: "Play all" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    await waitFor(() => {
      expect(thumb(1)?.dataset.playing).toBe("true");
      expect(thumb(2)?.dataset.playing).toBe("true");
    });
    await waitFor(() => {
      const frames = [1, 2].map((n) => thumb(n)?.querySelector("canvas")?.dataset.frame);
      expect(frames[0]).toBeDefined();
      expect(frames[0]).not.toBe("0");
      expect(frames[1]).toBe(frames[0]);
    });
    fireEvent.click(screen.getByRole("button", { name: "Play all" }));
    await waitFor(() => expect(thumb(1)?.dataset.playing).toBeUndefined());
  });

  test("prefers-reduced-motion: hover does not play, 'Play all' does", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      await open();
      fireEvent.pointerEnter(tile(1));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(thumb(1)?.dataset.playing).toBeUndefined();
      fireEvent.click(screen.getByRole("button", { name: "Play all" }));
      await waitFor(() => expect(thumb(1)?.dataset.playing).toBe("true"));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

test("library: a sprite sheet's card animates on hover; 'Play all' appears only with sprite cards", async () => {
  const SPACE = project("moonbase", { name: "Moonbase" });
  const BOOM = hit("moonbase", "Boom", { spritesheet: { columns: 2, rows: 2 } });
  const HULL = hit("moonbase", "Hull");
  fakeServer({ loggedIn: true, projects: [SPACE], assets: [BOOM, HULL] });
  renderApp("/library?view=grid");
  await waitFor(() => hitRow("Boom"));
  act(() => scrollToEnd());
  const card = (id: string) => document.querySelector(`li[data-hit-id="${id}"]`) as HTMLElement;
  expect(card(HULL.id).querySelector("[data-slot=sprite-thumb]")).toBeNull();
  fireEvent.pointerEnter(card(BOOM.id));
  await waitFor(() =>
    expect(
      card(BOOM.id).querySelector<HTMLElement>("[data-slot=sprite-thumb]")?.dataset.playing,
    ).toBe("true"),
  );
  expect(screen.getByRole("button", { name: "Play all" })).toBeTruthy();
});

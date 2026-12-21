import type { RenditionList, Version } from "@quirkfish/kiste-api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ImageDisplay, type ImageDisplayProps } from "@/components/asset-detail/image-display";
import ImageViewer from "@/components/asset-detail/viewers/image-viewer";
import type { Rect } from "@/lib/compare-slider";
import { fakeServer, hit, version } from "./test-utils";

/** The viewer's frame has no size in jsdom; here it measures 800 × 600. */
function mockFrame(width = 800, height = 600) {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(height);
}

beforeEach(() => {
  mockFrame();
  Element.prototype.setPointerCapture = vi.fn(); // jsdom lacks it
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
});

const stage = () => screen.getByRole("application", { name: "Image view: Hull" });
const button = (name: string) => screen.getByRole("button", { name });
/** The zoom level from the toolbar, e.g. `20%`. */
const zoom = () => screen.getByText(/^[\d,]+%$/).textContent;
const checkerboard = () => document.querySelector<HTMLElement>("[data-slot=checkerboard]");
const original = () => screen.getByRole("img", { name: "Hull" }) as HTMLImageElement;
/** The image's placement: offset and scale from its surface's `transform`. */
function placement() {
  const style = (original().parentElement as HTMLElement).style.transform;
  const [, x, y, scale] =
    /translate\((-?\d+)px, (-?\d+)px\)(?: scale\(([\d.]+)\))?/.exec(style) ?? [];
  return { x: Number(x), y: Number(y), scale: Math.round(Number(scale) * 1e4) / 1e4 };
}
const sources = () => [...document.querySelectorAll("img")].map((img) => img.getAttribute("src"));
/** Give the image dimensions and report it loaded (jsdom loads no images). */
function loaded(img: Element, size?: { width: number; height: number }) {
  if (size) {
    Object.defineProperty(img, "naturalWidth", { value: size.width });
    Object.defineProperty(img, "naturalHeight", { value: size.height });
  }
  fireEvent.load(img);
}

/** A 4000 × 3000 image in an 800 × 600 frame: fitted at 20 %. */
const photo = (props: Partial<ImageDisplayProps> = {}) =>
  render(<ImageDisplay src="/orig.png" width={4000} height={3000} alt="Hull" {...props} />);

describe("fit, 1:1 and zoom", () => {
  test("starts fitted; size and zoom level are visible", () => {
    photo();
    expect(zoom()).toBe("20%");
    expect(screen.getByText("4,000 × 3,000 px")).toBeTruthy();
    expect(button("Fit to window").getAttribute("aria-pressed")).toBe("true");
    expect(button("Actual size (1:1)").getAttribute("aria-pressed")).toBe("false");
    // Fitted, there is nothing to zoom out; on a phone, vertical swiping stays with the page.
    expect(button("Zoom out").getAttribute("aria-disabled")).toBe("true");
    expect(stage().style.touchAction).toBe("pan-y");
    expect(placement()).toEqual({ x: 0, y: 0, scale: 0.2 });
  });

  test("1:1 and back; from 100 % pixels are sharp, below that smoothed", () => {
    photo();
    loaded(original());
    expect(original().style.imageRendering).toBe("");

    fireEvent.click(button("Actual size (1:1)"));
    expect(zoom()).toBe("100%");
    expect(button("Actual size (1:1)").getAttribute("aria-pressed")).toBe("true");
    expect(button("Fit to window").getAttribute("aria-pressed")).toBe("false");
    expect(original().style.imageRendering).toBe("pixelated");
    // Around the centre: 4000 × 3000 pixels, the frame shows the middle 800 × 600.
    expect(placement()).toEqual({ x: -1600, y: -1200, scale: 1 });
    expect(stage().style.touchAction).toBe("none"); // the image extends beyond: dragging belongs to the viewer

    // One step out (÷ 1.25 = 80 %): smoothed again.
    fireEvent.click(button("Zoom out"));
    expect(zoom()).toBe("80%");
    expect(original().style.imageRendering).toBe("");

    fireEvent.click(button("Fit to window"));
    expect(zoom()).toBe("20%");
    expect(button("Fit to window").getAttribute("aria-pressed")).toBe("true");
  });

  test("zoom buttons: step in and out, no effect at the limit", () => {
    photo();
    fireEvent.click(button("Zoom in"));
    expect(zoom()).toBe("25%");
    fireEvent.click(button("Zoom out"));
    expect(zoom()).toBe("20%");
    expect(button("Zoom out").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Zoom out")); // fitted: nothing left to zoom out
    expect(zoom()).toBe("20%");
    for (let i = 0; i < 40; i++) fireEvent.click(button("Zoom in"));
    expect(zoom()).toBe("6,400%");
    expect(button("Zoom in").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Zoom in"));
    expect(zoom()).toBe("6,400%");
  });

  test("a button at its limit keeps focus: blocked via aria-disabled, not disabled", () => {
    photo();
    fireEvent.click(button("Zoom in"));
    const out = button("Zoom out");
    expect(out.getAttribute("aria-disabled")).toBeNull();
    out.focus();
    fireEvent.click(out); // back to “fitted”: zooming out is at its limit
    expect(zoom()).toBe("20%");
    // A `disabled` button would lose focus here (and be gone for keyboard and screen reader).
    expect((out as HTMLButtonElement).disabled).toBe(false);
    expect(out.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(out);
    expect(out.className).toContain("opacity-50"); // looks blocked

    // The same at the top: zooming in at the limit.
    const zoomIn = button("Zoom in");
    zoomIn.focus();
    for (let i = 0; i < 40; i++) fireEvent.click(zoomIn);
    expect(zoom()).toBe("6,400%");
    expect((zoomIn as HTMLButtonElement).disabled).toBe(false);
    expect(zoomIn.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(zoomIn);
    // Free again as soon as there is something to do.
    fireEvent.click(out);
    expect(out.getAttribute("aria-disabled")).toBeNull();
    expect(zoomIn.getAttribute("aria-disabled")).toBeNull();
  });

  test("a small image stays fitted at 100 %, with sharp pixels too", () => {
    photo({ width: 64, height: 64 });
    loaded(original());
    expect(zoom()).toBe("100%");
    expect(original().style.imageRendering).toBe("pixelated");
    expect(placement()).toEqual({ x: 368, y: 268, scale: 1 });
  });

  test("vector images are never pixelated", () => {
    photo({ vector: true });
    loaded(original());
    fireEvent.click(button("Actual size (1:1)"));
    fireEvent.click(button("Zoom in"));
    expect(original().style.imageRendering).toBe("");
  });

  test("without dimensions from the metadata, those of the loaded image count", () => {
    render(<ImageDisplay src="/orig.png" alt="Hull" />);
    expect(screen.queryByText(/ px$/)).toBeNull(); // not known yet
    loaded(original(), { width: 2000, height: 1500 });
    expect(screen.getByText("2,000 × 1,500 px")).toBeTruthy();
    expect(zoom()).toBe("40%");
  });

  test("an SVG without dimensions shows no made-up size but fills the frame", () => {
    render(<ImageDisplay src="/logo.svg" alt="Hull" vector />);
    loaded(original()); // the browser knows no dimensions (naturalWidth 0)
    expect(screen.queryByText(/ px$/)).toBeNull();
    // The surface is an assumption (512 × 512); as a vector image it fits into the 800 × 600 frame.
    expect(zoom()).toBe("117%");
    expect(original().style.imageRendering).toBe(""); // never pixelated
  });

  test("an SVG with dimensions shows them and fits even small dimensions to the frame", () => {
    render(<ImageDisplay src="/logo.svg" alt="Hull" vector />);
    loaded(original(), { width: 100, height: 50 });
    expect(screen.getByText("100 × 50 px")).toBeTruthy();
    expect(zoom()).toBe("800%");
    expect(placement()).toEqual({ x: 0, y: 100, scale: 8 });
  });

  test("a fitted vector image fills the frame; 1:1 is then gone, zoom in and fit work", () => {
    photo({ width: 100, height: 100, vector: true });
    loaded(original());
    expect(zoom()).toBe("600%");
    expect(button("Fit to window").getAttribute("aria-pressed")).toBe("true");
    expect(button("Zoom out").getAttribute("aria-disabled")).toBe("true");
    // It never zooms below fitted: 1:1 would have nothing to do here.
    expect(button("Actual size (1:1)").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Actual size (1:1)"));
    expect(zoom()).toBe("600%");

    fireEvent.click(button("Zoom in"));
    expect(zoom()).toBe("750%");
    expect(button("Zoom out").getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(button("Fit to window"));
    expect(zoom()).toBe("600%");
  });

  test("the same image as raster stays at 100 %: only vector images are enlarged", () => {
    photo({ width: 100, height: 100 });
    loaded(original());
    expect(zoom()).toBe("100%");
    expect(button("Actual size (1:1)").getAttribute("aria-disabled")).toBeNull();
  });

  test("the browser's dimensions take precedence over the metadata (rotated photo: width and height swapped)", () => {
    photo({ width: 3000, height: 4000 });
    loaded(original(), { width: 4000, height: 3000 });
    expect(screen.getByText("4,000 × 3,000 px")).toBeTruthy();
    expect(zoom()).toBe("20%");
  });
});

test("when the frame changes (window, rotated phone), a fitted image follows; a chosen zoom stays", () => {
  const resized: (() => void)[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  const resize = (width: number, height: number) => {
    mockFrame(width, height);
    act(() => {
      for (const callback of resized) callback();
    });
  };
  photo();
  expect(zoom()).toBe("20%");

  resize(400, 300);
  expect(zoom()).toBe("10%");
  expect(placement()).toEqual({ x: 0, y: 0, scale: 0.1 });

  // After a manual zoom the level stays, even if the frame grows; the image is only repositioned.
  fireEvent.click(button("Actual size (1:1)"));
  resize(800, 600);
  expect(zoom()).toBe("100%");
  expect(placement()).toMatchObject({ scale: 1 });
  expect(placement().x).toBeLessThanOrEqual(0);
  expect(placement().x).toBeGreaterThanOrEqual(800 - 4000);

  // If the image then fits entirely again, it is fitted and follows the frame.
  fireEvent.click(button("Fit to window"));
  resize(4000, 3000);
  expect(zoom()).toBe("100%");
  expect(placement()).toEqual({ x: 0, y: 0, scale: 1 });
});

describe("keys", () => {
  test("+ − 0 1 zoom, arrows pan", () => {
    photo();
    const keys = (key: string, init: KeyboardEventInit = {}) =>
      fireEvent.keyDown(stage(), { key, ...init });

    keys("+");
    expect(zoom()).toBe("25%");
    keys("-");
    expect(zoom()).toBe("20%");
    keys("=");
    expect(zoom()).toBe("25%");
    keys("_");
    expect(zoom()).toBe("20%");

    keys("1");
    expect(zoom()).toBe("100%");
    expect(placement()).toMatchObject({ x: -1600, y: -1200 });
    // The arrow key moves the viewport: left means the image moves to the right.
    keys("ArrowLeft");
    expect(placement()).toMatchObject({ x: -1536, y: -1200 });
    keys("ArrowDown");
    expect(placement()).toMatchObject({ x: -1536, y: -1264 });
    keys("ArrowRight");
    keys("ArrowUp");
    expect(placement()).toMatchObject({ x: -1600, y: -1200 });

    keys("0");
    expect(zoom()).toBe("20%");
    // Fitted, the image stays centred even when arrow keys are pressed.
    keys("ArrowLeft");
    expect(placement()).toMatchObject({ x: 0, y: 0 });
  });

  test("browser shortcuts and other keys are left alone", () => {
    photo();
    // Ctrl + Plus zooms the browser page, not the image.
    expect(fireEvent.keyDown(stage(), { key: "+", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(stage(), { key: "Tab" })).toBe(true);
    expect(zoom()).toBe("20%");
    // Keys that change the view do not scroll the page.
    expect(fireEvent.keyDown(stage(), { key: "+" })).toBe(false);
    expect(fireEvent.keyDown(stage(), { key: "ArrowDown" })).toBe(false);
  });

  test("arrow keys belong to the viewer only while they change the view; otherwise the page scrolls", () => {
    photo();
    const arrows = () =>
      ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].map((key) =>
        fireEvent.keyDown(stage(), { key }),
      );
    // Fitted, there is nothing to pan: all arrows stay with the page (`true`: not prevented).
    expect(arrows()).toEqual([true, true, true, true]);
    expect(placement()).toEqual({ x: 0, y: 0, scale: 0.2 });

    // Zoomed in (1:1 around the centre, x = −1600): the viewer pans and holds the page ...
    fireEvent.keyDown(stage(), { key: "1" });
    expect(arrows()).toEqual([false, false, false, false]);
    expect(placement()).toMatchObject({ x: -1600, y: -1200 });
    // ... up to the edge: left moves the image right until it hits the edge (x = 0).
    for (let i = 0; i < 24; i++) fireEvent.keyDown(stage(), { key: "ArrowLeft" });
    expect(placement()).toMatchObject({ x: -64 });
    expect(fireEvent.keyDown(stage(), { key: "ArrowLeft" })).toBe(false); // the last step
    expect(placement()).toMatchObject({ x: 0 });
    expect(fireEvent.keyDown(stage(), { key: "ArrowLeft" })).toBe(true); // at the edge: the page may scroll
    expect(fireEvent.keyDown(stage(), { key: "ArrowRight" })).toBe(false); // back into the image
  });

  test("the frame takes focus and names its keys", () => {
    photo();
    stage().focus();
    expect(document.activeElement).toBe(stage());
    expect(stage().getAttribute("aria-keyshortcuts")).toContain("ArrowLeft");
  });
});

describe("mouse wheel, dragging and pinch", () => {
  test("the wheel zooms around the pointer and does not scroll the page", () => {
    photo();
    const notPrevented = fireEvent.wheel(stage(), { deltaY: -100, clientX: 600, clientY: 150 });
    expect(notPrevented).toBe(false);
    expect(zoom()).toBe("24%");
    // The point under the pointer stays there: the image moves up and left.
    const { x, y } = placement();
    expect(x).toBeLessThan(0);
    expect(y).toBeLessThan(0);

    fireEvent.wheel(stage(), { deltaY: 100, clientX: 600, clientY: 150 });
    expect(zoom()).toBe("20%");
    expect(placement()).toEqual({ x: 0, y: 0, scale: 0.2 }); // fitted again
  });

  test("the wheel belongs to the viewer only while it changes the view; otherwise the page scrolls", () => {
    photo();
    // Fitted and further out: nothing to do, the page scrolls (`true`: not prevented).
    expect(fireEvent.wheel(stage(), { deltaY: 100, clientX: 600, clientY: 150 })).toBe(true);
    expect(zoom()).toBe("20%");
    // Zooming in zooms and holds the page.
    expect(fireEvent.wheel(stage(), { deltaY: -100, clientX: 600, clientY: 150 })).toBe(false);
    expect(zoom()).toBe("24%");
    // Back out to fitted: the step that still changes something belongs to the viewer, the next one to the page.
    expect(fireEvent.wheel(stage(), { deltaY: 100, clientX: 600, clientY: 150 })).toBe(false);
    expect(zoom()).toBe("20%");
    expect(fireEvent.wheel(stage(), { deltaY: 100, clientX: 600, clientY: 150 })).toBe(true);

    // At the maximum, zooming in likewise stays with the page.
    for (let i = 0; i < 40; i++) fireEvent.click(button("Zoom in"));
    expect(zoom()).toBe("6,400%");
    expect(fireEvent.wheel(stage(), { deltaY: -100, clientX: 600, clientY: 150 })).toBe(true);
    expect(fireEvent.wheel(stage(), { deltaY: 100, clientX: 600, clientY: 150 })).toBe(false);
  });

  test("Ctrl + wheel (trackpad pinch) always belongs to the viewer, even at the limits: the browser does not zoom the page", () => {
    photo();
    const pinch = (deltaY: number) =>
      fireEvent.wheel(stage(), { deltaY, ctrlKey: true, clientX: 600, clientY: 150 });
    // Fitted and further out: the plain wheel would stay with the page, the pinch does not.
    expect(fireEvent.wheel(stage(), { deltaY: 100, clientX: 600, clientY: 150 })).toBe(true);
    expect(pinch(10)).toBe(false);
    expect(zoom()).toBe("20%");
    // Zooming in zooms (and holds the page as well).
    expect(pinch(-10)).toBe(false);
    expect(zoom()).not.toBe("20%");

    // At the maximum: further in changes nothing but stays with the viewer.
    for (let i = 0; i < 40; i++) fireEvent.click(button("Zoom in"));
    expect(zoom()).toBe("6,400%");
    expect(fireEvent.wheel(stage(), { deltaY: -100, clientX: 600, clientY: 150 })).toBe(true);
    expect(pinch(-10)).toBe(false);
    expect(zoom()).toBe("6,400%");
  });

  test("dragging pans, only with the left button; it stops at the edge", () => {
    photo();
    fireEvent.click(button("Actual size (1:1)"));
    expect(stage().className).toContain("cursor-grab");
    const touch = (type: "pointerDown" | "pointerMove" | "pointerUp", x: number, y: number) =>
      fireEvent[type](stage(), {
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
        clientX: x,
        clientY: y,
      });

    touch("pointerDown", 100, 100);
    expect(stage().className).toContain("cursor-grabbing");
    touch("pointerMove", 130, 90);
    expect(placement()).toMatchObject({ x: -1570, y: -1210 });
    touch("pointerMove", 100000, 0); // far past the edge
    expect(placement()).toMatchObject({ x: 0, y: -1300 });
    touch("pointerUp", 0, 0);
    expect(stage().className).not.toContain("cursor-grabbing");

    // After releasing, nothing moves any more.
    const rested = placement();
    touch("pointerMove", 10, 10);
    expect(placement()).toEqual(rested);

    // The right mouse button does not pan (context menu).
    fireEvent.pointerDown(stage(), {
      pointerId: 2,
      pointerType: "mouse",
      button: 2,
      clientX: 5,
      clientY: 5,
    });
    fireEvent.pointerMove(stage(), {
      pointerId: 2,
      pointerType: "mouse",
      clientX: 50,
      clientY: 50,
    });
    expect(placement()).toEqual(rested);
  });

  test("a two-finger pinch zooms around their centre (phone)", () => {
    photo();
    const finger = (
      type: "pointerDown" | "pointerMove" | "pointerUp",
      pointerId: number,
      x: number,
    ) => fireEvent[type](stage(), { pointerId, pointerType: "touch", clientX: x, clientY: 300 });

    finger("pointerDown", 1, 300);
    finger("pointerDown", 2, 500);
    finger("pointerMove", 1, 200); // distance 200 → 300
    finger("pointerMove", 2, 600); // 300 → 400
    expect(zoom()).toBe("40%");
    // The fingers' centre stayed at (400, 300): the image stays zoomed around it.
    expect(placement()).toEqual({ x: -400, y: -300, scale: 0.4 });

    // Bringing them together zooms out; one finger alone only pans.
    finger("pointerMove", 2, 500);
    finger("pointerMove", 1, 300);
    expect(zoom()).toBe("20%");
    finger("pointerUp", 1, 0);
    finger("pointerUp", 2, 0);
  });

  test("one finger pans, also after a pinch", () => {
    photo();
    fireEvent.click(button("Actual size (1:1)"));
    const finger = (type: "pointerDown" | "pointerMove" | "pointerUp", id: number, x: number) =>
      fireEvent[type](stage(), { pointerId: id, pointerType: "touch", clientX: x, clientY: 200 });
    finger("pointerDown", 1, 100);
    finger("pointerDown", 2, 300);
    finger("pointerUp", 2, 300);
    finger("pointerMove", 1, 140);
    expect(placement()).toMatchObject({ x: -1560 });
  });
});

describe("checkerboard", () => {
  test("lies under the loaded image, at the image's screen size, is dark on the stage and can be switched to light", () => {
    photo();
    // As long as nothing is loaded, there is nothing to put behind.
    expect(checkerboard()).toBeNull();
    loaded(original());
    expect(checkerboard()?.style.width).toBe("800px");
    expect(checkerboard()?.style.height).toBe("600px");
    expect(checkerboard()?.style.getPropertyValue("--checker")).toBe("8px"); // square size independent of zoom
    fireEvent.click(button("Zoom in"));
    expect(checkerboard()?.style.width).toBe("1000px");
    expect(checkerboard()?.style.getPropertyValue("--checker")).toBe("8px");

    // The frame is the stage (ADR 0029), and on it the checkerboard starts dark.
    expect(stage().dataset.slot).toBe("stage");
    const toggle = button("Dark checkerboard");
    expect(stage().getAttribute("data-checker")).toBe("dark");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(stage().getAttribute("data-checker")).toBe("light");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(stage().getAttribute("data-checker")).toBe("dark");
  });
});

describe("first the preview, then the original", () => {
  const withPreview = () => photo({ previewSrc: "/thumb-1024.webp", width: 4096, height: 3072 });
  const thumb = () => document.querySelector("img[src='/thumb-1024.webp']") as HTMLImageElement;

  test("the original is requested only once the preview is there, and then replaces it", () => {
    withPreview();
    expect(sources()).toEqual(["/thumb-1024.webp"]);
    expect(screen.getByRole("status").textContent).toBe("Loading …");
    expect(checkerboard()).toBeNull();

    loaded(thumb(), { width: 1024, height: 768 });
    expect(sources()).toEqual(["/thumb-1024.webp", "/orig.png"]);
    expect(screen.getByRole("status").textContent).toBe("Loading full resolution …");
    // The preview is visible, the still-loading original is not.
    expect(thumb().className).not.toContain("opacity-0");
    expect(original().className).toContain("opacity-0");
    expect(checkerboard()).not.toBeNull();
    // It fills the original's surface: dimensions and zoom are already those of the original.
    expect(screen.getByText("4,096 × 3,072 px")).toBeTruthy();
    expect(zoom()).toBe("20%");
    // The preview is never “pixelated”, not even at 100 %.
    fireEvent.click(button("Actual size (1:1)"));
    expect(thumb().style.imageRendering).toBe("");

    loaded(original(), { width: 4096, height: 3072 });
    expect(sources()).toEqual(["/orig.png"]);
    expect(original().className).not.toContain("opacity-0");
    expect(screen.queryByRole("status")).toBeNull();
    expect(original().style.imageRendering).toBe("pixelated");
    expect(zoom()).toBe("100%"); // the zoom stays when switching
  });

  test("without the original's dimensions, the preview's apply, then the original's", () => {
    render(<ImageDisplay src="/orig.png" previewSrc="/thumb-1024.webp" alt="Hull" />);
    loaded(thumb(), { width: 1024, height: 768 });
    expect(screen.getByText("1,024 × 768 px")).toBeTruthy();
    loaded(original(), { width: 4096, height: 3072 });
    expect(screen.getByText("4,096 × 3,072 px")).toBeTruthy();
  });

  test("without a preview, the original loads at once", () => {
    withPreview();
    fireEvent.error(thumb());
    expect(sources()).toEqual(["/orig.png"]);
    loaded(original());
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("if the original fails, the preview stays with a notice; without a preview an error shows", () => {
    withPreview();
    loaded(thumb());
    fireEvent.error(original());
    expect(screen.getByRole("alert").textContent).toBe("The full resolution could not be loaded.");
    expect(sources()).toEqual(["/thumb-1024.webp"]);
    expect(screen.queryByRole("status")).toBeNull();

    cleanup();
    photo();
    fireEvent.error(original());
    expect(screen.getByRole("alert").textContent).toBe("The image could not be displayed.");
    expect(sources()).toEqual([]);
    // The controls stay, the frame is there: nothing breaks away.
    expect(stage()).toBeTruthy();
  });
});

describe("image viewer of the detail page", () => {
  const THUMB_256 = "2".repeat(64);
  const THUMB_1024 = "3".repeat(64);
  const rendition = (kind: string, sha256: string) => ({
    kind,
    sha256,
    source: "generated" as const,
    size: 900,
    mime: "image/webp",
  });
  const ASSET = hit("moonbase", "Hull");
  const png = (fields: Partial<Version> = {}) =>
    version(ASSET.id, 1, {
      files: [
        { path: "hull.png", sha256: "a".repeat(64), role: "main", size: 2048, mime: "image/png" },
      ],
      metadata: { auto: { image: { width: 4096, height: 3072, format: "png" } } },
      ...fields,
    });

  /** Renders the viewer; a fake server answers the renditions. */
  function show(shown: Version, renditions?: RenditionList, failing: string[] = []) {
    fakeServer({
      loggedIn: true,
      assets: [ASSET],
      versions: { [ASSET.id]: [shown] },
      renditions: renditions && { [`${ASSET.id}/${shown.number}`]: renditions },
      failing: failing.map((route) => `GET /assets/${ASSET.id}/versions/${shown.number}${route}`),
    });
    return render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ImageViewer asset={ASSET} version={shown} />
      </QueryClientProvider>,
    );
  }

  test("waits for the renditions, shows thumb-1024 first and then loads the main file", async () => {
    const view = show(png(), {
      status: "done",
      items: [rendition("thumb-256", THUMB_256), rendition("thumb-1024", THUMB_1024)],
    });
    // Until the renditions are known nothing loads (the original must not come before the thumbnail).
    expect(view.container.querySelector("img")).toBeNull();

    await waitFor(() => expect(sources()).toEqual([`/api/v1/blobs/${THUMB_1024}`]));
    loaded(document.querySelector("img") as HTMLImageElement, { width: 1024, height: 768 });
    expect(sources()).toEqual([
      `/api/v1/blobs/${THUMB_1024}`,
      `/api/v1/assets/${ASSET.id}/versions/1/files/hull.png`,
    ]);
    // The dimensions from the metadata apply to the original.
    expect(screen.getByText("4,096 × 3,072 px")).toBeTruthy();
  });

  test("without thumb-1024 the original loads at once (thumb-256 is too small)", async () => {
    show(png(), { status: "done", items: [rendition("thumb-256", THUMB_256)] });
    await waitFor(() =>
      expect(sources()).toEqual([`/api/v1/assets/${ASSET.id}/versions/1/files/hull.png`]),
    );
  });

  test("if the renditions fail, the original loads anyway", async () => {
    show(png(), undefined, ["/renditions"]);
    await waitFor(() =>
      expect(sources()).toEqual([`/api/v1/assets/${ASSET.id}/versions/1/files/hull.png`]),
    );
  });

  test("MIME parameters change nothing: a PNG with parameters gets a preview and sharp pixels", async () => {
    const parameterized = png({
      files: [
        {
          path: "hull.png",
          sha256: "a".repeat(64),
          role: "main",
          size: 2048,
          mime: "image/png; charset=binary",
        },
      ],
    });
    show(parameterized, { status: "done", items: [rendition("thumb-1024", THUMB_1024)] });
    await waitFor(() => expect(sources()).toEqual([`/api/v1/blobs/${THUMB_1024}`]));
    loaded(document.querySelector("img") as HTMLImageElement, { width: 1024, height: 768 });
    loaded(original(), { width: 4096, height: 3072 });
    fireEvent.click(button("Actual size (1:1)"));
    expect(original().style.imageRendering).toBe("pixelated");
  });

  test("an SVG with MIME parameters counts as a vector image: no preview, never pixelated, only <img>", async () => {
    const svg = png({
      files: [
        {
          path: "logo.svg",
          sha256: "b".repeat(64),
          role: "main",
          size: 300,
          mime: "image/svg+xml;charset=utf-8",
        },
      ],
      metadata: {},
    });
    const view = show(svg, { status: "done", items: [rendition("thumb-1024", THUMB_1024)] });
    await waitFor(() => expect(sources()).toHaveLength(1));
    // The file at once instead of a rasterized thumbnail.
    expect(sources()).toEqual([`/api/v1/assets/${ASSET.id}/versions/1/files/logo.svg`]);
    loaded(original(), { width: 64, height: 64 });
    fireEvent.click(button("Zoom in"));
    expect(original().style.imageRendering).toBe("");
    expect(view.container.querySelectorAll("object, iframe, embed, script")).toHaveLength(0);
  });

  test("SVG only as <img>: never as object, frame or markup, without a preview and without sharp pixels", async () => {
    const svg = png({
      files: [
        {
          path: "icons/my logo.svg",
          sha256: "b".repeat(64),
          role: "main",
          size: 300,
          mime: "image/svg+xml",
        },
      ],
      metadata: {},
    });
    const view = show(svg, {
      status: "done",
      items: [rendition("thumb-1024", THUMB_1024)],
    });
    await waitFor(() => expect(sources()).toHaveLength(1));
    // No preview but the file at once; file path encoded segment by segment.
    expect(sources()).toEqual([`/api/v1/assets/${ASSET.id}/versions/1/files/icons/my%20logo.svg`]);
    expect(original().tagName).toBe("IMG");
    loaded(original(), { width: 64, height: 64 });
    fireEvent.click(button("Zoom in"));
    expect(original().style.imageRendering).toBe("");
    // No way for the file's scripts to run.
    expect(view.container.querySelectorAll("object, iframe, embed, script")).toHaveLength(0);
    expect(view.container.querySelectorAll("img")).toHaveLength(1);
  });
});

describe("two images stacked (version comparison)", () => {
  const first = { src: "/a.png", width: 4000, height: 3000, alt: "Hull A" };
  const second = { src: "/b.png", width: 2000, height: 1500, alt: "Hull B" };
  const compare = (props: Partial<ImageDisplayProps> = {}) =>
    render(
      <ImageDisplay {...first} overlay={second} split={0.25} {...props}>
        <button type="button">Griff</button>
      </ImageDisplay>,
    );
  const imgA = () => screen.getByRole("img", { name: "Hull A" }) as HTMLImageElement;
  const imgB = () => screen.getByRole("img", { name: "Hull B" }) as HTMLImageElement;
  const surface = (img: HTMLElement) => img.parentElement as HTMLElement;
  const clip = (img: HTMLElement) => (surface(img).parentElement as HTMLElement).style.clipPath;

  test("one frame for both: a shared label, no single size, controls above", () => {
    compare();
    expect(screen.getByRole("region", { name: "Image comparison" })).toBeTruthy();
    expect(
      screen.getByRole("application", { name: "Image comparison: Hull A and Hull B" }),
    ).toBeTruthy();
    // The individual images' dimensions do not stand for the whole.
    expect(screen.queryByText(/ px$/)).toBeNull();
    // The children are inside the frame (where the divider sits).
    expect(
      screen.getByRole("button", { name: "Griff" }).closest("[role=application]"),
    ).toBeTruthy();
    // All viewer tools remain.
    expect(button("Zoom in")).toBeTruthy();
    expect(button("Dark checkerboard")).toBeTruthy();
  });

  test("both on the same surface (the larger one), with a shared placement; each shows only its side of the divider", () => {
    compare();
    expect(surface(imgA()).style.width).toBe("4000px");
    expect(surface(imgA()).style.height).toBe("3000px");
    expect(surface(imgB()).style.width).toBe("4000px");
    expect(surface(imgB()).style.transform).toBe(surface(imgA()).style.transform);
    expect(surface(imgA()).style.transform).toContain("scale(0.2)");
    expect(imgA().className).toContain("object-contain");
    expect(imgB().className).toContain("object-contain");
    // The image fills the frame (800 px): left of 25 % (pixel 200) the first, right of it the second.
    // Transparent parts of the upper one do not let the lower one show through.
    expect(clip(imgA())).toBe("inset(0 600px 0 0)");
    expect(clip(imgB())).toBe("inset(0 0 0 200px)");

    // The zoom applies to both.
    fireEvent.click(button("Actual size (1:1)"));
    expect(surface(imgA()).style.transform).toContain("scale(1)");
    expect(surface(imgB()).style.transform).toBe(surface(imgA()).style.transform);
  });

  test("the divider moves only across the image: if it is narrower than the frame, the frame's margins are off limits", () => {
    // Portrait 300 × 600 in an 800 × 600 frame: it stays at 1:1 and spans pixels 250 to 550.
    const seen: (Rect | undefined)[] = [];
    const portrait = { width: 300, height: 600 };
    const view = (split: number) =>
      render(
        <ImageDisplay
          src="/a.png"
          alt="Hull A"
          {...portrait}
          overlay={{ src: "/b.png", alt: "Hull B", width: 150, height: 300 }}
          split={split}
        >
          {(visible) => {
            seen.push(visible);
            return null;
          }}
        </ImageDisplay>,
      );

    view(0.5);
    expect(seen.at(-1)).toEqual({ left: 250, top: 0, width: 300, height: 600 });
    // Centre of the image (pixel 400), not of the frame (also 400, here they coincide).
    expect(clip(imgA())).toBe("inset(0 400px 0 0)");
    expect(clip(imgB())).toBe("inset(0 0 0 400px)");
    cleanup();

    // At the image's edges, not the frame's: at 0 only the second is visible, at 1 only the first.
    view(0);
    expect(clip(imgA())).toBe("inset(0 550px 0 0)");
    expect(clip(imgB())).toBe("inset(0 0 0 250px)");
    cleanup();
    view(1);
    expect(clip(imgA())).toBe("inset(0 250px 0 0)");
    expect(clip(imgB())).toBe("inset(0 0 0 550px)");
    cleanup();

    // Every 10 % step changes the crop; there is no dead zone.
    const clips = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1].map((split) => {
      view(split);
      const one = clip(imgA());
      cleanup();
      return one;
    });
    expect(new Set(clips).size).toBe(11);
  });

  test("zoomed beyond the frame, the visible area is the frame; zoom and pan stay shared", () => {
    const seen: (Rect | undefined)[] = [];
    render(
      <ImageDisplay
        src="/a.png"
        alt="Hull A"
        width={300}
        height={600}
        overlay={{ src: "/b.png", alt: "Hull B", width: 150, height: 300 }}
        split={0.25}
      >
        {(visible) => {
          seen.push(visible);
          return null;
        }}
      </ImageDisplay>,
    );
    // Zoomed to 1:1 and 3× (width 900 > 800): then the image covers the frame.
    for (let i = 0; i < 4; i++) fireEvent.click(button("Zoom in"));
    expect(seen.at(-1)?.left).toBe(Math.round((800 - 300 * 1.25 ** 4) / 2));
    expect(clip(imgA())).not.toBe("inset(0 600px 0 0)");
    fireEvent.click(button("Zoom in"));
    expect(seen.at(-1)).toEqual({ left: 0, top: 0, width: 800, height: 600 });
    // As with an image that fills the frame: a quarter of the frame width.
    expect(clip(imgA())).toBe("inset(0 600px 0 0)");
    expect(clip(imgB())).toBe("inset(0 0 0 200px)");
    // Panned, it stays the frame as long as the image covers it.
    fireEvent.keyDown(screen.getByRole("application"), { key: "ArrowRight" });
    const panned = seen.at(-1);
    expect(panned).toMatchObject({ left: 0, top: 0, height: 600 });
    // Up to the half pixel that rounding the image corner leaves at the right edge (the image sits on whole pixels).
    expect(Math.abs((panned?.width ?? 0) - 800)).toBeLessThan(1);
    expect(surface(imgB()).style.transform).toBe(surface(imgA()).style.transform);
  });

  test("an image half the size becomes pixelated sooner than the large one", () => {
    compare();
    loaded(imgA());
    loaded(imgB());
    // Fitted (20 %): the small image is enlarged twice as much (40 %), still smoothed.
    expect(imgA().style.imageRendering).toBe("");
    expect(imgB().style.imageRendering).toBe("");
    // After five zoom steps (61 %) a pixel of the small image fills more than one screen pixel, a pixel of the large one does not.
    for (let i = 0; i < 5; i++) fireEvent.click(button("Zoom in"));
    expect(zoom()).toBe("61%");
    expect(imgA().style.imageRendering).toBe("");
    expect(imgB().style.imageRendering).toBe("pixelated");
  });

  test("dimensions missing: the surface follows the loaded images once both are there", () => {
    compare({ width: undefined, height: undefined, overlay: { src: "/b.png", alt: "Hull B" } });
    // Still unknown: nothing is drawn.
    expect(surface(imgA()).style.width).toBe("");
    loaded(imgA(), { width: 1000, height: 500 });
    expect(surface(imgA()).style.width).toBe("1000px");
    loaded(imgB(), { width: 500, height: 1000 });
    // The smallest surface both fit into.
    expect(surface(imgA()).style.width).toBe("1000px");
    expect(surface(imgA()).style.height).toBe("1000px");
    expect(surface(imgB()).style.height).toBe("1000px");
  });

  test("loading state and errors name the image they refer to", () => {
    compare();
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual([
      "Hull A: Loading …",
      "Hull B: Loading …",
    ]);
    fireEvent.error(imgB());
    expect(screen.getByRole("alert").textContent).toBe("Hull B: The image could not be displayed.");
    // The other image keeps loading and stays.
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual(["Hull A: Loading …"]);
    expect(imgA()).toBeTruthy();
  });

  test("without a second image everything stays as with a single one: label, size, no crop layer", () => {
    photo();
    expect(screen.getByRole("region", { name: "Image viewer" })).toBeTruthy();
    expect(screen.getByText("4,000 × 3,000 px")).toBeTruthy();
    expect(original().parentElement?.parentElement?.style.clipPath).toBeFalsy();
    expect(original().className).not.toContain("object-contain");
  });
});

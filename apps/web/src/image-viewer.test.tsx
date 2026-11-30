import type { RenditionList, Version } from "@kiste/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ImageDisplay, type ImageDisplayProps } from "@/components/asset-detail/image-display";
import ImageViewer from "@/components/asset-detail/viewers/image-viewer";
import type { Rect } from "@/lib/compare-slider";
import { fakeServer, hit, version } from "./test-utils";

/** Der Rahmen des Viewers hat in jsdom keine Größe; hier misst er 800 × 600. */
function mockFrame(width = 800, height = 600) {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(height);
}

beforeEach(() => {
  mockFrame();
  Element.prototype.setPointerCapture = vi.fn(); // jsdom kennt es nicht
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
});

const stage = () => screen.getByRole("application", { name: "Image view: Hull" });
const button = (name: string) => screen.getByRole("button", { name });
/** Die Zoomstufe aus der Werkzeugleiste, z. B. `20%`. */
const zoom = () => screen.getByText(/^[\d,]+%$/).textContent;
const checkerboard = () => document.querySelector<HTMLElement>("[data-slot=checkerboard]");
const original = () => screen.getByRole("img", { name: "Hull" }) as HTMLImageElement;
/** Die Lage des Bildes: Verschiebung und Maßstab aus dem `transform` seiner Fläche. */
function placement() {
  const style = (original().parentElement as HTMLElement).style.transform;
  const [, x, y, scale] =
    /translate\((-?\d+)px, (-?\d+)px\)(?: scale\(([\d.]+)\))?/.exec(style) ?? [];
  return { x: Number(x), y: Number(y), scale: Math.round(Number(scale) * 1e4) / 1e4 };
}
const sources = () => [...document.querySelectorAll("img")].map((img) => img.getAttribute("src"));
/** Dem Bild Abmessungen geben und sein Laden melden (jsdom lädt keine Bilder). */
function loaded(img: Element, size?: { width: number; height: number }) {
  if (size) {
    Object.defineProperty(img, "naturalWidth", { value: size.width });
    Object.defineProperty(img, "naturalHeight", { value: size.height });
  }
  fireEvent.load(img);
}

/** Ein 4000 × 3000 großes Bild im Rahmen 800 × 600: eingepasst 20 %. */
const photo = (props: Partial<ImageDisplayProps> = {}) =>
  render(<ImageDisplay src="/orig.png" width={4000} height={3000} alt="Hull" {...props} />);

describe("Einpassen, 1:1 und Zoom", () => {
  test("beginnt eingepasst; Größe und Zoomstufe sind zu sehen", () => {
    photo();
    expect(zoom()).toBe("20%");
    expect(screen.getByText("4,000 × 3,000 px")).toBeTruthy();
    expect(button("Fit to window").getAttribute("aria-pressed")).toBe("true");
    expect(button("Actual size (1:1)").getAttribute("aria-pressed")).toBe("false");
    // Eingepasst gibt es nichts zu verkleinern; auf dem Handy bleibt senkrechtes Wischen bei der Seite.
    expect(button("Zoom out").getAttribute("aria-disabled")).toBe("true");
    expect(stage().style.touchAction).toBe("pan-y");
    expect(placement()).toEqual({ x: 0, y: 0, scale: 0.2 });
  });

  test("1:1 und zurück; ab 100 % sind Pixel scharf, darunter geglättet", () => {
    photo();
    loaded(original());
    expect(original().style.imageRendering).toBe("");

    fireEvent.click(button("Actual size (1:1)"));
    expect(zoom()).toBe("100%");
    expect(button("Actual size (1:1)").getAttribute("aria-pressed")).toBe("true");
    expect(button("Fit to window").getAttribute("aria-pressed")).toBe("false");
    expect(original().style.imageRendering).toBe("pixelated");
    // Um die Mitte: 4000 × 3000 Pixel, der Rahmen zeigt die mittleren 800 × 600.
    expect(placement()).toEqual({ x: -1600, y: -1200, scale: 1 });
    expect(stage().style.touchAction).toBe("none"); // das Bild ragt hinaus: Ziehen gehört dem Viewer

    // Ein Schritt heraus (÷ 1,25 = 80 %): wieder geglättet.
    fireEvent.click(button("Zoom out"));
    expect(zoom()).toBe("80%");
    expect(original().style.imageRendering).toBe("");

    fireEvent.click(button("Fit to window"));
    expect(zoom()).toBe("20%");
    expect(button("Fit to window").getAttribute("aria-pressed")).toBe("true");
  });

  test("Zoomknöpfe: schrittweise hinein und heraus, am Ende ohne Wirkung", () => {
    photo();
    fireEvent.click(button("Zoom in"));
    expect(zoom()).toBe("25%");
    fireEvent.click(button("Zoom out"));
    expect(zoom()).toBe("20%");
    expect(button("Zoom out").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Zoom out")); // eingepasst: nichts mehr zu verkleinern
    expect(zoom()).toBe("20%");
    for (let i = 0; i < 40; i++) fireEvent.click(button("Zoom in"));
    expect(zoom()).toBe("6,400%");
    expect(button("Zoom in").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Zoom in"));
    expect(zoom()).toBe("6,400%");
  });

  test("erreicht ein Knopf seine Grenze, bleibt er im Fokus: gesperrt per aria-disabled, nicht per disabled", () => {
    photo();
    fireEvent.click(button("Zoom in"));
    const out = button("Zoom out");
    expect(out.getAttribute("aria-disabled")).toBeNull();
    out.focus();
    fireEvent.click(out); // zurück auf „eingepasst“: Verkleinern ist am Ende
    expect(zoom()).toBe("20%");
    // Ein `disabled`-Knopf verlöre hier den Fokus (und wäre für Tastatur und Screenreader weg).
    expect((out as HTMLButtonElement).disabled).toBe(false);
    expect(out.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(out);
    expect(out.className).toContain("opacity-50"); // sieht gesperrt aus

    // Dasselbe oben: Vergrößern am Anschlag.
    const zoomIn = button("Zoom in");
    zoomIn.focus();
    for (let i = 0; i < 40; i++) fireEvent.click(zoomIn);
    expect(zoom()).toBe("6,400%");
    expect((zoomIn as HTMLButtonElement).disabled).toBe(false);
    expect(zoomIn.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(zoomIn);
    // Wieder frei, sobald es etwas zu tun gibt.
    fireEvent.click(out);
    expect(out.getAttribute("aria-disabled")).toBeNull();
    expect(zoomIn.getAttribute("aria-disabled")).toBeNull();
  });

  test("ein kleines Bild bleibt eingepasst bei 100 %, auch pixelig scharf", () => {
    photo({ width: 64, height: 64 });
    loaded(original());
    expect(zoom()).toBe("100%");
    expect(original().style.imageRendering).toBe("pixelated");
    expect(placement()).toEqual({ x: 368, y: 268, scale: 1 });
  });

  test("Vektorbilder werden nie pixelig", () => {
    photo({ vector: true });
    loaded(original());
    fireEvent.click(button("Actual size (1:1)"));
    fireEvent.click(button("Zoom in"));
    expect(original().style.imageRendering).toBe("");
  });

  test("ohne Maße aus den Metadaten zählen die des geladenen Bildes", () => {
    render(<ImageDisplay src="/orig.png" alt="Hull" />);
    expect(screen.queryByText(/ px$/)).toBeNull(); // noch unbekannt
    loaded(original(), { width: 2000, height: 1500 });
    expect(screen.getByText("2,000 × 1,500 px")).toBeTruthy();
    expect(zoom()).toBe("40%");
  });

  test("ein SVG ohne Maße zeigt keine erfundene Größe, füllt aber den Rahmen", () => {
    render(<ImageDisplay src="/logo.svg" alt="Hull" vector />);
    loaded(original()); // der Browser kennt keine Maße (naturalWidth 0)
    expect(screen.queryByText(/ px$/)).toBeNull();
    // Die Fläche ist eine Annahme (512 × 512), das Bild passt als Vektorbild in den Rahmen 800 × 600.
    expect(zoom()).toBe("117%");
    expect(original().style.imageRendering).toBe(""); // nie pixelig
  });

  test("ein SVG mit Maßen zeigt sie und passt auch kleine Maße an den Rahmen an", () => {
    render(<ImageDisplay src="/logo.svg" alt="Hull" vector />);
    loaded(original(), { width: 100, height: 50 });
    expect(screen.getByText("100 × 50 px")).toBeTruthy();
    expect(zoom()).toBe("800%");
    expect(placement()).toEqual({ x: 0, y: 100, scale: 8 });
  });

  test("ein Vektorbild füllt eingepasst den Rahmen; 1:1 gibt es dann nicht mehr, Hinein und Einpassen gehen", () => {
    photo({ width: 100, height: 100, vector: true });
    loaded(original());
    expect(zoom()).toBe("600%");
    expect(button("Fit to window").getAttribute("aria-pressed")).toBe("true");
    expect(button("Zoom out").getAttribute("aria-disabled")).toBe("true");
    // Kleiner als eingepasst wird nicht gezoomt: 1:1 hätte hier nichts zu tun.
    expect(button("Actual size (1:1)").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Actual size (1:1)"));
    expect(zoom()).toBe("600%");

    fireEvent.click(button("Zoom in"));
    expect(zoom()).toBe("750%");
    expect(button("Zoom out").getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(button("Fit to window"));
    expect(zoom()).toBe("600%");
  });

  test("dasselbe Bild als Raster bleibt bei 100 %: Nur Vektorbilder werden vergrößert", () => {
    photo({ width: 100, height: 100 });
    loaded(original());
    expect(zoom()).toBe("100%");
    expect(button("Actual size (1:1)").getAttribute("aria-disabled")).toBeNull();
  });

  test("Maße des Browsers gelten vor den Metadaten (gedrehtes Foto: Breite und Höhe vertauscht)", () => {
    photo({ width: 3000, height: 4000 });
    loaded(original(), { width: 4000, height: 3000 });
    expect(screen.getByText("4,000 × 3,000 px")).toBeTruthy();
    expect(zoom()).toBe("20%");
  });
});

test("ändert sich der Rahmen (Fenster, Handy gedreht), folgt das eingepasste Bild; ein gewählter Zoom bleibt", () => {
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

  // Nach eigenem Zoom bleibt die Stufe, auch wenn der Rahmen wächst; das Bild wird nur zurechtgerückt.
  fireEvent.click(button("Actual size (1:1)"));
  resize(800, 600);
  expect(zoom()).toBe("100%");
  expect(placement()).toMatchObject({ scale: 1 });
  expect(placement().x).toBeLessThanOrEqual(0);
  expect(placement().x).toBeGreaterThanOrEqual(800 - 4000);

  // Passt das Bild danach wieder ganz hinein, ist es eingepasst und folgt dem Rahmen.
  fireEvent.click(button("Fit to window"));
  resize(4000, 3000);
  expect(zoom()).toBe("100%");
  expect(placement()).toEqual({ x: 0, y: 0, scale: 1 });
});

describe("Tasten", () => {
  test("+ − 0 1 zoomen, Pfeile verschieben", () => {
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
    // Die Pfeiltaste bewegt den Ausschnitt: nach links heißt, das Bild rückt nach rechts.
    keys("ArrowLeft");
    expect(placement()).toMatchObject({ x: -1536, y: -1200 });
    keys("ArrowDown");
    expect(placement()).toMatchObject({ x: -1536, y: -1264 });
    keys("ArrowRight");
    keys("ArrowUp");
    expect(placement()).toMatchObject({ x: -1600, y: -1200 });

    keys("0");
    expect(zoom()).toBe("20%");
    // Eingepasst bleibt das Bild mittig, auch wenn Pfeiltasten gedrückt werden.
    keys("ArrowLeft");
    expect(placement()).toMatchObject({ x: 0, y: 0 });
  });

  test("Browser-Kürzel und fremde Tasten bleiben unberührt", () => {
    photo();
    // Strg + Plus zoomt die Seite des Browsers, nicht das Bild.
    expect(fireEvent.keyDown(stage(), { key: "+", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(stage(), { key: "Tab" })).toBe(true);
    expect(zoom()).toBe("20%");
    // Tasten, die die Ansicht ändern, scrollen die Seite nicht.
    expect(fireEvent.keyDown(stage(), { key: "+" })).toBe(false);
    expect(fireEvent.keyDown(stage(), { key: "ArrowDown" })).toBe(false);
  });

  test("Pfeiltasten gehören dem Viewer nur, solange sie die Ansicht ändern; sonst scrollt die Seite", () => {
    photo();
    const arrows = () =>
      ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].map((key) =>
        fireEvent.keyDown(stage(), { key }),
      );
    // Eingepasst gibt es nichts zu verschieben: Alle Pfeile bleiben bei der Seite (`true`: nicht verhindert).
    expect(arrows()).toEqual([true, true, true, true]);
    expect(placement()).toEqual({ x: 0, y: 0, scale: 0.2 });

    // Vergrößert (1:1 um die Mitte, x = −1600): Der Viewer verschiebt und hält die Seite fest ...
    fireEvent.keyDown(stage(), { key: "1" });
    expect(arrows()).toEqual([false, false, false, false]);
    expect(placement()).toMatchObject({ x: -1600, y: -1200 });
    // ... bis zum Rand: Nach links rückt das Bild nach rechts, bis es anstößt (x = 0).
    for (let i = 0; i < 24; i++) fireEvent.keyDown(stage(), { key: "ArrowLeft" });
    expect(placement()).toMatchObject({ x: -64 });
    expect(fireEvent.keyDown(stage(), { key: "ArrowLeft" })).toBe(false); // der letzte Schritt
    expect(placement()).toMatchObject({ x: 0 });
    expect(fireEvent.keyDown(stage(), { key: "ArrowLeft" })).toBe(true); // am Rand: die Seite darf scrollen
    expect(fireEvent.keyDown(stage(), { key: "ArrowRight" })).toBe(false); // zurück ins Bild
  });

  test("der Rahmen nimmt den Fokus und nennt seine Tasten", () => {
    photo();
    stage().focus();
    expect(document.activeElement).toBe(stage());
    expect(stage().getAttribute("aria-keyshortcuts")).toContain("ArrowLeft");
  });
});

describe("Mausrad, Ziehen und Pinch", () => {
  test("das Rad zoomt um den Zeiger und scrollt die Seite nicht", () => {
    photo();
    const notPrevented = fireEvent.wheel(stage(), { deltaY: -100, clientX: 600, clientY: 150 });
    expect(notPrevented).toBe(false);
    expect(zoom()).toBe("24%");
    // Der Punkt unter dem Zeiger bleibt dort: das Bild rückt nach links oben.
    const { x, y } = placement();
    expect(x).toBeLessThan(0);
    expect(y).toBeLessThan(0);

    fireEvent.wheel(stage(), { deltaY: 100, clientX: 600, clientY: 150 });
    expect(zoom()).toBe("20%");
    expect(placement()).toEqual({ x: 0, y: 0, scale: 0.2 }); // wieder eingepasst
  });

  test("das Rad gehört dem Viewer nur, solange es die Ansicht ändert; sonst scrollt die Seite", () => {
    photo();
    // Eingepasst und weiter hinaus: nichts zu tun, die Seite scrollt (`true`: nicht verhindert).
    expect(fireEvent.wheel(stage(), { deltaY: 100, clientX: 600, clientY: 150 })).toBe(true);
    expect(zoom()).toBe("20%");
    // Hinein zoomt und hält die Seite fest.
    expect(fireEvent.wheel(stage(), { deltaY: -100, clientX: 600, clientY: 150 })).toBe(false);
    expect(zoom()).toBe("24%");
    // Wieder heraus bis zum Einpassen: Der Schritt, der noch etwas ändert, gehört dem Viewer, der nächste der Seite.
    expect(fireEvent.wheel(stage(), { deltaY: 100, clientX: 600, clientY: 150 })).toBe(false);
    expect(zoom()).toBe("20%");
    expect(fireEvent.wheel(stage(), { deltaY: 100, clientX: 600, clientY: 150 })).toBe(true);

    // Am Maximum bleibt hinein ebenso bei der Seite.
    for (let i = 0; i < 40; i++) fireEvent.click(button("Zoom in"));
    expect(zoom()).toBe("6,400%");
    expect(fireEvent.wheel(stage(), { deltaY: -100, clientX: 600, clientY: 150 })).toBe(true);
    expect(fireEvent.wheel(stage(), { deltaY: 100, clientX: 600, clientY: 150 })).toBe(false);
  });

  test("Strg + Rad (Trackpad-Pinch) gehört immer dem Viewer, auch an den Grenzen: Der Browser zoomt nicht die Seite", () => {
    photo();
    const pinch = (deltaY: number) =>
      fireEvent.wheel(stage(), { deltaY, ctrlKey: true, clientX: 600, clientY: 150 });
    // Eingepasst und weiter hinaus: Das gewöhnliche Rad bliebe bei der Seite, der Pinch nicht.
    expect(fireEvent.wheel(stage(), { deltaY: 100, clientX: 600, clientY: 150 })).toBe(true);
    expect(pinch(10)).toBe(false);
    expect(zoom()).toBe("20%");
    // Hinein zoomt (und hält die Seite ebenfalls fest).
    expect(pinch(-10)).toBe(false);
    expect(zoom()).not.toBe("20%");

    // Am Maximum: weiter hinein ändert nichts, bleibt aber beim Viewer.
    for (let i = 0; i < 40; i++) fireEvent.click(button("Zoom in"));
    expect(zoom()).toBe("6,400%");
    expect(fireEvent.wheel(stage(), { deltaY: -100, clientX: 600, clientY: 150 })).toBe(true);
    expect(pinch(-10)).toBe(false);
    expect(zoom()).toBe("6,400%");
  });

  test("Ziehen verschiebt, nur mit der linken Taste; am Rand ist Schluss", () => {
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
    touch("pointerMove", 100000, 0); // weit über den Rand hinaus
    expect(placement()).toMatchObject({ x: 0, y: -1300 });
    touch("pointerUp", 0, 0);
    expect(stage().className).not.toContain("cursor-grabbing");

    // Nach dem Loslassen bewegt sich nichts mehr.
    const rested = placement();
    touch("pointerMove", 10, 10);
    expect(placement()).toEqual(rested);

    // Die rechte Maustaste verschiebt nicht (Kontextmenü).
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

  test("Pinch mit zwei Fingern zoomt um ihre Mitte (Handy)", () => {
    photo();
    const finger = (
      type: "pointerDown" | "pointerMove" | "pointerUp",
      pointerId: number,
      x: number,
    ) => fireEvent[type](stage(), { pointerId, pointerType: "touch", clientX: x, clientY: 300 });

    finger("pointerDown", 1, 300);
    finger("pointerDown", 2, 500);
    finger("pointerMove", 1, 200); // Abstand 200 → 300
    finger("pointerMove", 2, 600); // 300 → 400
    expect(zoom()).toBe("40%");
    // Die Mitte der Finger blieb bei (400, 300): Das Bild bleibt um sie gezoomt.
    expect(placement()).toEqual({ x: -400, y: -300, scale: 0.4 });

    // Wieder zusammenführen verkleinert; ein Finger allein verschiebt nur.
    finger("pointerMove", 2, 500);
    finger("pointerMove", 1, 300);
    expect(zoom()).toBe("20%");
    finger("pointerUp", 1, 0);
    finger("pointerUp", 2, 0);
  });

  test("ein Finger verschiebt, auch nach einem Pinch", () => {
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

describe("Schachbrett", () => {
  test("liegt unter dem geladenen Bild, in Bildschirmgröße des Bildes, ist auf der Bühne dunkel und lässt sich hell schalten", () => {
    photo();
    // Solange nichts geladen ist, gibt es nichts zu hinterlegen.
    expect(checkerboard()).toBeNull();
    loaded(original());
    expect(checkerboard()?.style.width).toBe("800px");
    expect(checkerboard()?.style.height).toBe("600px");
    expect(checkerboard()?.style.getPropertyValue("--checker")).toBe("8px"); // Quadratgröße unabhängig vom Zoom
    fireEvent.click(button("Zoom in"));
    expect(checkerboard()?.style.width).toBe("1000px");
    expect(checkerboard()?.style.getPropertyValue("--checker")).toBe("8px");

    // Der Rahmen ist die Bühne (ADR 0029), und auf ihr ist das Schachbrett zuerst dunkel.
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

describe("zuerst die Vorschau, dann das Original", () => {
  const withPreview = () => photo({ previewSrc: "/thumb-1024.webp", width: 4096, height: 3072 });
  const thumb = () => document.querySelector("img[src='/thumb-1024.webp']") as HTMLImageElement;

  test("das Original wird erst angefordert, wenn die Vorschau da ist, und ersetzt sie dann", () => {
    withPreview();
    expect(sources()).toEqual(["/thumb-1024.webp"]);
    expect(screen.getByRole("status").textContent).toBe("Loading …");
    expect(checkerboard()).toBeNull();

    loaded(thumb(), { width: 1024, height: 768 });
    expect(sources()).toEqual(["/thumb-1024.webp", "/orig.png"]);
    expect(screen.getByRole("status").textContent).toBe("Loading full resolution …");
    // Die Vorschau ist sichtbar, das noch ladende Original nicht.
    expect(thumb().className).not.toContain("opacity-0");
    expect(original().className).toContain("opacity-0");
    expect(checkerboard()).not.toBeNull();
    // Sie füllt die Fläche des Originals: Maße und Zoom sind schon die des Originals.
    expect(screen.getByText("4,096 × 3,072 px")).toBeTruthy();
    expect(zoom()).toBe("20%");
    // Die Vorschau ist nie „pixelig“, auch nicht bei 100 %.
    fireEvent.click(button("Actual size (1:1)"));
    expect(thumb().style.imageRendering).toBe("");

    loaded(original(), { width: 4096, height: 3072 });
    expect(sources()).toEqual(["/orig.png"]);
    expect(original().className).not.toContain("opacity-0");
    expect(screen.queryByRole("status")).toBeNull();
    expect(original().style.imageRendering).toBe("pixelated");
    expect(zoom()).toBe("100%"); // der Zoom bleibt beim Wechsel
  });

  test("ohne Maße des Originals gelten die der Vorschau, dann die des Originals", () => {
    render(<ImageDisplay src="/orig.png" previewSrc="/thumb-1024.webp" alt="Hull" />);
    loaded(thumb(), { width: 1024, height: 768 });
    expect(screen.getByText("1,024 × 768 px")).toBeTruthy();
    loaded(original(), { width: 4096, height: 3072 });
    expect(screen.getByText("4,096 × 3,072 px")).toBeTruthy();
  });

  test("fehlt die Vorschau, lädt das Original gleich", () => {
    withPreview();
    fireEvent.error(thumb());
    expect(sources()).toEqual(["/orig.png"]);
    loaded(original());
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("schlägt das Original fehl, bleibt die Vorschau mit Hinweis; ohne Vorschau steht ein Fehler da", () => {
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
    // Die Bedienelemente bleiben, der Rahmen ist da: nichts bricht weg.
    expect(stage()).toBeTruthy();
  });
});

describe("Bild-Viewer der Detailseite", () => {
  const THUMB_256 = "2".repeat(64);
  const THUMB_1024 = "3".repeat(64);
  const rendition = (kind: string, sha256: string) => ({
    kind,
    sha256,
    source: "generated" as const,
    size: 900,
    mime: "image/webp",
  });
  const ASSET = hit("space-boys", "Hull");
  const png = (fields: Partial<Version> = {}) =>
    version(ASSET.id, 1, {
      files: [
        { path: "hull.png", sha256: "a".repeat(64), role: "main", size: 2048, mime: "image/png" },
      ],
      metadata: { auto: { image: { width: 4096, height: 3072, format: "png" } } },
      ...fields,
    });

  /** Rendert den Viewer; die Renditions antwortet ein Fake-Server. */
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

  test("wartet auf die Renditions, zeigt thumb-1024 zuerst und lädt dann die Hauptdatei", async () => {
    const view = show(png(), {
      status: "done",
      items: [rendition("thumb-256", THUMB_256), rendition("thumb-1024", THUMB_1024)],
    });
    // Bis die Renditions bekannt sind, wird nichts geladen (das Original soll nicht vor dem Thumbnail kommen).
    expect(view.container.querySelector("img")).toBeNull();

    await waitFor(() => expect(sources()).toEqual([`/api/v1/blobs/${THUMB_1024}`]));
    loaded(document.querySelector("img") as HTMLImageElement, { width: 1024, height: 768 });
    expect(sources()).toEqual([
      `/api/v1/blobs/${THUMB_1024}`,
      `/api/v1/assets/${ASSET.id}/versions/1/files/hull.png`,
    ]);
    // Die Maße aus den Metadaten gelten für das Original.
    expect(screen.getByText("4,096 × 3,072 px")).toBeTruthy();
  });

  test("ohne thumb-1024 lädt gleich das Original (thumb-256 ist zu klein)", async () => {
    show(png(), { status: "done", items: [rendition("thumb-256", THUMB_256)] });
    await waitFor(() =>
      expect(sources()).toEqual([`/api/v1/assets/${ASSET.id}/versions/1/files/hull.png`]),
    );
  });

  test("scheitern die Renditions, lädt das Original trotzdem", async () => {
    show(png(), undefined, ["/renditions"]);
    await waitFor(() =>
      expect(sources()).toEqual([`/api/v1/assets/${ASSET.id}/versions/1/files/hull.png`]),
    );
  });

  test("MIME-Parameter ändern nichts: ein PNG mit Parametern bekommt Vorschau und scharfe Pixel", async () => {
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

  test("ein SVG mit MIME-Parametern gilt als Vektorbild: keine Vorschau, nie pixelig, nur <img>", async () => {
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
    // Gleich die Datei statt eines gerasterten Thumbnails.
    expect(sources()).toEqual([`/api/v1/assets/${ASSET.id}/versions/1/files/logo.svg`]);
    loaded(original(), { width: 64, height: 64 });
    fireEvent.click(button("Zoom in"));
    expect(original().style.imageRendering).toBe("");
    expect(view.container.querySelectorAll("object, iframe, embed, script")).toHaveLength(0);
  });

  test("SVG nur als <img>: nie als Objekt, Rahmen oder Markup, ohne Vorschau und ohne scharfe Pixel", async () => {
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
    // Keine Vorschau, sondern gleich die Datei; Dateipfad Segment für Segment kodiert.
    expect(sources()).toEqual([`/api/v1/assets/${ASSET.id}/versions/1/files/icons/my%20logo.svg`]);
    expect(original().tagName).toBe("IMG");
    loaded(original(), { width: 64, height: 64 });
    fireEvent.click(button("Zoom in"));
    expect(original().style.imageRendering).toBe("");
    // Kein Weg, auf dem Skripte der Datei laufen könnten.
    expect(view.container.querySelectorAll("object, iframe, embed, script")).toHaveLength(0);
    expect(view.container.querySelectorAll("img")).toHaveLength(1);
  });
});

describe("zwei Bilder übereinander (Versionsvergleich)", () => {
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

  test("ein Rahmen für beide: gemeinsame Bezeichnung, kein einzelnes Maß, Bedienelemente darüber", () => {
    compare();
    expect(screen.getByRole("region", { name: "Image comparison" })).toBeTruthy();
    expect(
      screen.getByRole("application", { name: "Image comparison: Hull A and Hull B" }),
    ).toBeTruthy();
    // Die Maße der einzelnen Bilder stehen nicht für das Ganze.
    expect(screen.queryByText(/ px$/)).toBeNull();
    // Die Kinder liegen im Rahmen (dort sitzt die Trennlinie).
    expect(
      screen.getByRole("button", { name: "Griff" }).closest("[role=application]"),
    ).toBeTruthy();
    // Alle Werkzeuge des Viewers bleiben.
    expect(button("Zoom in")).toBeTruthy();
    expect(button("Dark checkerboard")).toBeTruthy();
  });

  test("beide auf derselben Fläche (der größeren), mit gemeinsamer Lage; jedes zeigt nur seine Seite der Trennlinie", () => {
    compare();
    expect(surface(imgA()).style.width).toBe("4000px");
    expect(surface(imgA()).style.height).toBe("3000px");
    expect(surface(imgB()).style.width).toBe("4000px");
    expect(surface(imgB()).style.transform).toBe(surface(imgA()).style.transform);
    expect(surface(imgA()).style.transform).toContain("scale(0.2)");
    expect(imgA().className).toContain("object-contain");
    expect(imgB().className).toContain("object-contain");
    // Das Bild füllt den Rahmen (800 px): Links von 25 % (Pixel 200) das erste, rechts davon das zweite.
    // Durchsichtiges im oberen lässt das untere nicht durchscheinen.
    expect(clip(imgA())).toBe("inset(0 600px 0 0)");
    expect(clip(imgB())).toBe("inset(0 0 0 200px)");

    // Der Zoom gilt für beide.
    fireEvent.click(button("Actual size (1:1)"));
    expect(surface(imgA()).style.transform).toContain("scale(1)");
    expect(surface(imgB()).style.transform).toBe(surface(imgA()).style.transform);
  });

  test("die Trennlinie wandert nur über das Bild: schmaler als der Rahmen sind dessen Ränder tabu", () => {
    // Hochformat 300 × 600 im Rahmen 800 × 600: Es bleibt 1:1 und liegt bei Pixel 250 bis 550.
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
    // Mitte des Bildes (Pixel 400), nicht des Rahmens (ebenfalls 400, hier fällt es zusammen).
    expect(clip(imgA())).toBe("inset(0 400px 0 0)");
    expect(clip(imgB())).toBe("inset(0 0 0 400px)");
    cleanup();

    // An den Rändern des Bildes, nicht denen des Rahmens: bei 0 sieht man nur das zweite, bei 1 nur das erste.
    view(0);
    expect(clip(imgA())).toBe("inset(0 550px 0 0)");
    expect(clip(imgB())).toBe("inset(0 0 0 250px)");
    cleanup();
    view(1);
    expect(clip(imgA())).toBe("inset(0 250px 0 0)");
    expect(clip(imgB())).toBe("inset(0 0 0 550px)");
    cleanup();

    // Jeder Schritt von 10 % ändert den Zuschnitt, es gibt keine tote Strecke.
    const clips = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1].map((split) => {
      view(split);
      const one = clip(imgA());
      cleanup();
      return one;
    });
    expect(new Set(clips).size).toBe(11);
  });

  test("gezoomt über den Rahmen hinaus ist die sichtbare Fläche der Rahmen, Zoom und Verschieben bleiben gemeinsam", () => {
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
    // Auf 1:1 und 3× (Breite 900 > 800) gezoomt: Dann bedeckt das Bild den Rahmen.
    for (let i = 0; i < 4; i++) fireEvent.click(button("Zoom in"));
    expect(seen.at(-1)?.left).toBe(Math.round((800 - 300 * 1.25 ** 4) / 2));
    expect(clip(imgA())).not.toBe("inset(0 600px 0 0)");
    fireEvent.click(button("Zoom in"));
    expect(seen.at(-1)).toEqual({ left: 0, top: 0, width: 800, height: 600 });
    // Wie bei einem Bild, das den Rahmen füllt: ein Viertel der Rahmenbreite.
    expect(clip(imgA())).toBe("inset(0 600px 0 0)");
    expect(clip(imgB())).toBe("inset(0 0 0 200px)");
    // Verschoben bleibt es der Rahmen, solange das Bild ihn bedeckt.
    fireEvent.keyDown(screen.getByRole("application"), { key: "ArrowRight" });
    const panned = seen.at(-1);
    expect(panned).toMatchObject({ left: 0, top: 0, height: 600 });
    // Bis auf den halben Pixel, den das Runden der Bildecke am rechten Rand lässt (das Bild liegt auf ganzen Pixeln).
    expect(Math.abs((panned?.width ?? 0) - 800)).toBeLessThan(1);
    expect(surface(imgB()).style.transform).toBe(surface(imgA()).style.transform);
  });

  test("ein Bild, das nur halb so groß ist, wird früher pixelig als das große", () => {
    compare();
    loaded(imgA());
    loaded(imgB());
    // Eingepasst (20 %): Das kleine Bild ist doppelt vergrößert (40 %), noch geglättet.
    expect(imgA().style.imageRendering).toBe("");
    expect(imgB().style.imageRendering).toBe("");
    // Nach fünf Zoomschritten (61 %) füllt ein Pixel des kleinen Bildes mehr als einen Bildschirmpixel, ein Pixel des großen nicht.
    for (let i = 0; i < 5; i++) fireEvent.click(button("Zoom in"));
    expect(zoom()).toBe("61%");
    expect(imgA().style.imageRendering).toBe("");
    expect(imgB().style.imageRendering).toBe("pixelated");
  });

  test("Maße fehlen: Die Fläche folgt den geladenen Bildern, sobald beide da sind", () => {
    compare({ width: undefined, height: undefined, overlay: { src: "/b.png", alt: "Hull B" } });
    // Noch unbekannt: nichts ist gezeichnet.
    expect(surface(imgA()).style.width).toBe("");
    loaded(imgA(), { width: 1000, height: 500 });
    expect(surface(imgA()).style.width).toBe("1000px");
    loaded(imgB(), { width: 500, height: 1000 });
    // Die kleinste Fläche, in die beide passen.
    expect(surface(imgA()).style.width).toBe("1000px");
    expect(surface(imgA()).style.height).toBe("1000px");
    expect(surface(imgB()).style.height).toBe("1000px");
  });

  test("Ladezustand und Fehler nennen das Bild, das gemeint ist", () => {
    compare();
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual([
      "Hull A: Loading …",
      "Hull B: Loading …",
    ]);
    fireEvent.error(imgB());
    expect(screen.getByRole("alert").textContent).toBe("Hull B: The image could not be displayed.");
    // Das andere Bild lädt weiter und bleibt.
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual(["Hull A: Loading …"]);
    expect(imgA()).toBeTruthy();
  });

  test("ohne zweites Bild bleibt alles wie bei einem einzelnen: Bezeichnung, Maß, keine Zuschneide-Ebene", () => {
    photo();
    expect(screen.getByRole("region", { name: "Image viewer" })).toBeTruthy();
    expect(screen.getByText("4,000 × 3,000 px")).toBeTruthy();
    expect(original().parentElement?.parentElement?.style.clipPath).toBeFalsy();
    expect(original().className).not.toContain("object-contain");
  });
});

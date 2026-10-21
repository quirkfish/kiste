import type { RenditionList } from "@kiste/api";
import { AnchorSchema } from "@kiste/core/anchors";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ModelSceneProps } from "@/components/asset-detail/model-scene";
import type { LoadedModel } from "@/lib/load-model";
import type { KeyControls, ModelStage } from "@/lib/model-view";
import type { Anchor, SurfaceAnchor } from "@/lib/pins";
import { candidate } from "./test-candidates";
import { comment } from "./test-comments";
import { type FakeState, fakeServer, hit, project, renderApp, version } from "./test-utils";

// Verortete Kommentare am 3D-Modell (F-53): Marker über der Szene, Werkzeug „Punkt setzen“, Kamera zurückholen. Die Rechnung
// (Strahl, Projektion, Fahrt) steht in `model-anchor.test.ts`; hier läuft die Seite mit Fake-Server und einer Szene
// ohne WebGL, die ihre Bühne (`stage`) bereitstellt und `onFrame` meldet, wie die echte es nach jedem Bild tut.

const fake = vi.hoisted(() => ({
  controls: {
    getAzimuthalAngle: () => 1,
    setAzimuthalAngle: vi.fn(),
    getPolarAngle: () => 1,
    setPolarAngle: vi.fn(),
    dollyIn: vi.fn(),
    dollyOut: vi.fn(),
    reset: vi.fn(),
  },
  stage: { cast: vi.fn(), project: vi.fn(), occluded: vi.fn(), restore: vi.fn() },
  onFrame: undefined as (() => void) | undefined,
  loadModel: vi.fn(),
  disposeModel: vi.fn(),
}));
vi.mock("@/components/asset-detail/model-scene", () => ({
  ModelScene: ({ turntable, controls, stage, onDrawn, onFrame }: ModelSceneProps) => {
    (controls as { current: KeyControls | null }).current = fake.controls;
    (stage as { current: ModelStage | null }).current = fake.stage;
    fake.onFrame = onFrame;
    useEffect(() => {
      onDrawn();
      onFrame();
    }, [onDrawn, onFrame]);
    return <div data-testid="scene" data-turntable={turntable} />;
  },
}));
vi.mock("@/lib/load-model", () => ({
  loadModel: fake.loadModel,
  disposeModel: fake.disposeModel,
}));

const camera = (position: number[], target = [0, 0, 0]) => ({ position, target, fov: 45 });
const spot = (
  position: number[],
  node: string | undefined,
  at = camera([3, 2, 4]),
  extra: Partial<SurfaceAnchor> = {},
): SurfaceAnchor => ({
  kind: "surface",
  position,
  normal: [0, 0, 1],
  ...(node !== undefined && { node }),
  camera: at,
  ...extra,
});

const SPACE = project("space-boys", { name: "Space Boys" });
const SHIP = hit("space-boys", "Ship", { type: "model", currentVersion: 2, openComments: 2 });
const glb = (assetId: string, number: number) =>
  version(assetId, number, {
    files: [
      {
        path: "ship.glb",
        sha256: `${number}`.repeat(64),
        role: "main",
        size: 896,
        mime: "model/gltf-binary",
      },
    ],
  });
const V1 = glb(SHIP.id, 1);
const V2 = glb(SHIP.id, 2);

const ONE = comment(SHIP.id, "p1", {
  version: 2,
  body: "Rumpf achtern zu schmal",
  anchor: spot([1.24, 0.31, -0.4], "Hull_Aft", camera([3, 2, 4])),
  createdAt: "2026-01-04T10:00:00.000Z",
});
const TWO = comment(SHIP.id, "p2", {
  version: 2,
  body: "Kabine zu groß",
  anchor: spot([0.18, 0.52, 0.02], "Cabin", camera([-3, 1, 2], [0.2, 0, 0])),
  state: "resolved",
  resolvedInVersion: null,
  createdAt: "2026-01-04T11:00:00.000Z",
});
const OLD = comment(SHIP.id, "p0", {
  version: 1,
  body: "Alter Punkt",
  anchor: spot([0, 0, 0.5], "Hull_Aft"),
  createdAt: "2026-01-03T10:00:00.000Z",
});
const PLAIN = comment(SHIP.id, "c3", {
  version: 2,
  body: "Textur gefällt mir.",
  createdAt: "2026-01-04T12:00:00.000Z",
});

/** Was ein Klick auf den Würfel ergäbe: eine Stelle auf der +X-Seite. */
const HIT = spot([1, 0.5, 0.25], "Hull_Aft", camera([3, 2, 4]));

/** Die Zeit, die die Marker messen: Ein Test stellt sie vor, statt zu warten. */
let now = 1000;

beforeEach(() => {
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  // Der Rahmen der Bühne hat in jsdom keine Größe; hier misst er 800 × 600.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  Element.prototype.setPointerCapture = vi.fn(); // jsdom kennt es nicht
  Element.prototype.scrollIntoView = vi.fn();
  fake.loadModel.mockResolvedValue({ id: "ship", hidden: { roots: [] } } as unknown as LoadedModel);
  // Ein Punkt (x | y | z) steht bei (400 + 100 x | 300 − 100 y) auf der Bühne.
  fake.stage.project.mockImplementation(([x = 0, y = 0]: number[]) => ({
    x: 400 + x * 100,
    y: 300 - y * 100,
    inView: true,
  }));
  fake.stage.occluded.mockReturnValue(false);
  fake.stage.cast.mockReturnValue(undefined);
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  await i18n.changeLanguage("en");
});

const PREVIEW = "e".repeat(64);
const withPreview: RenditionList = {
  status: "done",
  items: [
    {
      kind: "preview-glb",
      sha256: PREVIEW,
      source: "uploaded",
      size: 896,
      mime: "model/gltf-binary",
    },
  ],
};

/** Öffnet die Detailseite (Version 2) und wartet auf die Szene und die Kommentare. */
async function open(extra: Partial<FakeState> = {}, path = "/p/space-boys/a/ship") {
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [SHIP],
    versions: { [SHIP.id]: [V1, V2] },
    comments: [OLD, ONE, TWO, PLAIN],
    ...extra,
  });
  renderApp(path);
  const stageElement = await screen.findByRole("application", { name: "3D view: Ship" });
  await screen.findByTestId("scene");
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  await waitFor(() => expect(comments.queryByRole("status", { name: "Loading …" })).toBeNull());
  return { calls, stage: within(stageElement), stageElement, comments };
}
const threadOf = (text: string) => screen.getByText(text).closest("li") as HTMLElement;
const toolButton = () => screen.getByRole("button", { name: "Place a point" });
const editorField = () =>
  screen.getByRole("combobox", { name: "New comment" }) as HTMLTextAreaElement;
const posted = (calls: { route: string; body?: Record<string, unknown> }[]) =>
  calls.filter((call) => call.route === `POST /assets/${SHIP.id}/comments`);
/** Das bewegliche Element eines Markers: Es trägt die Stelle auf der Bühne und `data-view`. */
const spotOf = (marker: HTMLElement) => marker.parentElement as HTMLElement;
/** Ein Klick (Maus) auf eine Stelle der Bühne: Aufsetzen und Loslassen ohne Bewegung. */
function tap(element: HTMLElement, x: number, y: number) {
  const init = {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    isPrimary: true,
    clientX: x,
    clientY: y,
  };
  fireEvent.pointerDown(element, init);
  fireEvent.pointerUp(element, init);
}
const key = (element: HTMLElement, name: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(element, { key: name, ...init });
/** Ein Bild der Szene ist gezeichnet worden: Die Marker folgen der Kamera. */
const frame = () => act(() => fake.onFrame?.());

describe("Marker und Kopfzeile", () => {
  test("ein Thread mit Punkt am Modell zeigt Knoten und Meter in Mono und „Kamera gespeichert“, aber keinen Ausschnitt", async () => {
    await open();
    const pinned = within(threadOf("Rumpf achtern zu schmal"));
    const place = pinned.getByText("Hull_Aft · x 1.24 y 0.31 z −0.40 m");
    expect(place.className).toContain("mono");
    expect(pinned.getByText("Camera saved")).toBeTruthy();
    expect(pinned.getByRole("button", { name: "Show Point 1 on the model" })).toBeTruthy();
    // Kein Snapshot in M4.5: weder ein Ausschnitt noch ein Platzhalter dafür.
    expect(threadOf("Rumpf achtern zu schmal").querySelector("[data-slot=pin-snippet]")).toBeNull();
    // Der Thread ohne Ort bleibt, wie er war.
    expect(within(threadOf("Textur gefällt mir.")).queryByText("Camera saved")).toBeNull();
  }, 30_000); // der erste Test lädt die Routen-Chunks kalt

  test("ein Anker ohne Knoten und Normale (von einem Agenten gesetzt) hat einen Marker; der Ort nennt nur die Meter", async () => {
    const bare = comment(SHIP.id, "ag", {
      version: 2,
      body: "Hier fehlt eine Kante",
      anchor: spot([0.5, 0, 0], undefined, camera([2, 1, 3]), { normal: undefined }),
    });
    const { stage } = await open({ comments: [bare] });
    const marker = await stage.findByRole("button", { name: "Point 1: Hier fehlt eine Kante" });
    expect(spotOf(marker).style.transform).toBe("translate(450px, 300px)");
    expect(
      within(threadOf("Hier fehlt eine Kante")).getByText("x 0.50 y 0.00 z 0.00 m"),
    ).toBeTruthy();
    fireEvent.click(marker);
    expect(fake.stage.restore).toHaveBeenLastCalledWith(
      { position: [2, 1, 3], target: [0, 0, 0] },
      false,
    );
  });

  test("auch auf Deutsch", async () => {
    await open();
    await act(() => i18n.changeLanguage("de"));
    const pinned = within(threadOf("Rumpf achtern zu schmal"));
    expect(pinned.getByText("Hull_Aft · x 1,24 y 0,31 z −0,40 m")).toBeTruthy();
    expect(pinned.getByText("Kamera gespeichert")).toBeTruthy();
    expect(pinned.getByRole("button", { name: "Punkt 1 am Modell zeigen" })).toBeTruthy();
  });

  test("jeder verortete Thread der angezeigten Version hat einen Marker: ein Button mit Namen an der projizierten Stelle", async () => {
    const { stage } = await open();
    const marker = await stage.findByRole("button", { name: "Point 1: Rumpf achtern zu schmal" });
    expect(marker.textContent).toBe("1");
    expect(marker.getAttribute("aria-pressed")).toBe("false");
    // (1,24 | 0,31 | −0,40) liegt bei (524 | 269) auf der Bühne, und der Marker ist im Bild.
    expect(spotOf(marker).style.transform).toBe("translate(524px, 269px)");
    expect(spotOf(marker).dataset.view).toBe("front");
    expect(fake.stage.project).toHaveBeenCalledWith([1.24, 0.31, -0.4]);
    // Ein erledigter Punkt sagt es im Namen und zeigt einen Haken.
    const done = stage.getByRole("button", { name: "Point 2 (resolved): Kabine zu groß" });
    expect(spotOf(done).style.transform).toBe("translate(418px, 248px)");
    expect(done.querySelector("svg")).toBeTruthy();
    // Der Thread ohne Ort und der aus Version 1 haben keinen.
    expect(stage.getAllByRole("button", { name: /^Point \d/ })).toHaveLength(2);
  });

  test("ein Marker ist abgeblendet, wenn das Modell ihn verdeckt, und unsichtbar, aber erreichbar, wenn er nicht im Bild ist", async () => {
    const { stage } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    expect(spotOf(marker).dataset.view).toBe("front");

    fake.stage.occluded.mockReturnValue(true);
    now += 1000;
    frame();
    expect(spotOf(marker).dataset.view).toBe("behind");
    // Abgeblendet heißt: Er bleibt bedienbar (der Mensch will auch einen Punkt auf der Rückseite wählen).
    expect(marker.getAttribute("aria-label")).toContain("Point 1");

    fake.stage.project.mockReturnValue({ x: 0, y: 0, inView: false });
    frame();
    expect(spotOf(marker).dataset.view).toBe("out");
    expect(spotOf(marker).style.transform).toBe("translate(0px, 0px)");
    // Nicht aus dem DOM: Tab und die Kopfzeile des Threads erreichen ihn auch dann.
    expect(stage.getByRole("button", { name: /^Point 1:/ })).toBe(marker);
    fireEvent.click(
      within(threadOf("Rumpf achtern zu schmal")).getByRole("button", {
        name: "Show Point 1 on the model",
      }),
    );
    await waitFor(() => expect(document.activeElement).toBe(marker));
  });

  test("Tab auf einen Marker außerhalb des Bildes fährt die Kamera zu ihm (sonst wäre sein Fokus unsichtbar); auf einen sichtbaren nicht", async () => {
    const { stage } = await open();
    const [first, second] = [
      await stage.findByRole("button", { name: /^Point 1:/ }),
      stage.getByRole("button", { name: /^Point 2/ }),
    ];
    // Punkt 1 ist im Bild, Punkt 2 hinter der Kamera.
    fake.stage.project.mockImplementation(([x = 0]: number[]) => ({ x: 0, y: 0, inView: x > 1 }));
    frame();
    expect(spotOf(first).dataset.view).toBe("front");
    expect(spotOf(second).dataset.view).toBe("out");

    fireEvent.focus(first);
    expect(fake.stage.restore).not.toHaveBeenCalled();
    fireEvent.focus(second);
    expect(fake.stage.restore).toHaveBeenCalledExactlyOnceWith(
      { position: [-3, 1, 2], target: [0.2, 0, 0] },
      false,
    );
    expect(second.getAttribute("aria-pressed")).toBe("true");
    // Schon gewählt (etwa über die Kopfzeile des Threads, die den Fokus holt): kein zweites Mal.
    fireEvent.blur(second);
    fireEvent.focus(second);
    expect(fake.stage.restore).toHaveBeenCalledOnce();
  });

  test("die Verdeckung wird gedrosselt berechnet: höchstens alle 200 ms und einmal am Ende einer Bewegung", async () => {
    const { stage } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    fake.stage.occluded.mockClear();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fake.stage.occluded.mockReturnValue(true);
    // Fünf Bilder in 50 ms: Die Marker folgen der Kamera, die Verdeckung wird nicht jedes Mal geprüft.
    for (let i = 0; i < 5; i++) {
      now += 10;
      frame();
    }
    expect(fake.stage.occluded).not.toHaveBeenCalled();
    expect(spotOf(marker).dataset.view).toBe("front");
    // Am Ende der Bewegung kommt die Prüfung noch einmal (für beide Marker).
    act(() => vi.advanceTimersByTime(250));
    expect(fake.stage.occluded).toHaveBeenCalledTimes(2);
    expect(spotOf(marker).dataset.view).toBe("behind");
  });

  test("ein Marker folgt der Kamera: mit jedem Bild steht er an der neuen Stelle", async () => {
    const { stage } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    fake.stage.project.mockReturnValue({ x: 100.004, y: 50.5, inView: true });
    frame();
    // Auf Hundertstel gerundet: `100.00400000000002px` gehört nicht ins Stylesheet.
    expect(spotOf(marker).style.transform).toBe("translate(100px, 50.5px)");
  });
});

describe("ältere Versionen und andere Dateien", () => {
  test("Punkte älterer Versionen erscheinen nicht: kein Marker, kein Geisterpunkt, kein Schalter dafür", async () => {
    const { stage } = await open({ comments: [OLD] });
    expect(stage.queryByRole("button", { name: /^Point/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Points from earlier versions" })).toBeNull();
    // Der Thread bleibt an seiner Version und im Panel von Version 1 mit seinem Ort.
    expect(fake.stage.project).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "Version 1" }));
    const pinned = await screen.findByText("Alter Punkt");
    expect(
      within(pinned.closest("li") as HTMLElement).getByText(/^Hull_Aft · x 0.00/),
    ).toBeTruthy();
    // Auf Version 1 selbst steht der Punkt dann auf dem Modell (die Bühne ist dafür neu aufgebaut).
    await screen.findByRole("button", { name: "Point 1: Alter Punkt" });
  });

  test("zeigt der Viewer die Hauptdatei, gehört ein Anker auf der Vorschau nicht dazu; bei der Vorschau schon", async () => {
    const onPreview = comment(SHIP.id, "pv", {
      version: 2,
      body: "Auf der Vorschau",
      anchor: spot([0, 0, 0.5], "Hull_Aft", camera([3, 2, 4]), { on: "preview-glb" }),
      createdAt: "2026-01-04T13:00:00.000Z",
    });
    const elsewhere = comment(SHIP.id, "ot", {
      version: 2,
      body: "Auf einer anderen Datei",
      anchor: spot([0, 0, 0.5], "Hull_Aft", camera([3, 2, 4]), { on: "lod-glb" }),
      createdAt: "2026-01-04T14:00:00.000Z",
    });
    const { stage } = await open({ comments: [ONE, onPreview, elsewhere] });
    await stage.findByRole("button", { name: /^Point 1: Rumpf/ });
    expect(stage.queryByRole("button", { name: /Auf der Vorschau/ })).toBeNull();
    expect(stage.queryByRole("button", { name: /Auf einer anderen Datei/ })).toBeNull();
    cleanup();

    // Eine .blend zeigt die Vorschau: Anker ohne `on` (Vorgabe) und mit `preview-glb` gehören dazu, andere nicht.
    const blend = version(SHIP.id, 2, {
      files: [
        {
          path: "ship.blend",
          sha256: "d".repeat(64),
          role: "main",
          size: 9000,
          mime: "application/x-blender",
        },
      ],
    });
    const again = await open({
      versions: { [SHIP.id]: [V1, blend] },
      renditions: { [`${SHIP.id}/2`]: withPreview },
      comments: [ONE, onPreview, elsewhere],
    });
    await again.stage.findByRole("button", { name: /Rumpf achtern/ });
    expect(again.stage.getByRole("button", { name: /Auf der Vorschau/ })).toBeTruthy();
    expect(again.stage.queryByRole("button", { name: /Auf einer anderen Datei/ })).toBeNull();
  });
});

describe("Punkt setzen mit der Maus", () => {
  test("der Klick wirft den Strahl; der Editor öffnet sich mit dem Ort, Senden legt den Kommentar mit dem Anker an", async () => {
    const { calls, stage, stageElement } = await open();
    await stage.findByRole("button", { name: /^Point 1:/ });
    fake.stage.cast.mockReturnValue(HIT);
    const tool = toolButton();
    expect(tool.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(tool);
    expect(tool.getAttribute("aria-pressed")).toBe("true");
    expect(stageElement.className).toContain("cursor-crosshair");
    expect(screen.getByText(/Click or tap the model to place a point/)).toBeTruthy();

    tap(stageElement, 300, 200);
    expect(fake.stage.cast).toHaveBeenCalledWith({ x: 300, y: 200 });
    // Das Werkzeug ruht danach; der vorläufige Punkt steht an der Stelle, der Editor ist offen und nennt den Ort.
    expect(tool.getAttribute("aria-pressed")).toBe("false");
    const draft = stage.getByRole("img", { name: "New Point 3" });
    expect(spotOf(draft).style.transform).toBe("translate(500px, 250px)");
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    expect(screen.getByText(/\(Hull_Aft · x 1\.00 y 0\.50 z 0\.25 m\)\./)).toBeTruthy();

    fireEvent.change(editorField(), { target: { value: "Hier zu spitz" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    const body = posted(calls)[0]?.body;
    expect(body).toEqual({ body: "Hier zu spitz", version: 2, anchor: HIT });
    // Der Server prüft denselben Anker mit seinem Schema.
    expect(AnchorSchema.safeParse(body?.anchor).success).toBe(true);
    // Aus dem vorläufigen Punkt wird der Marker des neuen Threads, mit der Nummer 3.
    await stage.findByRole("button", { name: "Point 3: Hier zu spitz" });
    expect(stage.queryByRole("img", { name: /^New Point/ })).toBeNull();
  });

  test("bei einer .blend nennt der Anker die Vorschau (`on: preview-glb`)", async () => {
    const blend = version(SHIP.id, 2, {
      files: [
        {
          path: "ship.blend",
          sha256: "d".repeat(64),
          role: "main",
          size: 9000,
          mime: "application/x-blender",
        },
      ],
    });
    const { calls, stageElement } = await open({
      versions: { [SHIP.id]: [V1, blend] },
      renditions: { [`${SHIP.id}/2`]: withPreview },
    });
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(toolButton());
    tap(stageElement, 300, 200);
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    fireEvent.change(editorField(), { target: { value: "Auf der Vorschau" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    const anchor = posted(calls)[0]?.body?.anchor as Anchor;
    expect(anchor).toEqual({ ...HIT, on: "preview-glb" });
    expect(AnchorSchema.safeParse(anchor).success).toBe(true);
  });

  test("neben dem Modell setzt der Klick nichts; das Werkzeug bleibt und sagt es", async () => {
    const { stageElement } = await open();
    fireEvent.click(toolButton());
    tap(stageElement, 10, 10);
    expect(fake.stage.cast).toHaveBeenCalledWith({ x: 10, y: 10 });
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Nothing hit: aim at the model.")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();
    // Der nächste Klick trifft.
    fake.stage.cast.mockReturnValue(HIT);
    tap(stageElement, 300, 200);
    expect(await screen.findByRole("combobox", { name: "New comment" })).toBeTruthy();
  });

  test("ein Ziehen ist kein Klick: Das Modell zu drehen setzt keinen Punkt", async () => {
    const { stageElement } = await open();
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(toolButton());
    fake.stage.cast.mockClear(); // der Knopf per Tastatur (detail 0) zielt schon einmal in die Mitte
    const init = { pointerId: 1, pointerType: "mouse", button: 0, isPrimary: true };
    fireEvent.pointerDown(stageElement, { ...init, clientX: 300, clientY: 200 });
    fireEvent.pointerUp(stageElement, { ...init, clientX: 340, clientY: 200 });
    expect(fake.stage.cast).not.toHaveBeenCalled();
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
  });

  test("ein Zeigerweg, der zum Ausgangspunkt zurückkehrt, ist ein Ziehen, kein Klick", async () => {
    const { stageElement } = await open();
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(toolButton());
    fake.stage.cast.mockClear();
    const init = { pointerId: 1, pointerType: "mouse", button: 0, isPrimary: true };
    fireEvent.pointerDown(stageElement, { ...init, clientX: 300, clientY: 200 });
    fireEvent.pointerMove(stageElement, { ...init, clientX: 420, clientY: 200 });
    fireEvent.pointerMove(stageElement, { ...init, clientX: 301, clientY: 200 });
    fireEvent.pointerUp(stageElement, { ...init, clientX: 301, clientY: 200 });
    expect(fake.stage.cast).not.toHaveBeenCalled();
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
  });

  test("endet ein Ziehen außerhalb der Bühne (das pointerup erreicht sie nicht, die Steuerung hört am Dokument), gilt der nächste Klick", async () => {
    const { stageElement } = await open();
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(toolButton());
    fake.stage.cast.mockClear();
    const init = { pointerId: 1, pointerType: "mouse", button: 0, isPrimary: true };
    fireEvent.pointerDown(stageElement, { ...init, clientX: 300, clientY: 200 });
    fireEvent.pointerMove(stageElement, { ...init, clientX: 500, clientY: 200 });
    // Losgelassen wurde neben der Bühne: Sie sieht kein pointerup.
    tap(stageElement, 320, 220);
    expect(fake.stage.cast).toHaveBeenCalledExactlyOnceWith({ x: 320, y: 220 });
  });

  test("ein zweiter Finger macht aus dem Tippen eine Geste (Zoomen, Drehen): kein Punkt", async () => {
    const { stageElement } = await open();
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(toolButton());
    fake.stage.cast.mockClear();
    const finger = (id: number, primary: boolean) => ({
      pointerId: id,
      pointerType: "touch",
      button: 0,
      isPrimary: primary,
      clientX: 300,
      clientY: 200,
    });
    fireEvent.pointerDown(stageElement, finger(1, true));
    fireEvent.pointerDown(stageElement, finger(2, false));
    fireEvent.pointerUp(stageElement, finger(2, false));
    fireEvent.pointerUp(stageElement, finger(1, true));
    expect(fake.stage.cast).not.toHaveBeenCalled();
    // Danach ist ein einzelnes Tippen wieder ein Klick.
    fireEvent.pointerDown(stageElement, finger(3, true));
    fireEvent.pointerUp(stageElement, finger(3, true));
    expect(fake.stage.cast).toHaveBeenCalledExactlyOnceWith({ x: 300, y: 200 });
  });

  test("ein Tippen ohne Werkzeug wählt nichts mehr aus", async () => {
    const { stage, stageElement } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    fireEvent.click(marker);
    expect(marker.getAttribute("aria-pressed")).toBe("true");
    tap(stageElement, 10, 10);
    expect(marker.getAttribute("aria-pressed")).toBe("false");
  });

  test("ein Klick auf einen Marker wählt seinen Thread und setzt keinen Punkt, auch bei offenem Werkzeug", async () => {
    const { stage } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(toolButton());
    fake.stage.cast.mockClear();
    const init = {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
      clientX: 524,
      clientY: 269,
    };
    fireEvent.pointerDown(marker, init);
    fireEvent.pointerUp(marker, init);
    fireEvent.click(marker);
    expect(fake.stage.cast).not.toHaveBeenCalled();
    expect(marker.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();
  });
});

describe("Punkt setzen per Tastatur", () => {
  test("P öffnet das Werkzeug, Pfeile bewegen das Fadenkreuz (Umschalt: größere Schritte), Eingabe wirft den Strahl; die Pfeile drehen das Modell nicht", async () => {
    const { calls, stageElement } = await open();
    fake.stage.cast.mockReturnValue(HIT);
    stageElement.focus();
    expect(stageElement.getAttribute("aria-keyshortcuts")).toContain("P");
    expect(key(stageElement, "p")).toBe(false); // behandelt: die Taste bleibt der Bühne
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
    // Das Fadenkreuz beginnt in der Mitte der Bühne und sagt an, worauf es zielt.
    expect(fake.stage.cast).toHaveBeenLastCalledWith({ x: 400, y: 300 });
    expect(screen.getByText("Crosshair at Hull_Aft · x 1.00 y 0.50 z 0.25 m")).toBeTruthy();

    key(stageElement, "ArrowRight", { shiftKey: true }); // 32 px
    key(stageElement, "ArrowDown"); // 4 px
    key(stageElement, "ArrowDown");
    expect(fake.stage.cast).toHaveBeenLastCalledWith({ x: 432, y: 308 });
    expect(fake.controls.setAzimuthalAngle).not.toHaveBeenCalled();
    expect(fake.controls.setPolarAngle).not.toHaveBeenCalled();

    fake.stage.cast.mockClear();
    key(stageElement, "Enter");
    expect(fake.stage.cast).toHaveBeenCalledExactlyOnceWith({ x: 432, y: 308 });
    expect(toolButton().getAttribute("aria-pressed")).toBe("false");
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    expect(screen.getByText(/\(Hull_Aft · x 1\.00 y 0\.50 z 0\.25 m\)\./)).toBeTruthy();

    fireEvent.change(editorField(), { target: { value: "Hier" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    expect(posted(calls)[0]?.body?.anchor).toEqual(HIT);
  });

  test("zielt das Fadenkreuz neben das Modell, sagt es das; Eingabe setzt dort nichts", async () => {
    const { stageElement } = await open();
    stageElement.focus();
    key(stageElement, "p");
    expect(screen.getByText("Crosshair beside the model")).toBeTruthy();
    key(stageElement, "Enter");
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Nothing hit: aim at the model.")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();
  });

  test("eine gehaltene Eingabetaste setzt keinen Punkt: Wer das Werkzeug mit Eingabe auf dem Knopf öffnet, hält sie noch, wenn der Fokus zur Bühne geht", async () => {
    const { stageElement } = await open();
    fake.stage.cast.mockReturnValue(HIT);
    stageElement.focus();
    key(stageElement, "p");
    fake.stage.cast.mockClear();
    expect(key(stageElement, "Enter", { repeat: true })).toBe(false); // behandelt, aber wirkungslos
    expect(fake.stage.cast).not.toHaveBeenCalled();
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
    key(stageElement, "Enter");
    expect(fake.stage.cast).toHaveBeenCalledOnce();
  });

  test("Esc bricht das Werkzeug ab, P schaltet es wieder aus; ohne Werkzeug drehen die Pfeile das Modell", async () => {
    const { stageElement } = await open();
    fake.stage.cast.mockReturnValue(HIT);
    stageElement.focus();

    key(stageElement, "p");
    key(stageElement, "ArrowLeft"); // bewegt das Fadenkreuz, nicht das Modell
    expect(fake.controls.setAzimuthalAngle).not.toHaveBeenCalled();
    expect(key(stageElement, "Escape")).toBe(false);
    expect(toolButton().getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();

    key(stageElement, "p");
    key(stageElement, "P", { shiftKey: true });
    expect(toolButton().getAttribute("aria-pressed")).toBe("false");

    key(stageElement, "ArrowLeft");
    expect(fake.controls.setAzimuthalAngle).toHaveBeenCalledOnce();
  });

  test("Enter auf einem Marker gehört dem Marker, nicht dem Fadenkreuz; Esc ohne Werkzeug nimmt die Wahl zurück", async () => {
    const { stage, stageElement } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    fake.stage.cast.mockReturnValue(HIT);
    stageElement.focus();
    key(stageElement, "p");
    fake.stage.cast.mockClear();
    marker.focus();
    fireEvent.keyDown(marker, { key: "Enter" });
    expect(fake.stage.cast).not.toHaveBeenCalled();

    key(stageElement, "Escape"); // Werkzeug aus
    fireEvent.click(marker);
    expect(marker.getAttribute("aria-pressed")).toBe("true");
    key(stageElement, "Escape");
    expect(marker.getAttribute("aria-pressed")).toBe("false");
  });

  test("die Tastaturhilfe führt P auf; außerhalb der Bühne löst es nichts aus", async () => {
    await open();
    fireEvent.keyDown(document.body, { key: "p" });
    expect(toolButton().getAttribute("aria-pressed")).toBe("false");

    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
    const entry = help.getByText("p").closest("div") as HTMLElement;
    expect(
      within(entry).getByText(
        "In the 3D view: place a point (arrow keys move the crosshair, Enter casts the ray, Esc cancels)",
      ),
    ).toBeTruthy();
    expect(help.getByText("Write a comment")).toBeTruthy();
  });
});

describe("die gespeicherte Kamera wiederherstellen", () => {
  const A = { position: [3, 2, 4], target: [0, 0, 0] };

  test("ein Klick auf den Marker fährt die Kamera zur gespeicherten Ansicht und wählt den Thread; ein zweiter fährt erneut", async () => {
    const { stage } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    expect(fake.stage.restore).not.toHaveBeenCalled();

    fireEvent.click(marker);
    expect(fake.stage.restore).toHaveBeenLastCalledWith(A, false);
    await waitFor(() => expect(document.activeElement).toBe(threadOf("Rumpf achtern zu schmal")));
    // Der Mensch dreht das Modell weg und klickt noch einmal: Die Kamera kommt wieder.
    fireEvent.click(marker);
    expect(fake.stage.restore).toHaveBeenCalledTimes(2);
  });

  test("ein anderer Marker fährt zu seiner eigenen Ansicht (Position und Ziel)", async () => {
    const { stage } = await open();
    fireEvent.click(await stage.findByRole("button", { name: /^Point 2/ }));
    expect(fake.stage.restore).toHaveBeenLastCalledWith(
      { position: [-3, 1, 2], target: [0.2, 0, 0] },
      false,
    );
  });

  test("die Kopfzeile des Threads und sein Fokus holen die Kamera ebenfalls", async () => {
    const { stage } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    const reply = within(threadOf("Rumpf achtern zu schmal")).getByRole("button", {
      name: "Reply",
    });
    fireEvent.focus(reply);
    expect(fake.stage.restore).toHaveBeenCalledTimes(1);
    expect(marker.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(
      within(threadOf("Rumpf achtern zu schmal")).getByRole("button", {
        name: "Show Point 1 on the model",
      }),
    );
    expect(fake.stage.restore).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(document.activeElement).toBe(marker));
  });

  test("bei reduzierter Bewegung springt die Kamera, statt zu fahren", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({ matches: query.includes("prefers-reduced-motion") })),
    );
    const { stage } = await open();
    fireEvent.click(await stage.findByRole("button", { name: /^Point 1:/ }));
    expect(fake.stage.restore).toHaveBeenLastCalledWith(A, true);
  });

  test("ein Thread einer anderen Version (Schalter „Alle Versionen“) fährt die Kamera nicht", async () => {
    const { comments } = await open();
    fireEvent.click(comments.getByRole("checkbox", { name: "All versions" }));
    const old = await screen.findByText("Alter Punkt");
    fireEvent.focus(
      within(old.closest("li") as HTMLElement).getByRole("button", { name: "Reply" }),
    );
    expect(fake.stage.restore).not.toHaveBeenCalled();
  });
});

describe("der Turntable ruht, solange man einen Punkt setzt oder einen gewählt hat", () => {
  const turntable = () => screen.getByRole("button", { name: "Turntable (rotate automatically)" });
  const spins = () => screen.getByTestId("scene").dataset.turntable;

  test("beim Setzen, mit dem vorläufigen Punkt und mit einem gewählten Punkt steht das Modell still; danach dreht es wieder", async () => {
    const { stage, stageElement } = await open();
    const marker = await stage.findByRole("button", { name: /^Point 1:/ });
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(turntable());
    expect(spins()).toBe("true");

    // Das Werkzeug ist offen: Das Modell steht, damit man es trifft.
    fireEvent.click(toolButton());
    expect(spins()).toBe("false");
    fireEvent.click(toolButton());
    expect(spins()).toBe("true");

    // Gesetzt, aber noch nicht abgeschickt: Der Punkt bleibt, wo er steht.
    fireEvent.click(toolButton());
    tap(stageElement, 300, 200);
    await screen.findByRole("combobox", { name: "New comment" });
    expect(spins()).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(spins()).toBe("true");

    // Ein gewählter Punkt hält die wiederhergestellte Ansicht, bis die Wahl wegfällt.
    fireEvent.click(marker);
    expect(spins()).toBe("false");
    stageElement.focus();
    key(stageElement, "Escape");
    expect(spins()).toBe("true");
    // Der Schalter selbst blieb die ganze Zeit an.
    expect(turntable().getAttribute("aria-pressed")).toBe("true");
  });
});

describe("Kandidaten-Einzelansicht", () => {
  const SET = hit("space-boys", "Ship Run", {
    id: "set3d",
    kind: "candidate_set",
    currentVersion: 2,
  });
  const model = (n: number) =>
    candidate("set3d", n, {
      files: [
        {
          path: `${n}.glb`,
          sha256: String(n).padStart(64, "0"),
          role: "main",
          size: 896,
          mime: "model/gltf-binary",
        },
      ],
    });
  const ON_FIRST = comment(SET.id, "k1", {
    version: 1,
    body: "Heck zu schmal",
    anchor: spot([1, 0, 0], "Hull_Aft"),
  });

  async function openCandidate(n: number) {
    const calls = fakeServer({
      loggedIn: true,
      projects: [SPACE],
      assets: [SET],
      versions: { set3d: [model(1), model(2)] },
      comments: [ON_FIRST],
    });
    renderApp(`/p/space-boys/sets/ship-run?c=${n}`);
    await screen.findByRole("heading", { name: `Candidate ${n} of 2`, level: 2 });
    const stageElement = await screen.findByRole("application", { name: "3D view: Ship Run" });
    await screen.findByTestId("scene");
    return { calls, stageElement, stage: within(stageElement) };
  }

  test("auf dem Kandidaten selbst steht der Marker; auf einem anderen nicht (Kandidaten sind keine Fassungen, es gibt keine Geister)", async () => {
    const first = await openCandidate(1);
    expect(
      await first.stage.findByRole("button", { name: "Point 1: Heck zu schmal" }),
    ).toBeTruthy();
    cleanup();

    const second = await openCandidate(2);
    await screen.findByRole("button", { name: "Place a point" });
    expect(second.stage.queryByRole("button", { name: /^Point/ })).toBeNull();
  }, 30_000);

  test("ein Punkt am Modell gehört zu diesem Kandidaten", async () => {
    const { calls, stage, stageElement } = await openCandidate(2);
    fake.stage.cast.mockReturnValue(HIT);
    fireEvent.click(await screen.findByRole("button", { name: "Place a point" }));
    tap(stageElement, 300, 200);
    await stage.findByRole("img", { name: "New Point 1" });
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    fireEvent.change(editorField(), { target: { value: "Hier auch" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() =>
      expect(calls.filter((call) => call.route === "POST /assets/set3d/comments")).toHaveLength(1),
    );
    expect(calls.find((call) => call.route === "POST /assets/set3d/comments")?.body).toEqual({
      body: "Hier auch",
      version: 2,
      anchor: HIT,
    });
    await stage.findByRole("button", { name: "Point 1: Hier auch" });
  });
});

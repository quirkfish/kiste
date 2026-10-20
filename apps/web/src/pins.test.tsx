import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  candidate,
  comment,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
  version,
} from "./test-utils";

// Verortete Kommentare im Bild (F-53): Marker, Verknüpfung mit dem Panel, Punkt setzen, Geisterpunkte. Die Rechnung
// selbst steht in `image-view.test.ts` und `pins-lib.test.ts`; hier läuft die Seite mit Fake-Server.

const SPACE = project("space-boys", { name: "Space Boys" });
const HULL = hit("space-boys", "Hull", { currentVersion: 2, openComments: 2 });
/** 1000 × 500 Pixel, eingepasst in den Rahmen von 800 × 600: 0,8-fach, 100 px Rand oben und unten. */
const SIZE = { auto: { image: { width: 1000, height: 500, format: "png" } } };
const V1 = version(HULL.id, 1, { metadata: SIZE });
const V2 = version(HULL.id, 2, { metadata: SIZE });

const ONE = comment(HULL.id, "p1", {
  version: 2,
  body: "Rost zu orange, bitte mehr Blau.",
  anchor: { kind: "point", x: 0.61, y: 0.56 },
  anchorPx: { x: 610, y: 280 },
  createdAt: "2026-01-04T10:00:00.000Z",
});
const TWO = comment(HULL.id, "p2", {
  version: 2,
  body: "Kante links ausgefranst",
  anchor: { kind: "point", x: 0.1, y: 0.2 },
  anchorPx: { x: 100, y: 100 },
  state: "resolved",
  resolvedInVersion: null,
  createdAt: "2026-01-04T11:00:00.000Z",
});
const PLAIN = comment(HULL.id, "c3", {
  version: 2,
  body: "Textur sieht gut aus.",
  createdAt: "2026-01-04T12:00:00.000Z",
});

beforeEach(() => {
  // Der Rahmen des Viewers hat in jsdom keine Größe; hier misst er 800 × 600.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  Element.prototype.setPointerCapture = vi.fn(); // jsdom kennt es nicht
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

/** Öffnet die Detailseite (Version 2) und wartet auf das Bild und die Kommentare. */
async function open(extra: Partial<FakeState> = {}, path = "/p/space-boys/a/hull") {
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [HULL],
    versions: { [HULL.id]: [V1, V2] },
    comments: [ONE, TWO, PLAIN],
    ...extra,
  });
  renderApp(path);
  const stage = await screen.findByRole("application", { name: "Image view: Hull" });
  const comments = within(await screen.findByRole("region", { name: "Comments" }));
  await waitFor(() => expect(comments.queryByRole("status", { name: "Loading …" })).toBeNull());
  return { calls, stage: within(stage), stageElement: stage, comments };
}
/** Der Thread, in dem dieser Text steht. */
const threadOf = (text: string) => screen.getByText(text).closest("li") as HTMLElement;
/** Das Bild im Ausschnitt dieses Threads (es ist nur Dekoration und hat darum keine Rolle). */
const cropOf = (text: string) => threadOf(text).querySelector("[data-slot=pin-snippet] img");

test("ein Thread mit Punkt zeigt Nummer, Ort in Mono und einen Ausschnitt der Stelle; ein Thread ohne Ort bleibt, wie er war", async () => {
  await open();

  const pinned = within(threadOf("Rost zu orange, bitte mehr Blau."));
  expect(pinned.getByRole("button", { name: "Show Point 1 in the image" })).toBeTruthy();
  const place = pinned.getByText("x 0.61 · y 0.56");
  expect(place.className).toContain("mono");
  // Der Ausschnitt: das Bild der Version, so verschoben, dass die Stelle in der Mitte der 56 px steht.
  const crop = cropOf("Rost zu orange, bitte mehr Blau.") as HTMLImageElement;
  expect(crop.getAttribute("src")).toBe(`/api/v1/assets/${HULL.id}/versions/2/files/hull.png`);
  expect(crop.style.transform).toBe("translate(calc(28px - 61%), calc(28px - 56%))");
  expect(crop.closest("[data-slot=pin-snippet]")?.getAttribute("aria-hidden")).toBe("true");

  // Der zweite Punkt (erledigt, eingeklappt) hat die Nummer 2 und denselben Aufbau.
  fireEvent.click(screen.getByRole("button", { name: /^1 resolved thread/ }));
  const done = within(threadOf("Kante links ausgefranst"));
  expect(done.getByRole("button", { name: "Show Point 2 in the image" })).toBeTruthy();
  expect(done.getByText("x 0.10 · y 0.20")).toBeTruthy();

  // Der Thread ohne Ort hat weder Nummer noch Ausschnitt.
  const plain = within(threadOf("Textur sieht gut aus."));
  expect(plain.queryByText(/^x /)).toBeNull();
  expect(cropOf("Textur sieht gut aus.")).toBeNull();
  expect(plain.queryByRole("button", { name: /Show Point/ })).toBeNull();
});

test("der Ausschnitt kommt aus dem Thumbnail der Version, wenn es eines gibt", async () => {
  const sha = "2".repeat(64);
  await open({
    renditions: {
      [`${HULL.id}/2`]: {
        status: "done",
        items: [
          { kind: "thumb-256", sha256: sha, source: "generated", size: 900, mime: "image/webp" },
        ],
      },
    },
  });
  const crop = cropOf("Rost zu orange, bitte mehr Blau.") as HTMLImageElement;
  await waitFor(() => expect(crop.getAttribute("src")).toBe(`/api/v1/blobs/${sha}`));
});

test("jeder verortete Thread hat einen Marker über dem Bild: ein Button mit Namen an der Stelle seines Ortes", async () => {
  const { stage } = await open();

  const marker = await stage.findByRole("button", {
    name: "Point 1: Rost zu orange, bitte mehr Blau.",
  });
  // Die Ecke des Bildes liegt bei (0 | 100), es ist 800 × 400 groß: (0,61 | 0,56) liegt bei (488 | 324).
  expect(marker.style.left).toBe("488px");
  expect(marker.style.top).toBe("324px");
  expect(marker.getAttribute("aria-pressed")).toBe("false");
  expect(marker.textContent).toBe("1");
  // Ein erledigter Punkt sagt es im Namen (nicht nur in der Farbe) und zeigt einen Haken.
  const done = stage.getByRole("button", { name: "Point 2 (resolved): Kante links ausgefranst" });
  expect(done.style.left).toBe("80px");
  expect(done.style.top).toBe("180px");
  expect(done.querySelector("svg")).toBeTruthy();
  expect(marker.querySelector("svg")).toBeNull();
  // Der Thread ohne Ort hat keinen.
  expect(stage.getAllByRole("button", { name: /^Point \d/ })).toHaveLength(2);
});

test("Zoomen und Verschieben nehmen die Marker mit: Sie bleiben an derselben Stelle des Bildes", async () => {
  const { stage } = await open();
  const marker = await stage.findByRole("button", { name: /^Point 1:/ });
  fireEvent.click(screen.getByRole("button", { name: "Actual size (1:1)" }));
  // 1:1 um die Mitte: 1000 × 500 Pixel, das Bild beginnt bei (−100 | 50); (0,61 | 0,56) liegt bei (510 | 330).
  expect(marker.style.left).toBe("510px");
  expect(marker.style.top).toBe("330px");
});

test("ein Klick auf den Marker wählt den Thread im Panel; der Thread hebt beim Überfahren seinen Marker hervor", async () => {
  const { stage } = await open();
  const marker = await stage.findByRole("button", { name: /^Point 1:/ });
  const item = threadOf("Rost zu orange, bitte mehr Blau.");
  const other = stage.getByRole("button", { name: /^Point 2/ });

  expect(item.getAttribute("aria-current")).toBeNull();
  fireEvent.click(marker);
  await waitFor(() => expect(document.activeElement).toBe(item));
  expect(item.getAttribute("aria-current")).toBe("true");
  expect(marker.getAttribute("aria-pressed")).toBe("true");
  expect(item.scrollIntoView).toHaveBeenCalled();

  // Umgekehrt: Der Zeiger über einem Thread hebt dessen Marker hervor, ohne etwas zu wählen.
  expect(other.dataset.active).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: /^1 resolved thread/ }));
  fireEvent.pointerEnter(threadOf("Kante links ausgefranst"));
  expect(other.dataset.active).toBe("true");
  expect(marker.dataset.active).toBe("true"); // der gewählte bleibt hervorgehoben
  fireEvent.pointerLeave(threadOf("Kante links ausgefranst"));
  expect(other.dataset.active).toBeUndefined();
});

test("der Fokus in einem Thread wählt ihn: sein Marker ist gedrückt; ein erledigter Thread klappt auf, wenn man seinen Marker wählt", async () => {
  const { stage, comments } = await open();
  const marker = await stage.findByRole("button", { name: /^Point 1:/ });
  fireEvent.focus(
    within(threadOf("Rost zu orange, bitte mehr Blau.")).getByRole("button", { name: "Reply" }),
  );
  expect(marker.getAttribute("aria-pressed")).toBe("true");

  // Der erledigte Thread ist eingeklappt; sein Marker klappt ihn auf und holt den Fokus dorthin.
  expect(comments.queryByText("Kante links ausgefranst")).toBeNull();
  fireEvent.click(stage.getByRole("button", { name: /^Point 2/ }));
  const resolved = await comments.findByText("Kante links ausgefranst");
  await waitFor(() => expect(document.activeElement).toBe(resolved.closest("li")));
  expect(marker.getAttribute("aria-pressed")).toBe("false");
});

test("die Kopfzeile eines Threads bringt den Fokus zu seinem Marker", async () => {
  const { stage } = await open();
  const marker = await stage.findByRole("button", { name: /^Point 1:/ });
  fireEvent.click(
    within(threadOf("Rost zu orange, bitte mehr Blau.")).getByRole("button", {
      name: "Show Point 1 in the image",
    }),
  );
  await waitFor(() => expect(document.activeElement).toBe(marker));
  expect(marker.getAttribute("aria-pressed")).toBe("true");
});

// ---------------------------------------------------------------------------------------------------------------
// Punkt setzen
// ---------------------------------------------------------------------------------------------------------------

/** Ein Klick (Maus) auf eine Stelle des Rahmens: Aufsetzen und Loslassen ohne Bewegung. */
function tap(element: HTMLElement, x: number, y: number) {
  const init = { pointerId: 1, pointerType: "mouse", button: 0, clientX: x, clientY: y };
  fireEvent.pointerDown(element, init);
  fireEvent.pointerUp(element, init);
}
const toolButton = () => screen.getByRole("button", { name: "Place a point" });
const editorField = () =>
  screen.getByRole("combobox", { name: "New comment" }) as HTMLTextAreaElement;
/** Die Kommentare, die die Seite angelegt hat. */
const posted = (calls: { route: string; body?: Record<string, unknown> }[]) =>
  calls.filter((call) => call.route === `POST /assets/${HULL.id}/comments`);

test("ein Punkt wird mit dem Werkzeug gesetzt: Klick ins Bild, Editor mit dem Ort, Senden legt den Kommentar mit Anker an", async () => {
  const { calls, stage, stageElement } = await open();
  const tool = toolButton();
  expect(tool.getAttribute("aria-pressed")).toBe("false");
  expect(tool.getAttribute("title")).toBe("Place a point (P)");
  expect(stageElement.className).not.toContain("cursor-crosshair");

  fireEvent.click(tool);
  expect(tool.getAttribute("aria-pressed")).toBe("true");
  expect(stageElement.className).toContain("cursor-crosshair");
  expect(screen.getByText(/Click or tap the image to place a point/)).toBeTruthy();

  // (488 | 324) im Rahmen ist (0,61 | 0,56) im Bild.
  tap(stageElement, 488, 324);
  const draft = stage.getByRole("img", { name: "New Point 3" });
  expect(draft.style.left).toBe("488px");
  expect(draft.style.top).toBe("324px");
  // Das Werkzeug ruht wieder; der Editor ist offen, hat den Fokus und nennt den Ort.
  expect(tool.getAttribute("aria-pressed")).toBe("false");
  await waitFor(() => expect(document.activeElement).toBe(editorField()));
  expect(screen.getByText(/\(x 0\.61 · y 0\.56\)\./)).toBeTruthy();

  fireEvent.change(editorField(), { target: { value: "Ring etwas größer?" } });
  fireEvent.click(screen.getByRole("button", { name: "Comment" }));
  await waitFor(() => expect(posted(calls)).toHaveLength(1));
  expect(posted(calls)[0]?.body).toEqual({
    body: "Ring etwas größer?",
    version: 2,
    anchor: { kind: "point", x: 0.61, y: 0.56 },
  });
  // Aus dem vorläufigen Punkt wird der Marker des neuen Threads, mit der Nummer 3.
  await stage.findByRole("button", { name: "Point 3: Ring etwas größer?" });
  expect(stage.queryByRole("img", { name: /^New Point/ })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();
});

test("Abbrechen entfernt den Punkt; der Editor schließt, nichts wird gesendet", async () => {
  const { calls, stage, stageElement } = await open();
  fireEvent.click(toolButton());
  tap(stageElement, 488, 324);
  await stage.findByRole("img", { name: "New Point 3" });

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(stage.queryByRole("img", { name: /^New Point/ })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();
  expect(posted(calls)).toHaveLength(0);
});

test("ein zweiter Punkt ersetzt den ersten, der angefangene Text bleibt; ein Kommentar ohne Ort bekommt einen", async () => {
  const { calls, stage, stageElement, comments } = await open();
  fireEvent.click(comments.getByRole("button", { name: /Write a comment/ }));
  fireEvent.change(editorField(), { target: { value: "Mein Text" } });
  // Ohne Punkt nennt der Hinweis keinen Ort.
  expect(screen.queryByText(/\(x /)).toBeNull();

  fireEvent.click(toolButton());
  tap(stageElement, 488, 324);
  await stage.findByRole("img", { name: "New Point 3" });
  expect(editorField().value).toBe("Mein Text");
  expect(screen.getByText(/\(x 0\.61 · y 0\.56\)\./)).toBeTruthy();

  fireEvent.click(toolButton());
  tap(stageElement, 80, 180);
  expect(stage.getAllByRole("img", { name: "New Point 3" })).toHaveLength(1);
  expect(screen.getByText(/\(x 0\.10 · y 0\.20\)\./)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Comment" }));
  await waitFor(() => expect(posted(calls)).toHaveLength(1));
  expect(posted(calls)[0]?.body).toEqual({
    body: "Mein Text",
    version: 2,
    anchor: { kind: "point", x: 0.1, y: 0.2 },
  });
});

test("ein Klick neben das Bild setzt keinen Punkt; das Werkzeug bleibt und sagt es", async () => {
  const { stage, stageElement } = await open();
  fireEvent.click(toolButton());
  tap(stageElement, 400, 50); // das Bild beginnt bei y = 100
  expect(stage.queryByRole("img", { name: /^New Point/ })).toBeNull();
  expect(toolButton().getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("The point is outside the image.")).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();
});

test("Ziehen verschiebt auch mit dem Werkzeug und setzt keinen Punkt", async () => {
  const { stage, stageElement } = await open();
  fireEvent.click(screen.getByRole("button", { name: "Actual size (1:1)" }));
  fireEvent.click(toolButton());
  const init = { pointerId: 1, pointerType: "mouse", button: 0 };
  fireEvent.pointerDown(stageElement, { ...init, clientX: 400, clientY: 300 });
  fireEvent.pointerMove(stageElement, { ...init, clientX: 450, clientY: 300 });
  fireEvent.pointerUp(stageElement, { ...init, clientX: 450, clientY: 300 });
  expect(stage.queryByRole("img", { name: /^New Point/ })).toBeNull();
  expect(toolButton().getAttribute("aria-pressed")).toBe("true");
});

test("derselbe Punkt landet bei 1×, 3× und 1:1 an derselben relativen Stelle (Toleranz 0,005)", async () => {
  const { calls, stage, stageElement } = await open();
  const marker = await stage.findByRole("button", { name: /^Point 1:/ });
  const zooms = [
    () => {},
    () => {
      for (let i = 0; i < 5; i++) fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    },
    () => fireEvent.click(screen.getByRole("button", { name: "Actual size (1:1)" })),
  ];
  for (const zoom of zooms) {
    zoom();
    // Der Marker des ersten Threads steht bei (0,61 | 0,56): dorthin klicken heißt, denselben Punkt zu setzen.
    const [x, y] = [Number.parseFloat(marker.style.left), Number.parseFloat(marker.style.top)];
    fireEvent.click(toolButton());
    tap(stageElement, x, y);
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    fireEvent.change(editorField(), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull());
  }
  const anchors = posted(calls).map((call) => call.body?.anchor as { x: number; y: number });
  expect(anchors).toHaveLength(3);
  for (const anchor of anchors) {
    expect(Math.abs(anchor.x - 0.61)).toBeLessThanOrEqual(0.005);
    expect(Math.abs(anchor.y - 0.56)).toBeLessThanOrEqual(0.005);
  }
});

test("liegt der Marker eines Threads außerhalb des Ausschnitts, schwenkt die Kopfzeile das Bild zu ihm und fokussiert ihn", async () => {
  const { stage, stageElement } = await open();
  await stage.findByRole("button", { name: /^Point 1:/ });
  // 1:1 und ganz nach links geschoben (das Bild wandert nach links): Punkt 2 (0,1 | 0,2) liegt 100 px links vom Rahmen.
  fireEvent.click(screen.getByRole("button", { name: "Actual size (1:1)" }));
  stageElement.focus();
  for (let i = 0; i < 12; i++) fireEvent.keyDown(stageElement, { key: "ArrowRight" });
  expect(stage.queryByRole("button", { name: /^Point 2/ })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: /^1 resolved thread/ }));
  fireEvent.click(
    within(threadOf("Kante links ausgefranst")).getByRole("button", {
      name: "Show Point 2 in the image",
    }),
  );
  const marker = await stage.findByRole("button", { name: /^Point 2/ });
  await waitFor(() => expect(document.activeElement).toBe(marker));
  // Das Bild wanderte nach rechts, soweit es ging (bis zu seinem linken Rand): Der Punkt liegt bei (100 | 150).
  expect([marker.style.left, marker.style.top]).toEqual(["100px", "150px"]);
});

test("wechselt die Version, fallen der gesetzte Punkt und der Editor dazu weg", async () => {
  const { stage, stageElement } = await open();
  fireEvent.click(toolButton());
  tap(stageElement, 488, 324);
  await stage.findByRole("img", { name: "New Point 3" });
  expect(editorField()).toBeTruthy();

  fireEvent.click(screen.getByRole("link", { name: "Version 1" }));
  await waitFor(() => expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull());
  expect(screen.queryByRole("img", { name: /^New Point/ })).toBeNull();
  // Zurück auf Version 2 ist der Punkt nicht wieder da.
  fireEvent.click(screen.getByRole("link", { name: "Version 2" }));
  await stage.findByRole("button", { name: /^Point 1:/ });
  expect(screen.queryByRole("img", { name: /^New Point/ })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "New comment" })).toBeNull();
});

describe("Punkt setzen per Tastatur", () => {
  const key = (element: HTMLElement, name: string, init: KeyboardEventInit = {}) =>
    fireEvent.keyDown(element, { key: name, ...init });

  test("P öffnet das Werkzeug, Pfeile bewegen das Fadenkreuz (Umschalt: größere Schritte), Eingabe setzt den Punkt", async () => {
    const { calls, stage, stageElement } = await open();
    stageElement.focus();
    expect(stageElement.getAttribute("aria-keyshortcuts")).toContain("P");
    expect(key(stageElement, "p")).toBe(false); // behandelt: die Taste bleibt der Bühne
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
    // Das Fadenkreuz beginnt in der Mitte des sichtbaren Bildes und wird angesagt.
    expect(screen.getByText("Crosshair at x 0.50 · y 0.50")).toBeTruthy();

    key(stageElement, "ArrowRight", { shiftKey: true }); // 32 px
    key(stageElement, "ArrowDown"); // 4 px
    key(stageElement, "ArrowDown");
    expect(screen.getByText("Crosshair at x 0.54 · y 0.52")).toBeTruthy();
    // Das Bild bleibt, wo es ist: Die Pfeile gehören jetzt dem Fadenkreuz.
    expect(stage.getByRole("button", { name: /^Point 1:/ }).style.left).toBe("488px");

    key(stageElement, "Enter");
    const draft = stage.getByRole("img", { name: "New Point 3" });
    expect(draft.style.left).toBe("432px");
    expect(draft.style.top).toBe("308px");
    expect(toolButton().getAttribute("aria-pressed")).toBe("false");
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    expect(screen.getByText(/\(x 0\.54 · y 0\.52\)\./)).toBeTruthy();

    fireEvent.change(editorField(), { target: { value: "Hier" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    expect(posted(calls)[0]?.body?.anchor).toEqual({ kind: "point", x: 0.54, y: 0.52 });
  });

  test("Esc bricht das Werkzeug ab, P schaltet es wieder aus; ohne Werkzeug gehören die Pfeile dem Bild", async () => {
    const { stage, stageElement } = await open();
    stageElement.focus();
    fireEvent.click(screen.getByRole("button", { name: "Actual size (1:1)" }));
    const before = stage.getByRole("button", { name: /^Point 1:/ }).style.left;

    key(stageElement, "p");
    key(stageElement, "ArrowLeft"); // bewegt das Fadenkreuz, nicht das Bild
    expect(stage.getByRole("button", { name: /^Point 1:/ }).style.left).toBe(before);
    expect(key(stageElement, "Escape")).toBe(false);
    expect(toolButton().getAttribute("aria-pressed")).toBe("false");
    expect(stage.queryByRole("img", { name: /^New Point/ })).toBeNull();

    key(stageElement, "p");
    key(stageElement, "P", { shiftKey: true });
    expect(toolButton().getAttribute("aria-pressed")).toBe("false");

    // Ohne Werkzeug verschiebt ein Pfeil das Bild wie vorher.
    key(stageElement, "ArrowLeft");
    expect(stage.getByRole("button", { name: /^Point 1:/ }).style.left).not.toBe(before);
  });

  test("gehaltene P-Taste schaltet das Werkzeug nicht im Takt der Wiederholung hin und her", async () => {
    const { stageElement } = await open();
    stageElement.focus();
    key(stageElement, "p");
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
    for (let i = 0; i < 5; i++) key(stageElement, "p", { repeat: true });
    expect(toolButton().getAttribute("aria-pressed")).toBe("true");
  });

  test("das Fadenkreuz bleibt im Bild, Eingabe ohne Werkzeug tut nichts", async () => {
    const { stage, stageElement } = await open();
    stageElement.focus();
    key(stageElement, "Enter");
    expect(stage.queryByRole("img", { name: /^New Point/ })).toBeNull();

    key(stageElement, "p");
    for (let i = 0; i < 40; i++) key(stageElement, "ArrowUp", { shiftKey: true });
    key(stageElement, "Enter");
    // Oben angekommen: die obere Kante des Bildes (y = 100 im Rahmen), nicht darüber.
    expect(stage.getByRole("img", { name: "New Point 3" }).style.top).toBe("100px");
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Geisterpunkte früherer Versionen
// ---------------------------------------------------------------------------------------------------------------

const RAINER = { id: "u1", handle: "rainer", name: "Rainer", kind: "human" } as const;
/** Auf Version 1: ein offener Punkt, einer, den Version 2 behebt, und einer, der ohne Version erledigt ist. */
const OPEN_ON_V1 = comment(HULL.id, "g1", {
  version: 1,
  author: RAINER,
  body: "Zu dunkel am Rumpf",
  anchor: { kind: "point", x: 0.3, y: 0.4 },
  createdAt: "2026-01-03T10:00:00.000Z",
});
const FIXED_IN_V2 = comment(HULL.id, "g2", {
  version: 1,
  body: "Logo fehlt",
  anchor: { kind: "point", x: 0.7, y: 0.2 },
  state: "resolved",
  resolvedInVersion: 2,
  createdAt: "2026-01-03T11:00:00.000Z",
});
const DONE_ON_V1 = comment(HULL.id, "g3", {
  version: 1,
  body: "Schon lange erledigt",
  anchor: { kind: "point", x: 0.9, y: 0.9 },
  state: "resolved",
  resolvedInVersion: null,
  createdAt: "2026-01-03T12:00:00.000Z",
});
const WITH_GHOSTS = { comments: [OPEN_ON_V1, FIXED_IN_V2, DONE_ON_V1, ONE, TWO, PLAIN] };

describe("Geisterpunkte", () => {
  test("offene und erst in dieser Version erledigte Punkte früherer Versionen stehen gestrichelt auf der neuen", async () => {
    const { stage } = await open(WITH_GHOSTS);

    const open1 = await stage.findByRole("button", { name: "Point 1 from v1: Zu dunkel am Rumpf" });
    // (0,3 | 0,4) im Bild ist (240 | 260) im Rahmen.
    expect([open1.style.left, open1.style.top]).toEqual(["240px", "260px"]);
    expect(open1.className).toContain("border-dashed");
    const fixed = stage.getByRole("button", {
      name: "Point 2 from v1, resolved in this version: Logo fehlt",
    });
    expect([fixed.style.left, fixed.style.top]).toEqual(["560px", "180px"]);
    expect(fixed.getAttribute("data-state")).toBe("resolved");
    // Die kleine Aufschrift sagt es auch Sehenden: aus v1. Ein längst erledigter Punkt ist kein Geist.
    expect(open1.textContent).toContain("v1");
    expect(stage.queryByRole("button", { name: /Schon lange erledigt/ })).toBeNull();
    // Die echten Marker der Version sind daneben unverändert, und ein Geist ist weder gedrückt noch ein Thread im Panel.
    expect(stage.getByRole("button", { name: /^Point 1: Rost/ }).className).not.toContain("dashed");
    expect(open1.getAttribute("aria-pressed")).toBeNull();
    expect(screen.queryByText("Zu dunkel am Rumpf")).toBeNull();
  });

  test("ein Schalter blendet sie aus und wieder ein", async () => {
    const { stage } = await open(WITH_GHOSTS);
    await stage.findByRole("button", { name: /^Point 1 from v1/ });
    const toggle = screen.getByRole("button", { name: "Points from earlier versions" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(stage.queryByRole("button", { name: /from v1/ })).toBeNull();
    // Die Marker der Version bleiben.
    expect(stage.getByRole("button", { name: /^Point 1: Rost/ })).toBeTruthy();

    fireEvent.click(toggle);
    expect(stage.getAllByRole("button", { name: /from v1/ })).toHaveLength(2);
  });

  test("ein Geist ist nur lesbar: Ein Klick zeigt den Kommentar mit Verweis auf seine Version, nichts lässt sich ändern", async () => {
    const { stage } = await open(WITH_GHOSTS);
    const ghost = await stage.findByRole("button", { name: /^Point 1 from v1/ });
    expect(ghost.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(ghost);
    expect(ghost.getAttribute("aria-expanded")).toBe("true");
    const card = within(ghost.nextElementSibling as HTMLElement);
    expect(card.getByText("Zu dunkel am Rumpf")).toBeTruthy();
    expect(card.getByText("From version 1, read only.")).toBeTruthy();
    expect(card.getByRole("link", { name: "Version 1" }).getAttribute("href")).toContain("v=1");
    expect(card.queryByRole("button")).toBeNull();

    // Erneut klicken oder das Bild antippen schließt die Karte.
    fireEvent.click(ghost);
    expect(ghost.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(ghost);
    tap(screen.getByRole("application", { name: "Image view: Hull" }), 700, 500);
    expect(ghost.getAttribute("aria-expanded")).toBe("false");
    expect(stage.queryByText("Zu dunkel am Rumpf")).toBeNull();
  });

  test("auf der Version, aus der die Punkte stammen, sind sie echte Marker, und es gibt keine Geister und keinen Schalter", async () => {
    const { stage } = await open(WITH_GHOSTS, "/p/space-boys/a/hull?v=1");
    expect(await stage.findByRole("button", { name: "Point 1: Zu dunkel am Rumpf" })).toBeTruthy();
    expect(stage.getAllByRole("button", { name: /^Point \d/ })).toHaveLength(3);
    expect(stage.queryByRole("button", { name: /from v1/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Points from earlier versions" })).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Text: Zeilen kommentieren
// ---------------------------------------------------------------------------------------------------------------

// Der Text-Viewer lädt seinen Chunk beim ersten Mal kalt; auf dem NAS-Runner dauert das einige Sekunden.
describe("Zeilen im Text", { timeout: 30_000 }, () => {
  const NOTES = hit("space-boys", "Notes", { type: "text", currentVersion: 1, openComments: 2 });
  const file = (path: string, mime = "text/plain") => ({
    path,
    sha256: "a".repeat(64),
    role: "main" as const,
    size: 200,
    mime,
  });
  const SOURCE = [
    "extends Node",
    "",
    "func _ready():",
    "\tprint(1)",
    "\tprint(2)",
    "",
    "func _process(delta):",
    "\tpass",
  ].join("\n");
  const RANGE = comment(NOTES.id, "t1", {
    version: 1,
    body: "Diese Funktion ist zu lang",
    anchor: { kind: "lines", from: 3, to: 5, quote: "func _ready():" },
    createdAt: "2026-01-03T10:00:00.000Z",
  });
  const ONE_LINE = comment(NOTES.id, "t2", {
    version: 1,
    body: "Hier fehlt ein Typ",
    anchor: { kind: "lines", from: 7 },
    state: "resolved",
    resolvedInVersion: null,
    createdAt: "2026-01-03T11:00:00.000Z",
  });

  /** Öffnet das Asset als Textdatei; der Inhalt kommt von der Adresse der Datei, alles andere vom Fake-Server. */
  async function openText(
    text = SOURCE,
    path = "notes.txt",
    extra: Partial<FakeState> = {},
    rendered = false,
  ) {
    const mime = path.endsWith(".md")
      ? "text/markdown"
      : path.endsWith(".dat")
        ? "application/octet-stream"
        : "text/plain";
    const calls = fakeServer({
      loggedIn: true,
      projects: [SPACE],
      assets: [NOTES],
      versions: { [NOTES.id]: [version(NOTES.id, 1, { files: [file(path, mime)] })] },
      comments: [RANGE, ONE_LINE],
      ...extra,
    });
    const fake = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        // Nicht über `new Request`: Das Signal der Abfrage stammt aus jsdom und passt nicht zum `Request` von Node.
        const address = input instanceof Request ? input.url : String(input);
        return /\/versions\/\d+\/files\//.test(address) ? new Response(text) : fake(input, init);
      }),
    );
    renderApp("/p/space-boys/a/notes");
    // Gerendertes Markdown hat keinen Bereich „Inhalt“ (Zeilen gibt es dort nicht).
    await screen.findByRole("region", { name: "Text viewer" }, { timeout: 15_000 });
    const code = rendered
      ? (null as unknown as HTMLElement)
      : await screen.findByRole("region", { name: `Content of ${path}` });
    const comments = within(await screen.findByRole("region", { name: "Comments" }));
    await waitFor(() => expect(comments.queryByRole("status", { name: "Loading …" })).toBeNull());
    return { calls, code, codeQueries: within(code), comments };
  }
  const lineOf = (code: HTMLElement, n: number) =>
    code.querySelector(`.code-line[data-line="${n}"]`) as HTMLElement;
  const numberOf = (code: HTMLElement, n: number) =>
    lineOf(code, n).querySelector(".line-no") as HTMLElement;

  test("ein Klick auf eine Zeilennummer wählt die Zeile, Umschalt-Klick einen Bereich; die Leiste nennt ihn", async () => {
    const { code } = await openText();
    expect(screen.queryByRole("group", { name: "Selected lines" })).toBeNull();

    fireEvent.click(numberOf(code, 3));
    const bar = within(screen.getByRole("group", { name: "Selected lines" }));
    expect((bar.getByLabelText("From line") as HTMLInputElement).value).toBe("3");
    expect((bar.getByLabelText("To line") as HTMLInputElement).value).toBe("3");
    expect(bar.getByRole("button", { name: "Comment on Line 3" })).toBeTruthy();
    expect(lineOf(code, 3).dataset.tint).toBe("selection");
    expect(lineOf(code, 4).dataset.tint).toBeUndefined();

    fireEvent.click(numberOf(code, 5), { shiftKey: true });
    expect((bar.getByLabelText("To line") as HTMLInputElement).value).toBe("5");
    expect(bar.getByRole("button", { name: "Comment on Lines 3–5" })).toBeTruthy();
    expect([3, 4, 5].map((n) => lineOf(code, n).dataset.tint)).toEqual([
      "selection",
      "selection",
      "selection",
    ]);
    expect(lineOf(code, 6).dataset.tint).toBeUndefined();

    // Dieselbe Zeile noch einmal (einzeln gewählt) hebt auf; die Leiste verschwindet.
    fireEvent.click(numberOf(code, 7));
    fireEvent.click(numberOf(code, 7));
    expect(screen.queryByRole("group", { name: "Selected lines" })).toBeNull();
  });

  test("„Kommentar zu Zeilen“ öffnet den Editor mit dem Anker: von, bis und der markierte Text", async () => {
    const { calls, code } = await openText();
    fireEvent.click(numberOf(code, 3));
    fireEvent.click(numberOf(code, 5), { shiftKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Comment on Lines 3–5" }));

    // Der Editor hat den Fokus und nennt die Zeilen; sie bleiben im Text markiert, die Auswahlleiste ist zu.
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    expect(screen.getByText(/\(Lines 3–5\)\./)).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Selected lines" })).toBeNull();
    expect([3, 5, 6].map((n) => lineOf(code, n).dataset.tint)).toEqual([
      "draft",
      "draft",
      undefined,
    ]);

    fireEvent.change(editorField(), { target: { value: "Zu lang" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    const noteComments = `POST /assets/${NOTES.id}/comments`;
    await waitFor(() =>
      expect(calls.filter((call) => call.route === noteComments)).toHaveLength(1),
    );
    expect(calls.find((call) => call.route === noteComments)?.body).toEqual({
      body: "Zu lang",
      version: 1,
      anchor: { kind: "lines", from: 3, to: 5, quote: "func _ready():\n\tprint(1)\n\tprint(2)" },
    });
    // Danach ist die Markierung weg; ein Marker steht in der Zeilenspalte.
    await within(lineOf(code, 3)).findByRole("button", { name: "Lines 3–5: Zu lang" });
    expect(lineOf(code, 3).dataset.tint).toBeUndefined();
  });

  test("Abbrechen nimmt die Markierung der Zeilen zurück", async () => {
    const { code } = await openText();
    fireEvent.click(numberOf(code, 2));
    fireEvent.click(screen.getByRole("button", { name: "Comment on Line 2" }));
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    expect(lineOf(code, 2).dataset.tint).toBe("draft");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(lineOf(code, 2).dataset.tint).toBeUndefined();
  });

  test("auch per Tastatur: Der Knopf der Werkzeugleiste öffnet die Leiste, die Zeilen lassen sich eintippen", async () => {
    const { calls, code } = await openText();
    fireEvent.click(screen.getByRole("button", { name: "Comment on lines" }));
    const bar = within(screen.getByRole("group", { name: "Selected lines" }));
    fireEvent.change(bar.getByLabelText("From line"), { target: { value: "4" } });
    fireEvent.change(bar.getByLabelText("To line"), { target: { value: "5" } });
    expect(bar.getByRole("button", { name: "Comment on Lines 4–5" })).toBeTruthy();
    expect([4, 5].map((n) => lineOf(code, n).dataset.tint)).toEqual(["selection", "selection"]);
    // Zu große Zahlen reichen bis zur letzten Zeile, ein Ende vor dem Anfang rückt den Anfang nach.
    fireEvent.change(bar.getByLabelText("To line"), { target: { value: "99" } });
    expect((bar.getByLabelText("To line") as HTMLInputElement).value).toBe("8");
    fireEvent.change(bar.getByLabelText("To line"), { target: { value: "2" } });
    expect((bar.getByLabelText("From line") as HTMLInputElement).value).toBe("2");

    fireEvent.submit(screen.getByRole("group", { name: "Selected lines" }));
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    expect(screen.getByText(/\(Line 2\)\./)).toBeTruthy();
    fireEvent.change(editorField(), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() =>
      expect(
        calls.filter((call) => call.route === `POST /assets/${NOTES.id}/comments`),
      ).toHaveLength(1),
    );
    // Eine leere Zeile hat kein Zitat (`quote` darf nicht leer sein).
    expect(
      calls.find((call) => call.route === `POST /assets/${NOTES.id}/comments`)?.body?.anchor,
    ).toEqual({
      kind: "lines",
      from: 2,
    });
  });

  test("Marker stehen in der Zeilenspalte; ein Klick wählt den Thread, der Thread hebt seine Zeilen hervor", async () => {
    const { code, comments } = await openText();
    const marker = within(lineOf(code, 3)).getByRole("button", {
      name: "Lines 3–5: Diese Funktion ist zu lang",
    });
    expect(marker.textContent).toBe("1");
    // Der zweite Thread (erledigt) hat die Nummer 2 und steht an seiner Zeile.
    const done = within(lineOf(code, 7)).getByRole("button", {
      name: "Line 7 (resolved): Hier fehlt ein Typ",
    });
    expect(done.textContent).toContain("2");

    fireEvent.click(marker);
    const item = (await comments.findByText("Diese Funktion ist zu lang")).closest(
      "li",
    ) as HTMLElement;
    await waitFor(() => expect(document.activeElement).toBe(item));
    expect(marker.getAttribute("aria-pressed")).toBe("true");
    expect([3, 4, 5, 6].map((n) => lineOf(code, n).dataset.tint)).toEqual([
      "thread",
      "thread",
      "thread",
      undefined,
    ]);
    // Im Panel steht statt eines Ausschnitts der Anfang des markierten Textes.
    expect(within(item).getByText("Lines 3–5")).toBeTruthy();
    expect(within(item).getByText("func _ready():")).toBeTruthy();
    expect(within(item).queryByRole("img", { hidden: true })).toBeNull();

    // Die Kopfzeile bringt den Fokus zurück zum Marker.
    fireEvent.click(within(item).getByRole("button", { name: "Show Lines 3–5 in the text" }));
    await waitFor(() => expect(document.activeElement).toBe(marker));
  });

  test("Markdown: nur die Quellansicht kennt Zeilen; die gerenderte zeigt keine Marker und verweist darauf", async () => {
    await openText("# Titel\n\nText\n", "notes.md", {}, true);
    expect(document.querySelector(".code-line")).toBeNull();
    expect(screen.queryByRole("button", { name: "Comment on lines" })).toBeNull();
    expect(screen.getByText("Comments on lines are shown in the source view.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Source" }));
    const source = screen.getByRole("region", { name: "Content of notes.md" });
    expect(source.querySelector(".code-line")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Comment on lines" })).toBeTruthy();
    expect(within(lineOf(source, 3)).getByRole("button", { name: /^Lines 3–5:/ })).toBeTruthy();
  });

  test("ein Zahlenfeld der Leiste lässt sich leeren und neu beschreiben; beim Verlassen gilt wieder die Auswahl", async () => {
    const { code } = await openText();
    fireEvent.click(numberOf(code, 3));
    fireEvent.click(numberOf(code, 5), { shiftKey: true });
    const to = screen.getByLabelText("To line") as HTMLInputElement;
    fireEvent.change(to, { target: { value: "" } });
    expect(to.value).toBe("");
    // Solange das Feld leer ist, bleibt die Auswahl; die Leiste nennt sie noch.
    expect(screen.getByRole("button", { name: "Comment on Lines 3–5" })).toBeTruthy();
    fireEvent.change(to, { target: { value: "6" } });
    expect(to.value).toBe("6");
    expect(screen.getByRole("button", { name: "Comment on Lines 3–6" })).toBeTruthy();
    fireEvent.change(to, { target: { value: "" } });
    fireEvent.blur(to);
    expect(to.value).toBe("6");
  });

  test("eine Datei, die der Server nicht als Text kennt (Asset auf „Text“ gestellt), bekommt keine Zeilenkommentare", async () => {
    // `deriveAssetType` entscheidet aus MIME-Typ und Endung; ein Anker der Art `lines` passt sonst nicht (422 `anchor_invalid`).
    const { code } = await openText(SOURCE, "notes.dat");
    expect(code.querySelectorAll(".code-line").length).toBe(8);
    expect(screen.queryByRole("button", { name: "Comment on lines" })).toBeNull();
    fireEvent.click(numberOf(code, 2));
    expect(screen.queryByRole("group", { name: "Selected lines" })).toBeNull();
    expect(within(lineOf(code, 3)).queryByRole("button")).toBeNull();
  });

  test("eingerücktes JSON hat andere Zeilen als die Datei: Dafür gibt es keine Zeilenkommentare", async () => {
    const { code } = await openText('{"a":1,"b":[1,2]}', "data.json", { comments: [] });
    expect(code.querySelectorAll(".code-line").length).toBeGreaterThan(1);
    expect(screen.queryByRole("button", { name: "Comment on lines" })).toBeNull();
    fireEvent.click(numberOf(code, 2));
    expect(screen.queryByRole("group", { name: "Selected lines" })).toBeNull();
    expect(screen.getByText(/comments on lines are not available/)).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Tastaturhilfe
// ---------------------------------------------------------------------------------------------------------------

test("die Tastaturhilfe führt P auf; gilt es nur in der Bildansicht, löst es außerhalb nichts aus", async () => {
  await open();
  // Außerhalb der Bühne gehört P niemandem: Das Werkzeug öffnet sich nicht.
  fireEvent.keyDown(document.body, { key: "p" });
  expect(toolButton().getAttribute("aria-pressed")).toBe("false");

  fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
  const help = within(await screen.findByRole("dialog", { name: "Keyboard shortcuts" }));
  const entry = help.getByText("p").closest("div") as HTMLElement;
  expect(
    within(entry).getByText(
      "In the image view: place a point (arrow keys move, Enter sets it, Esc cancels)",
    ),
  ).toBeTruthy();
  // Die anderen Kürzel der Seite stehen weiter da.
  expect(help.getByText("Write a comment")).toBeTruthy();
});

// ---------------------------------------------------------------------------------------------------------------
// Kandidaten-Einzelbild
// ---------------------------------------------------------------------------------------------------------------

describe("Kandidaten-Einzelbild", () => {
  const SET = hit("space-boys", "Anchor Run", {
    id: "set1",
    kind: "candidate_set",
    currentVersion: 3,
  });
  const CANDIDATES = [1, 2, 3].map((n) => candidate("set1", n, { metadata: SIZE }));
  const ON_FIRST = comment(SET.id, "k1", {
    version: 1,
    body: "Zu dunkel am Rumpf",
    anchor: { kind: "point", x: 0.3, y: 0.4 },
  });

  async function openCandidate(n: number) {
    const calls = fakeServer({
      loggedIn: true,
      projects: [SPACE],
      assets: [SET],
      versions: { set1: CANDIDATES },
      comments: [ON_FIRST],
    });
    renderApp(`/p/space-boys/sets/anchor-run?c=${n}`);
    await screen.findByRole("heading", { name: `Candidate ${n} of 3`, level: 2 });
    const stageElement = await screen.findByRole("application", { name: "Image view: Anchor Run" });
    return { calls, stageElement, stage: within(stageElement) };
  }

  test("Marker und Werkzeug gelten im Einzelbild; die Punkte anderer Kandidaten sind keine Geister (sie sind keine Fassungen)", async () => {
    const { stage } = await openCandidate(2);
    await screen.findByRole("button", { name: "Place a point" });
    expect(stage.queryByRole("button", { name: /^Point/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Points from earlier versions" })).toBeNull();
  });

  test("auf dem Kandidaten selbst steht der Marker, und ein neuer Punkt gehört zu diesem Kandidaten", async () => {
    const first = await openCandidate(1);
    expect(
      await first.stage.findByRole("button", { name: "Point 1: Zu dunkel am Rumpf" }),
    ).toBeTruthy();
    cleanup();

    const { calls, stage, stageElement } = await openCandidate(2);
    fireEvent.click(await screen.findByRole("button", { name: "Place a point" }));
    tap(stageElement, 488, 324);
    await stage.findByRole("img", { name: "New Point 1" });
    await waitFor(() => expect(document.activeElement).toBe(editorField()));
    fireEvent.change(editorField(), { target: { value: "Hier auch" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() =>
      expect(calls.filter((call) => call.route === "POST /assets/set1/comments")).toHaveLength(1),
    );
    expect(calls.find((call) => call.route === "POST /assets/set1/comments")?.body).toEqual({
      body: "Hier auch",
      version: 2,
      anchor: { kind: "point", x: 0.61, y: 0.56 },
    });
    await stage.findByRole("button", { name: "Point 1: Hier auch" });
  });
});

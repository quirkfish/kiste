import type { Candidate } from "@kiste/api";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import i18n from "i18next";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ModelSceneProps } from "@/components/asset-detail/model-scene";
import type { CameraLink } from "@/lib/camera-link";
import type { LoadedModel } from "@/lib/load-model";
import type { KeyControls, ModelStage } from "@/lib/model-view";
import type { SurfaceAnchor } from "@/lib/pins";
import {
  type Call,
  candidate,
  type FakeState,
  fakeServer,
  hit,
  project,
  renderApp,
} from "./test-utils";

// Das Finale mit 3D-Modellen: eine gemeinsame Zeile für Turntable, Drahtgitter und Licht, eine Kamera für alle Karten und
// Punkte am Modell. Ohne WebGL: Die Szene ist ein Stellvertreter, der zeigt, was die Karte ihr übergibt, sich wie die echte
// an der gemeinsamen Kamera anmeldet und eine Bühne anbietet. Die Rechnung der Kamera steht in `model-couple.test.ts`.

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
  /** Die Kopplungen, die eine Szene gesehen hat (neu bei jedem Einschalten von „Couple views“). */
  links: [] as CameraLink[],
  /** Wessen Startansicht „Reset camera“ hergestellt hat (die Adresse des Modells). */
  reset: vi.fn(),
  loadModel: vi.fn(),
  disposeModel: vi.fn(),
}));
vi.mock("@/components/asset-detail/model-scene", () => ({
  ModelScene: ({
    model,
    wireframe,
    turntable,
    lighting,
    controls,
    stage,
    coupling,
    onDrawn,
    onFrame,
  }: ModelSceneProps) => {
    const id = (model as unknown as { id: string }).id;
    const { link, token } = coupling ?? {};
    (controls as { current: KeyControls | null }).current = fake.controls;
    (stage as { current: ModelStage | null }).current = fake.stage;
    useEffect(() => {
      onDrawn();
      onFrame();
    }, [onDrawn, onFrame]);
    useEffect(() => {
      if (!link || !token) return;
      if (!fake.links.includes(link)) fake.links.push(link);
      return link.join(
        token,
        () => {},
        () => fake.reset(id),
      );
    }, [link, token, id]);
    return (
      <div
        data-testid="scene"
        data-model={id}
        data-wireframe={wireframe}
        data-turntable={turntable}
        data-lighting={lighting}
        data-coupled={link !== undefined}
      />
    );
  },
}));
vi.mock("@/lib/load-model", () => ({
  loadModel: fake.loadModel,
  disposeModel: fake.disposeModel,
}));

const SPACE = project("space-boys", { name: "Space Boys" });
const SET = hit("space-boys", "Schiff, Lauf 2", {
  id: "set1",
  kind: "candidate_set",
  currentVersion: 12,
});
const SET_PATH = "/p/space-boys/sets/schiff-lauf-2";
const FINALE = `${SET_PATH}/finale?c=3,7,11`;
const PROMOTE = "POST /candidate-sets/set1/promote";
const NEW_COMMENTS = "POST /assets/a-space-boys-schiff/comments";

/** 12 Kandidaten mit glTF als Hauptdatei; die Favoriten sind 3, 7 und 11. */
const candidates = (): Candidate[] =>
  Array.from({ length: 12 }, (_, i) =>
    candidate("set1", i + 1, {
      mark: [3, 7, 11].includes(i + 1) ? "favorite" : "none",
      provenance: { seed: 1000 + i + 1 },
      files: [
        {
          path: `ship-${i + 1}.glb`,
          sha256: String(i + 1).padStart(64, "0"),
          role: "main",
          size: 896,
          mime: "model/gltf-binary",
        },
      ],
    }),
  );

/** Was ein Klick auf das Modell ergäbe: eine Stelle auf der +X-Seite. */
const HIT: SurfaceAnchor = {
  kind: "surface",
  position: [1, 0.5, 0.25],
  normal: [0, 0, 1],
  node: "Hull_Aft",
  camera: { position: [3, 2, 4], target: [0, 0, 0], fov: 45 },
};

beforeEach(() => {
  // Der Rahmen jeder Bühne hat in jsdom keine Größe; hier misst er 800 × 600.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  fake.links.length = 0;
  fake.loadModel.mockImplementation(
    async ({ url }: { url: string }) =>
      ({ id: url, hidden: { roots: [] } }) as unknown as LoadedModel,
  );
  // Ein Punkt (x | y | z) steht bei (400 + 100 x | 300 − 100 y) auf der Bühne.
  fake.stage.project.mockImplementation(([x = 0, y = 0]: number[]) => ({
    x: 400 + x * 100,
    y: 300 - y * 100,
    inView: true,
  }));
  fake.stage.occluded.mockReturnValue(false);
  fake.stage.cast.mockReturnValue(HIT);
});
afterEach(async () => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  await i18n.changeLanguage("en");
});

/** Öffnet das Finale und wartet auf die Szenen der Karten (`scenes`: alle drei, wenn sie alle ein Modell haben). */
async function open(extra: Partial<FakeState> = {}, scenes = 3) {
  const calls = fakeServer({
    loggedIn: true,
    projects: [SPACE],
    assets: [SET],
    versions: { set1: candidates() },
    ...extra,
  });
  const router = renderApp(FINALE);
  await screen.findByRole("heading", { name: "Finale", level: 1 });
  await waitFor(() => expect(screen.queryAllByTestId("scene")).toHaveLength(scenes));
  return { calls, router };
}

const scenes = () => screen.getAllByTestId("scene");
const each = (attribute: string) => scenes().map((scene) => scene.getAttribute(attribute));
const card = (n: number) => within(screen.getByRole("article", { name: `Candidate ${n}` }));
const stageOf = (n: number) => screen.getByRole("application", { name: `3D view: Candidate ${n}` });
const decision = () => within(screen.getByRole("complementary", { name: "Decision" }));
const keyDown = (target: Element, init: KeyboardEventInit) =>
  fireEvent.keyDown(target, { bubbles: true, cancelable: true, ...init });
const key = (name: string) => keyDown(document.body, { key: name });
const calls = (all: Call[], route: string) => all.filter((c) => c.route === route);
const button = (name: string) => screen.getByRole("button", { name });

/** Setzt einen Punkt in der Mitte der Bühne des Besten `n` (`P`, dann Enter) und schreibt seinen Text. */
async function setPoint(n: number, text: string) {
  key("p");
  keyDown(stageOf(n), { key: "Enter" });
  const field = await screen.findByRole("combobox", { name: /^Text of point/ });
  fireEvent.change(field, { target: { value: text } });
  fireEvent.click(button("Add point"));
  await screen.findByText(text);
}

// Der erste Test der Datei lädt die Routen-Chunks und den Viewer kalt; auf dem NAS-Runner braucht er dafür mehrere Sekunden.
test("Modelle stehen in Karten ohne eigene Werkzeugleiste; ihre Bühne trägt den Namen des Kandidaten", async () => {
  await open();
  expect(scenes()).toHaveLength(3);
  for (const n of [3, 7, 11]) expect(stageOf(n)).toBeTruthy();
  // Die Werkzeuge gibt es einmal, in der gemeinsamen Zeile, nicht je Karte.
  for (const name of ["Reset camera", "Wireframe", "Turntable (rotate automatically)", "Studio"]) {
    expect(screen.getAllByRole("button", { name })).toHaveLength(1);
  }
}, 30_000);

test("Turntable, Drahtgitter und Licht gelten für alle Karten; der Turntable läuft zu Beginn", async () => {
  await open();
  expect(each("data-turntable")).toEqual(["true", "true", "true"]);
  expect(each("data-wireframe")).toEqual(["false", "false", "false"]);
  expect(each("data-lighting")).toEqual(["studio", "studio", "studio"]);

  fireEvent.click(button("Wireframe"));
  expect(each("data-wireframe")).toEqual(["true", "true", "true"]);
  expect(button("Wireframe").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(button("Outdoor"));
  expect(each("data-lighting")).toEqual(["outdoor", "outdoor", "outdoor"]);
  expect(button("Outdoor").getAttribute("aria-pressed")).toBe("true");
  expect(button("Studio").getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(button("Turntable (rotate automatically)"));
  expect(each("data-turntable")).toEqual(["false", "false", "false"]);
});

test("alle Karten teilen eine Kamera: eine Kopplung für alle; „Couple views“ aus gibt jeder ihre eigene, an gibt eine neue", async () => {
  await open();
  expect(each("data-coupled")).toEqual(["true", "true", "true"]);
  expect(fake.links).toHaveLength(1);
  const coupling = screen.getByRole("checkbox", { name: "Couple views" });
  expect((coupling as HTMLInputElement).checked).toBe(true);

  fireEvent.click(coupling);
  expect(each("data-coupled")).toEqual(["false", "false", "false"]);
  // Ohne Kopplung gibt es nichts zurückzusetzen: Die Taste ist gesperrt, bleibt aber im Fokus.
  expect(button("Reset camera").getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(coupling);
  expect(each("data-coupled")).toEqual(["true", "true", "true"]);
  // Eine neue Kopplung: Was vor dem Entkoppeln galt, springt nicht zurück.
  expect(fake.links).toHaveLength(2);
  expect(fake.links[1]).not.toBe(fake.links[0]);
  expect(button("Reset camera").getAttribute("aria-disabled")).toBeNull();
});

test("„Reset camera“ stellt die Startansicht der aktiven Karte her; die anderen folgen ihr über die Kopplung", async () => {
  await open();
  fireEvent.click(button("Reset camera"));
  expect(fake.reset).toHaveBeenCalledTimes(1);
  // Die erste Karte (#3) ist aktiv.
  expect(fake.reset.mock.calls[0]?.[0]).toBe(scenes()[0]?.getAttribute("data-model"));
});

test("die Karte des Besten hält die Kamera, solange ein Punkt gesetzt wird: der Turntable aller ruht", async () => {
  await open();
  fireEvent.click(card(7).getByRole("radio", { name: "Best" }));
  const [link] = fake.links as [CameraLink];
  expect(link.held).toBe(false);
  key("p");
  await waitFor(() => expect(link.held).toBe(true));
  // Esc auf der Bühne bricht das Werkzeug ab: Der Turntable läuft wieder.
  keyDown(stageOf(7), { key: "Escape" });
  await waitFor(() => expect(link.held).toBe(false));
});

test("Punkt am Modell: P setzt ihn am Besten (Bühne, Marker und Liste), und nur dessen Karte hat das Werkzeug", async () => {
  await open();
  fireEvent.click(card(7).getByRole("radio", { name: "Best" }));
  expect(screen.getByRole("button", { name: "Set point" })).toBeTruthy();
  await setPoint(7, "Heck breiter");

  // Der Marker steht in der Bühne des Besten, an der Stelle des Treffers (x 1, y 0,5): bei (500 | 250).
  const marker = within(stageOf(7)).getByRole("button", { name: "Point 1: Heck breiter" });
  expect((marker.parentElement as HTMLElement).style.transform).toBe("translate(500px, 250px)");
  expect(within(stageOf(3)).queryByRole("button", { name: /^Point 1/ })).toBeNull();
  // Die Liste nennt den Ort in Meter und Knoten wie bei einem Kommentar.
  expect(screen.getByText("Hull_Aft · x 1.00 y 0.50 z 0.25 m")).toBeTruthy();
});

test("Übernehmen & verbessern: Der Punkt am Modell geht als Kommentar mit Anker `surface` an die neue Version, nach der Übernahme", async () => {
  const { calls: all, router } = await open();
  fireEvent.click(card(7).getByRole("radio", { name: "Best" }));
  await setPoint(7, "Heck breiter");
  key("2");
  fireEvent.click(await decision().findByRole("button", { name: /Promote & send 1 point/ }));
  // Kein anderes Set wartet: Es geht in den Eingang, der Hinweis führt zum Asset.
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(screen.getByRole("link", { name: "Open asset" }).getAttribute("href")).toBe(
    "/p/space-boys/a/schiff",
  );
  const order = all
    .filter((c) => c.route === PROMOTE || c.route === NEW_COMMENTS)
    .map((c) => (c.route === PROMOTE ? "promote" : `comment: ${c.body?.body}`));
  expect(order).toEqual(["promote", "comment: Heck breiter"]);
  expect(calls(all, NEW_COMMENTS)[0]?.body).toEqual({
    body: "Heck breiter",
    version: 1,
    anchor: HIT,
  });
}, 30_000);

test("ein Modell ohne glTF und ohne Vorschau `preview-glb` zeigt sein Thumbnail statt der Dateiinfo; die anderen Karten bleiben 3D", async () => {
  const all = candidates();
  // #7 kommt aus Blender: eine `.blend` als Hauptdatei, ohne 3D-Vorschau, aber mit Thumbnail.
  all[6] = candidate("set1", 7, {
    mark: "favorite",
    thumbnailSha256: "7".repeat(64),
    files: [
      {
        path: "ship.blend",
        sha256: "b".repeat(64),
        role: "main",
        size: 9000,
        mime: "application/x-blender",
      },
    ],
  });
  await open({ versions: { set1: all } }, 2);
  const thumbnail = within(screen.getByRole("article", { name: "Candidate 7" })).getByRole("img", {
    name: "Candidate 7",
  });
  expect(thumbnail.getAttribute("src")).toContain("7".repeat(64));
  // Keine Dateiinfo mit Download und keine Bühne in dieser Karte; die anderen beiden haben ihre.
  expect(screen.queryByRole("application", { name: "3D view: Candidate 7" })).toBeNull();
  expect(screen.getAllByRole("application")).toHaveLength(2);
});

test("auch auf Deutsch: die Zeile und der Name der Bühne", async () => {
  await open();
  await i18n.changeLanguage("de");
  expect(await screen.findByRole("button", { name: "Kamera zurücksetzen" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Drahtgitter" })).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "Ansichten koppeln" })).toBeTruthy();
  expect(screen.getByRole("application", { name: "3D-Ansicht: Kandidat 7" })).toBeTruthy();
});

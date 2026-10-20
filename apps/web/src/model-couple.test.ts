// Die gekoppelte Kamera im Finale (F-26): Testszene mit drei Szenen, je eine Kamera mit echten OrbitControls (three-stdlib,
// wie die App sie nimmt), alle teilen eine Kopplung. Echtes three.js, aber ohne WebGL: Die Kameras sind reine Rechnung.
import { createRequire } from "node:module";
import { join } from "node:path";
import { PerspectiveCamera, Vector3 } from "three";
import { describe, expect, test } from "vitest";
import { type CameraLink, createCameraLink, newSeat } from "@/lib/camera-link";
import { coupleCamera, type Inertial, vec3 } from "@/lib/model-anchor";
import { FOV } from "@/lib/model-view";

// Die Steuerung der App sind die OrbitControls von three-stdlib, die drei-drei mitbringt (keine eigene Abhängigkeit).
const resolveFromDrei = createRequire(join(import.meta.dirname, "x.js"));
const stdlib: string = createRequire(resolveFromDrei.resolve("@react-three/drei")).resolve(
  "three-stdlib",
);
const { OrbitControls } = (await import(/* @vite-ignore */ stdlib)) as {
  OrbitControls: new (
    camera: PerspectiveCamera,
    element: HTMLElement,
  ) => Inertial & {
    minDistance: number;
    maxDistance: number;
    dollyIn(scale: number): void;
    dollyOut(scale: number): void;
    saveState(): void;
    reset(): void;
    addEventListener(type: "start", listener: () => void): void;
    dispatchEvent(event: { type: "start" }): void;
  };
};

type Scene = ReturnType<typeof scene>;

/**
 * Eine Szene: Kamera und Steuerung auf ihrer Startansicht (verschieden weit weg, mit eigenen Grenzen), an der Kopplung
 * angemeldet. Wie die Szene der App macht, wer sie anfasst (`start` der Steuerung: Zeiger, Mausrad), sie zur aktiven.
 */
function scene(
  link: CameraLink,
  token: string,
  distance: number,
  { min = 0.5, max = 50, damping = false } = {},
) {
  const camera = new PerspectiveCamera(FOV, 1.5, 0.01, 1000);
  camera.position.set(distance * 0.6, distance * 0.45, distance);
  const element = document.createElement("div");
  const orbit = new OrbitControls(camera, element);
  orbit.minDistance = min;
  orbit.maxDistance = max;
  orbit.enableDamping = damping;
  orbit.target.set(0, 0, 0);
  orbit.update();
  orbit.addEventListener("start", () => link.activate(token));
  link.join(token, () => {});
  return { token, camera, orbit, element, seat: newSeat() };
}

/**
 * Ein Bild: In der Reihenfolge der Anmeldung (wie die Zeichenschleifen der Szenen) rechnet erst die Steuerung (drei drei: jedes
 * Bild, mit Nachlauf), dann gleicht sich die Szene mit den anderen ab.
 */
function frame(link: CameraLink, scenes: Scene[]) {
  for (const s of scenes) {
    s.orbit.update();
    coupleCamera(link, s.token, s.seat, s.camera, s.orbit);
  }
}
/** Jemand fasst die Szene an (Zeiger gedrückt, Mausrad, Taste): Die Steuerung meldet `start`. */
const touch = (s: Scene) => s.orbit.dispatchEvent({ type: "start" });
const look = (s: Scene) => ({ position: vec3(s.camera.position), target: vec3(s.orbit.target) });
const distance = (s: Scene) => s.camera.position.distanceTo(s.orbit.target);
const close = (a: readonly number[], b: readonly number[]) => {
  for (const [i, value] of a.entries()) expect(value).toBeCloseTo(b[i] as number, 6);
};
/** Zwei Ansichten sind bis auf die Rundung der Steuerung (sie rechnet jedes Bild neu) gleich. */
const sameLook = (a: ReturnType<typeof look>, b: ReturnType<typeof look>) => {
  close(a.position, b.position);
  close(a.target, b.target);
};
/** Alle Szenen zeigen dieselbe Ansicht. */
const allEqual = (scenes: Scene[]) => {
  const [first, ...rest] = scenes.map(look);
  for (const other of rest) sameLook(other, first as ReturnType<typeof look>);
};

describe("gekoppelte Kamera: Testszene mit drei Szenen", () => {
  test("ohne Bewegung behält jede Szene ihre Startansicht", () => {
    const link = createCameraLink();
    const scenes = [scene(link, "a", 4), scene(link, "b", 6), scene(link, "c", 3)];
    const starts = scenes.map(look);
    frame(link, scenes);
    frame(link, scenes);
    for (const [i, s] of scenes.entries()) sameLook(look(s), starts[i] as ReturnType<typeof look>);
    expect(link.version).toBe(0);
  });

  test("nach Drehen und Zoomen in einer Szene ist die Kamera in allen gleich", () => {
    const link = createCameraLink();
    const scenes = [scene(link, "a", 4), scene(link, "b", 4), scene(link, "c", 4)];
    const [a, , c] = scenes as [Scene, Scene, Scene];
    frame(link, scenes);

    // Drehen und Zoomen in A, so wie es die Steuerung bei Maus und Rad tut.
    touch(a);
    a.orbit.setAzimuthalAngle(a.orbit.getAzimuthalAngle() + 0.7);
    a.orbit.setPolarAngle(a.orbit.getPolarAngle() - 0.2);
    a.orbit.dollyIn(0.5);
    frame(link, scenes);
    frame(link, scenes); // die Veröffentlichung von A erreicht B und C im nächsten Bild, falls sie früher dran waren
    allEqual(scenes);

    // Dann dreht jemand C und zoomt heraus: A und B folgen.
    touch(c);
    c.orbit.setAzimuthalAngle(c.orbit.getAzimuthalAngle() - 1.9);
    c.orbit.dollyOut(0.6);
    frame(link, scenes);
    frame(link, scenes);
    allEqual(scenes);
    // Danach ist Ruhe: weitere Bilder ändern nichts und veröffentlichen nichts.
    const version = link.version;
    const before = scenes.map(look);
    frame(link, scenes);
    for (const [i, s] of scenes.entries()) sameLook(look(s), before[i] as ReturnType<typeof look>);
    expect(link.version).toBe(version);
  });

  test("auch Verschieben (das Ziel) und das Zurücksetzen gelten für alle", () => {
    const link = createCameraLink();
    const scenes = [scene(link, "a", 4), scene(link, "b", 4)];
    const [a, b] = scenes as [Scene, Scene];
    a.orbit.saveState();
    b.orbit.saveState();
    frame(link, scenes);
    a.orbit.target.add(new Vector3(0.3, 0.2, 0));
    a.camera.position.add(new Vector3(0.3, 0.2, 0));
    frame(link, scenes);
    allEqual(scenes);
    close(vec3(b.orbit.target), [0.3, 0.2, 0]);

    a.orbit.reset();
    frame(link, scenes);
    allEqual(scenes);
    close(vec3(b.orbit.target), [0, 0, 0]);
  });

  test("hält eine Szene engere Grenzen ein, gilt, was sie zeigt: Es gibt kein Hin und Her, und die anderen bleiben, wo sie sind", () => {
    const link = createCameraLink();
    const wide = scene(link, "wide", 4, { min: 0.5, max: 50 });
    const narrow = scene(link, "narrow", 4, { min: 0.5, max: 8 });
    const scenes = [wide, narrow];
    frame(link, scenes);

    // Weit hinauszoomen: Die weite Szene kommt auf 50 m, die enge höchstens auf 8.
    wide.orbit.dollyOut(0.1);
    frame(link, scenes);
    expect(distance(wide)).toBeGreaterThan(8);
    expect(distance(narrow)).toBeCloseTo(8, 6);
    // Weitere Bilder ändern nichts: Die enge Szene veröffentlicht ihre Grenze nicht als eigene Bewegung.
    const version = link.version;
    const [w, n] = [look(wide), look(narrow)];
    for (let i = 0; i < 5; i++) frame(link, scenes);
    expect(link.version).toBe(version);
    sameLook(look(wide), w);
    sameLook(look(narrow), n);
  });

  test("eine Szene, die erst später ins Bild kommt (ihr Modell lud später), übernimmt die gemeinsame Ansicht gleich", () => {
    const link = createCameraLink();
    const a = scene(link, "a", 4);
    frame(link, [a]);
    a.orbit.setAzimuthalAngle(a.orbit.getAzimuthalAngle() + 1);
    frame(link, [a]);
    const late = scene(link, "late", 7);
    frame(link, [a, late]);
    allEqual([a, late]);
  });

  test("Mausrad in einer Szene, während eine andere noch nachläuft (Dämpfung): Die Bewegung geht nicht verloren", () => {
    const link = createCameraLink();
    // Wie in der App: Die Steuerungen dämpfen (laufen nach dem Wischen aus), und die erste Szene (A) ist aktiv.
    const scenes = ["a", "b", "c"].map((token) => scene(link, token, 4, { damping: true }));
    const [a, , c] = scenes as [Scene, Scene, Scene];
    frame(link, scenes);
    // A dreht und läuft aus: Mit jedem Bild eine kleine Bewegung, die B und C übernehmen.
    a.orbit.setAzimuthalAngle(a.orbit.getAzimuthalAngle() + 1);
    for (let i = 0; i < 3; i++) frame(link, scenes);
    const before = distance(c);

    // Jemand zoomt mit dem Mausrad in C: ein echtes Ereignis, das die Steuerung zu `start` und zum Zoomen bringt.
    c.element.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, cancelable: true }));
    for (let i = 0; i < 10; i++) frame(link, scenes);

    // Alle sind näher herangekommen (das Rad zoomt um 5 %); der Nachlauf von A hat es nicht überschrieben.
    for (const s of scenes) expect(distance(s)).toBeLessThan(before * 0.97);
    // C ist jetzt aktiv: Es gilt seine Ansicht.
    expect(link.isActive("c")).toBe(true);
  });
});

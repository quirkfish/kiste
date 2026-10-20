// Verortete Kommentare am 3D-Modell (F-53, ADR 0013): vom Klick auf die Oberfläche zum Anker `surface` und zurück zur
// gespeicherten Kamera. Echtes three.js, aber ohne WebGL: Strahl, Projektion und Kamera sind reine Rechnung.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { AnchorSchema, checkAnchorTarget } from "@kiste/core/anchors";
import {
  BoxGeometry,
  BufferGeometry,
  DoubleSide,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  PerspectiveCamera,
  Points,
  PointsMaterial,
  Vector3,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { describe, expect, test } from "vitest";
import {
  castAnchor,
  type Inertial,
  isOccluded,
  projectPoint,
  type SceneView,
  startFlight,
  stepFlight,
  stopInertia,
} from "@/lib/model-anchor";
import { flightAt, type Look, poseAt, type Vec3 } from "@/lib/model-view";

// Die Steuerung der App sind die OrbitControls von three-stdlib, die drei-drei mitbringt (keine eigene Abhängigkeit): Der Test
// nimmt dieselbe Klasse, nicht die gleichnamige aus three/addons, der etwa `setAzimuthalAngle` fehlt.
const resolveFromDrei = createRequire(join(import.meta.dirname, "x.js"));
const stdlib: string = createRequire(resolveFromDrei.resolve("@react-three/drei")).resolve(
  "three-stdlib",
);
const { OrbitControls } = (await import(/* @vite-ignore */ stdlib)) as {
  OrbitControls: new (
    camera: PerspectiveCamera,
    element: HTMLElement,
  ) => Inertial & { minDistance: number };
};

// Unter jsdom ist `import.meta.url` keine file:-Adresse; der Pfad geht deshalb über das Verzeichnis.
const BOX_GLB = readFileSync(
  join(import.meta.dirname, "../../../packages/core/test/fixtures/box.glb"),
);

const SIZE = { width: 200, height: 100 };
const CENTER = { x: 100, y: 50 };

/** Ein Würfel von 1 m um den Ursprung, so benannt, wie GLTFLoader einen Knoten benennt (`name` und `userData.name`). */
function cube(name = "Hull_Aft", side?: typeof DoubleSide) {
  const material = new MeshBasicMaterial();
  if (side !== undefined) material.side = side;
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), material);
  mesh.name = name;
  mesh.userData.name = name;
  return mesh;
}

/** Ein Modell aus den Objekten, gesehen von `from` auf `to` (45° senkrecht, 200 × 100 Pixel). */
function look(model: Object3D, from: Vec3, to: Vec3 = [0, 0, 0]): SceneView {
  const camera = new PerspectiveCamera(45, SIZE.width / SIZE.height, 0.1, 100);
  camera.position.set(...from);
  camera.lookAt(...to);
  camera.updateMatrixWorld();
  model.updateMatrixWorld(true);
  return { model, camera, target: to, size: SIZE };
}
const modelOf = (...objects: Object3D[]) => new Group().add(...objects);

describe("castAnchor: ein Strahl durch einen Punkt der Leinwand", () => {
  test("auf einen Würfel: Position und Normale liegen auf der Fläche, dazu der Name des Objekts und die Kamera", () => {
    const view = look(modelOf(cube()), [0, 0, 5]);
    expect(castAnchor(view, CENTER)).toEqual({
      kind: "surface",
      position: [0, 0, 0.5],
      normal: [0, 0, 1],
      node: "Hull_Aft",
      camera: { position: [0, 0, 5], target: [0, 0, 0], fov: 45 },
    });
  });

  test("die Oberseite hat eine Normale nach oben; die Stelle liegt dort, wo der Strahl sie trifft", () => {
    const view = look(modelOf(cube()), [2, 5, 2.5]);
    const anchor = castAnchor(view, CENTER);
    expect(anchor?.normal).toEqual([0, 1, 0]);
    expect(anchor?.position).toEqual([0.2, 0.5, 0.25]);
    // Dieselbe Stelle liegt auf der Leinwand wieder dort, wo geklickt wurde.
    const back = projectPoint(view, anchor?.position as Vec3);
    expect(back.x).toBeCloseTo(CENTER.x, 1);
    expect(back.y).toBeCloseTo(CENTER.y, 1);
  });

  test("neben dem Modell gibt es keinen Anker", () => {
    expect(castAnchor(look(modelOf(cube()), [0, 0, 5]), { x: 10, y: 50 })).toBeUndefined();
  });

  test("unsichtbare Objekte fangen den Strahl nicht ab", () => {
    const front = cube("Shell");
    front.visible = false;
    front.scale.setScalar(2);
    const view = look(modelOf(front, cube("Hull_Aft")), [0, 0, 5]);
    expect(castAnchor(view, CENTER)?.node).toBe("Hull_Aft");
  });

  test("Linien und Punkte im Modell fangen den Strahl nicht ab: Ein Anker sitzt auf einer Fläche (three.js lässt Linien in einem Meter Abstand treffen)", () => {
    const line = new LineSegments(
      new BufferGeometry().setFromPoints([new Vector3(-1, 0.2, 1), new Vector3(1, 0.2, 1)]),
      new LineBasicMaterial(),
    );
    const points = new Points(
      new BufferGeometry().setFromPoints([new Vector3(0, 0, 2)]),
      new PointsMaterial(),
    );
    line.userData.name = "Helper";
    points.userData.name = "Dots";
    const view = look(modelOf(line, points, cube()), [0, 0, 5]);
    expect(castAnchor(view, CENTER)?.node).toBe("Hull_Aft");
    // Auch verdecken sie nichts.
    expect(isOccluded(view, [0, 0, 0.5], 0.01)).toBe(false);
  });

  test("von innen auf eine zweiseitige Fläche: Die Normale zeigt zur Kamera, nicht aus dem Modell hinaus", () => {
    const view = look(modelOf(cube("Hull_Aft", DoubleSide)), [0, 0, 0], [0, 0, 1]);
    const anchor = castAnchor(view, CENTER);
    expect(anchor?.position).toEqual([0, 0, 0.5]);
    expect(anchor?.normal).toEqual([0, 0, -1]);
  });

  test("der Name ist der des glTF-Knotens (mit Leerzeichen), nicht der von three.js bereinigte; ohne Knotennamen gibt es keinen", () => {
    const named = cube("Hull_Aft");
    named.userData.name = "Hull Aft";
    expect(castAnchor(look(modelOf(named), [0, 0, 5]), CENTER)?.node).toBe("Hull Aft");

    // Den Namen eines Meshes ohne benannten Knoten denkt sich GLTFLoader aus (`mesh_0`, bereinigt, mit Nummer): Er steht nicht in der Datei.
    const plain = cube("mesh_0");
    plain.userData = {};
    expect(castAnchor(look(modelOf(plain), [0, 0, 5]), CENTER)).not.toHaveProperty("node");
  });

  test("ein Mesh in einem benannten Knoten (mehrere Primitive) trägt den Namen des Knotens, nicht den des Meshes", () => {
    const node = new Group();
    node.userData.name = "Hull_Aft";
    const mesh = cube("Hull_Aft.001");
    mesh.userData = {};
    node.add(mesh);
    expect(castAnchor(look(modelOf(node), [0, 0, 5]), CENTER)?.node).toBe("Hull_Aft");
  });

  test("Zahlen sind auf fünf Stellen gerundet (Zehntelmillimeter), und es gibt kein −0", () => {
    const view = look(modelOf(cube()), [0.123456789, 0, 5], [0.123456789, 0, 0]);
    const anchor = castAnchor(view, CENTER);
    expect(anchor?.camera.position).toEqual([0.12346, 0, 5]);
    expect(anchor?.position[0]).toBe(0.12346);
    expect(Object.is(anchor?.position[1], 0)).toBe(true);
  });
});

describe("castAnchor an einem echten glTF", () => {
  const parse = (data: ArrayBuffer | string) => new GLTFLoader().parseAsync(data, "");
  // Eine Kopie: Der Buffer von `readFileSync` ist unter jsdom ein `ArrayBuffer` einer anderen Realm, den der Loader nicht erkennt.
  const box = async () => (await parse(new Uint8Array(BOX_GLB).buffer)).scene;

  test("box.glb: Die Stelle liegt auf der Oberfläche des Quaders (2 m × 1 m × 0,5 m), der Knoten heißt Rumpf", async () => {
    const view = look(await box(), [3, 2, 4]);
    const anchor = castAnchor(view, CENTER);
    expect(anchor?.node).toBe("Rumpf");
    const [x = 0, y = 0, z = 0] = anchor?.position ?? [];
    expect(Math.max(Math.abs(x) / 1, Math.abs(y) / 0.5, Math.abs(z) / 0.25)).toBeCloseTo(1, 4);
  });

  /** `box.glb` als .gltf-Text mit eingebettetem Buffer; `edit` ändert das JSON (Knoten, Meshes, Szene). */
  type Gltf = {
    scenes: { nodes: number[] }[];
    nodes: { name?: string; mesh?: number; children?: number[] }[];
    meshes: { primitives: unknown[] }[];
    buffers: { byteLength: number; uri?: string }[];
  };
  function boxGltf(edit: (gltf: Gltf) => void) {
    const jsonLength = BOX_GLB.readUInt32LE(12);
    const gltf: Gltf = JSON.parse(BOX_GLB.subarray(20, 20 + jsonLength).toString("utf8"));
    const length = gltf.buffers[0]?.byteLength ?? 0;
    const bin = BOX_GLB.subarray(20 + jsonLength + 8, 20 + jsonLength + 8 + length);
    gltf.buffers = [
      {
        byteLength: bin.length,
        uri: `data:application/octet-stream;base64,${bin.toString("base64")}`,
      },
    ];
    edit(gltf);
    return JSON.stringify(gltf);
  }
  const nodeAt = async (edit: (gltf: Gltf) => void) =>
    castAnchor(look((await parse(boxGltf(edit))).scene, [3, 2, 4]), CENTER);

  test("ein Knotenname mit Leerzeichen bleibt, wie er in der Datei steht, obwohl three.js ihn zu Hull_Aft macht", async () => {
    const scene = (
      await parse(
        boxGltf((gltf) => {
          if (gltf.nodes[0]) gltf.nodes[0].name = "Hull Aft";
        }),
      )
    ).scene;
    expect(scene.getObjectByProperty("type", "Mesh")?.name).toBe("Hull_Aft");
    expect(castAnchor(look(scene, [3, 2, 4]), CENTER)?.node).toBe("Hull Aft");
  });

  test("ein Knoten mit mehreren Primitiven (der Loader macht daraus eine Gruppe mit Meshes) heißt, wie der Knoten heißt", async () => {
    const anchor = await nodeAt((gltf) => {
      const primitive = gltf.meshes[0]?.primitives[0];
      gltf.meshes[0]?.primitives.push(structuredClone(primitive));
      if (gltf.nodes[0]) gltf.nodes[0].name = "Hull Aft";
    });
    expect(anchor?.node).toBe("Hull Aft");
  });

  test("ohne Knotennamen gibt es keinen Namen, auch wenn das Mesh einen hat (Rumpf)", async () => {
    const anchor = await nodeAt((gltf) => {
      if (gltf.nodes[0]) gltf.nodes[0].name = undefined;
    });
    expect(anchor).toBeDefined();
    expect(anchor).not.toHaveProperty("node");
  });

  test("ein unbenannter Knoten unter einem benannten Vorfahren erbt dessen Namen nicht", async () => {
    const anchor = await nodeAt((gltf) => {
      gltf.nodes = [{ name: "Rig", children: [1] }, { mesh: 0 }];
      if (gltf.scenes[0]) gltf.scenes[0].nodes = [0];
    });
    expect(anchor).toBeDefined();
    expect(anchor).not.toHaveProperty("node");
  });
});

describe("der Anker gegenüber dem Schema des Servers (@kiste/core/anchors)", () => {
  const anchor = castAnchor(look(modelOf(cube()), [0, 0, 5]), CENTER);
  const glb = {
    main: { path: "hull.glb", mime: "model/gltf-binary" },
    renditions: [{ kind: "preview-glb", mime: "model/gltf-binary" }],
  };
  const blend = { ...glb, main: { path: "ship.blend", mime: "application/x-blender" } };

  test("besteht die Prüfung des Servers: Form, Werte und Dateityp (glTF direkt)", () => {
    expect(AnchorSchema.safeParse(anchor).success).toBe(true);
    expect(() => checkAnchorTarget(AnchorSchema.parse(anchor), glb)).not.toThrow();
    // Gegenprobe: Die Prüfung ist nicht leer.
    expect(AnchorSchema.safeParse({ ...anchor, position: [1, 2] }).success).toBe(false);
  });

  test("bei einer .blend mit `on: preview-glb` ebenfalls", () => {
    const onPreview = AnchorSchema.parse({ ...anchor, on: "preview-glb" });
    expect(() => checkAnchorTarget(onPreview, blend)).not.toThrow();
    expect(() => checkAnchorTarget(onPreview, glb)).not.toThrow();
  });
});

describe("projectPoint und isOccluded: Wo steht ein Marker, und verdeckt ihn das Modell?", () => {
  const view = look(modelOf(cube()), [0, 0, 5]);

  test("die Mitte des Modells liegt in der Mitte der Leinwand; seitlich versetzt wandert der Punkt mit", () => {
    const middle = projectPoint(view, [0, 0, 0]);
    expect(middle.x).toBeCloseTo(100, 5);
    expect(middle.y).toBeCloseTo(50, 5);
    expect(middle.inView).toBe(true);
    const right = projectPoint(view, [0.5, 0, 0.5]);
    expect(right.x).toBeGreaterThan(100);
    expect(right.y).toBeCloseTo(50, 5);
    expect(projectPoint(view, [0, 0.5, 0.5]).y).toBeLessThan(50);
  });

  test("hinter der Kamera und weit außerhalb der Leinwand ist ein Punkt nicht im Bild; knapp außerhalb zählt noch (der Marker ragt hinein)", () => {
    expect(projectPoint(view, [0, 0, 10]).inView).toBe(false);
    expect(projectPoint(view, [50, 0, 0]).inView).toBe(false);
    // In der Ebene z = 0 ist die Leinwand 2 · tan(22,5°) · 5 · 2 m breit; `xAt` ist die Stelle über dem Pixel `px`.
    const xAt = (px: number) => ((px - 100) / 100) * Math.tan(Math.PI / 8) * 5 * 2;
    expect(projectPoint(view, [xAt(SIZE.width + 10), 0, 0]).inView).toBe(true);
    expect(projectPoint(view, [xAt(SIZE.width + 30), 0, 0]).inView).toBe(false);
  });

  test("die Rückseite ist verdeckt, die Vorderseite und ein Punkt neben dem Würfel sind es nicht", () => {
    const tolerance = 0.01;
    expect(isOccluded(view, [0, 0, -0.5], tolerance)).toBe(true);
    expect(isOccluded(view, [0, 0, 0.5], tolerance)).toBe(false);
    expect(isOccluded(view, [0.3, 0.2, 0.5], tolerance)).toBe(false);
    expect(isOccluded(view, [1.2, 0, 0], tolerance)).toBe(false);
  });

  test("auch ein Teil vor einem anderen verdeckt; ein unsichtbares nicht", () => {
    const cabin = cube("Cabin");
    cabin.scale.setScalar(0.4);
    cabin.position.set(0, 0, 1);
    const both = look(modelOf(cube(), cabin), [0, 0, 5]);
    expect(isOccluded(both, [0, 0, 0.5], 0.01)).toBe(true);
    cabin.visible = false;
    expect(isOccluded(both, [0, 0, 0.5], 0.01)).toBe(false);
  });
});

describe("die Kamera wiederherstellen", () => {
  const A: Look = { position: [2, 1.5, 4], target: [0.2, 0.1, 0] };
  const B: Look = { position: [-3, 0.5, -2], target: [0, 0, 0] };

  test("poseAt: Anfang und Ende sind genau die beiden Ansichten", () => {
    expect(poseAt(A, B, 0)).toEqual(A);
    expect(poseAt(A, B, 1)).toEqual(B);
  });

  test("poseAt: Die Kamera kreist um das Ziel, statt in gerader Linie durch das Modell zu fahren", () => {
    const front: Look = { position: [0, 0, 5], target: [0, 0, 0] };
    const back: Look = { position: [0, 0, -5], target: [0, 0, 0] };
    for (let t = 0; t <= 1; t += 0.1) {
      const { position } = poseAt(front, back, t);
      expect(Math.hypot(...position)).toBeGreaterThan(4.99);
    }
    // Auf halbem Weg steht sie seitlich (90° herum), nicht in der Mitte.
    expect(Math.abs(poseAt(front, back, 0.5).position[0])).toBeCloseTo(5, 5);
  });

  test("poseAt: Ziel und Abstand ändern sich stetig; eine Drehung geht den kürzeren Weg, auch über 180° hinweg", () => {
    /** Die Kamera im Abstand `radius` unter dem Winkel `degrees` um die Y-Achse (0° ist vorn auf +Z), auf Höhe des Ziels. */
    const around = (degrees: number, radius: number, [x, y, z]: Vec3): Vec3 => [
      x + radius * Math.sin((degrees * Math.PI) / 180),
      y,
      z + radius * Math.cos((degrees * Math.PI) / 180),
    ];
    const from: Look = { position: around(170, 5, [0, 0, 0]), target: [0, 0, 0] };
    const to: Look = { position: around(-170, 3, [1, 0, 0]), target: [1, 0, 0] };
    const mid = poseAt(from, to, 0.5);
    expect(mid.target).toEqual([0.5, 0, 0]);
    const offset = mid.position.map((v, i) => v - (mid.target[i] ?? 0));
    // Der kurze Weg (20°) führt hinten herum über 180°, nicht vorn über 0°; der Abstand liegt zwischen 5 und 3.
    expect(offset[0]).toBeCloseTo(0, 5);
    expect(offset[2]).toBeCloseTo(-4, 5);
  });

  test("die Fahrt endet nach ihrer Dauer genau bei der Ansicht; vorher wächst sie von der alten zur neuen", () => {
    const fly = { from: A, to: B, start: 1000, ms: 400 };
    expect(flightAt(fly, 1000)).toEqual({ look: A, done: false });
    const half = flightAt(fly, 1200);
    expect(half.done).toBe(false);
    expect(half.look).not.toEqual(A);
    expect(half.look).not.toEqual(B);
    expect(flightAt(fly, 1400)).toEqual({ look: B, done: true });
    expect(flightAt(fly, 5000)).toEqual({ look: B, done: true });
    // Ohne Dauer (Bewegung reduziert) ist sie sofort da.
    expect(flightAt({ ...fly, ms: 0 }, 1000)).toEqual({ look: B, done: true });
  });

  /** Eine Kamera mit Steuerung in der Ansicht `A`, davor ein Würfel; der Anker, den ein Klick in die Mitte ergibt. */
  function scene() {
    const model = modelOf(cube());
    const camera = new PerspectiveCamera(45, 2, 0.1, 100);
    const orbit = new OrbitControls(camera, document.createElement("div"));
    orbit.enableDamping = true; // wie drei-drei es einstellt
    camera.position.set(...A.position);
    orbit.target.set(...A.target);
    orbit.update();
    camera.updateMatrixWorld();
    model.updateMatrixWorld(true);
    const anchor = castAnchor(
      { model, camera, target: orbit.target.toArray() as Vec3, size: SIZE },
      CENTER,
    );
    if (!anchor) throw new Error("kein Treffer");
    const saved: Look = {
      position: anchor.camera.position as Vec3,
      target: anchor.camera.target as Vec3,
    };
    return { camera, orbit, saved };
  }
  /** Der Mensch dreht das Modell weg: Die Kamera steht in der Ansicht `B`. */
  function turnAway({ camera, orbit }: ReturnType<typeof scene>) {
    camera.position.set(...B.position);
    orbit.target.set(...B.target);
    orbit.update();
  }

  test("Position und Ziel der Kamera stimmen nach der Fahrt auf 1e-3 mit dem gespeicherten Anker überein", () => {
    const view = scene();
    const { camera, orbit, saved } = view;
    turnAway(view);
    // Ein Klick auf den Marker fährt dorthin zurück (hier Bild für Bild, wie `useFrame` es täte).
    const run = startFlight(camera, orbit, saved, 0);
    let state: ReturnType<typeof stepFlight> = "flying";
    for (let now = 16; state === "flying" && now < 5000; now += 16) {
      state = stepFlight(run, camera, orbit, now);
    }
    expect(state).toBe("arrived");
    expect(camera.position.distanceTo(new Vector3(...saved.position))).toBeLessThan(1e-3);
    expect(orbit.target.distanceTo(new Vector3(...saved.target))).toBeLessThan(1e-3);
    // Die Kamera blickt dabei auf das Ziel.
    const forward = camera.getWorldDirection(new Vector3());
    const toTarget = orbit.target.clone().sub(camera.position).normalize();
    expect(forward.angleTo(toTarget)).toBeLessThan(1e-3);
  });

  test("Fasst jemand die Kamera mitten in der Fahrt an, endet die Fahrt und nimmt sie ihm nicht wieder weg", () => {
    const view = scene();
    const { camera, orbit, saved } = view;
    turnAway(view);
    const run = startFlight(camera, orbit, saved, 0);
    expect(stepFlight(run, camera, orbit, 100)).toBe("flying");
    // Der Mensch dreht weiter (Zeiger, Rad, Tasten oder „Kamera zurücksetzen“ ändern die Kamera selbst).
    camera.position.x += 0.5;
    orbit.update();
    const there = camera.position.clone();
    expect(stepFlight(run, camera, orbit, 200)).toBe("interrupted");
    expect(camera.position.equals(there)).toBe(true);
    // Auch die Grenzen der Steuerung (hier: Mindestabstand) lassen eine Fahrt nicht abbrechen, die sie selbst eingehalten hat.
    orbit.minDistance = 100;
    const clamped = startFlight(camera, orbit, saved, 300);
    expect(stepFlight(clamped, camera, orbit, 450)).toBe("flying");
    expect(stepFlight(clamped, camera, orbit, 600)).toBe("flying");
  });

  test("ein nachlaufender Schwung (Wischen mit Dämpfung) endet beim Start der Fahrt, ohne dass die Kamera springt, und treibt sie danach nicht fort", () => {
    const view = scene();
    const { camera, orbit, saved } = view;
    // Ein kräftiges Wischen: Die Steuerung dreht noch eine Weile nach (`setAzimuthalAngle` setzt den Schwung).
    orbit.setAzimuthalAngle(orbit.getAzimuthalAngle() + 1);
    for (let i = 0; i < 3; i++) orbit.update();
    const there = camera.position.clone();

    stopInertia(orbit);
    expect(camera.position.distanceTo(there)).toBeLessThan(1e-6);
    for (let i = 0; i < 30; i++) orbit.update();
    expect(camera.position.distanceTo(there)).toBeLessThan(1e-6);

    // Die Fahrt danach wird von nichts unterbrochen und endet bei der gespeicherten Ansicht, wo sie bleibt.
    const run = startFlight(camera, orbit, saved, 0);
    let state: ReturnType<typeof stepFlight> = "flying";
    for (let now = 16; state === "flying" && now < 5000; now += 16) {
      state = stepFlight(run, camera, orbit, now);
    }
    expect(state).toBe("arrived");
    for (let i = 0; i < 30; i++) orbit.update();
    expect(camera.position.distanceTo(new Vector3(...saved.position))).toBeLessThan(1e-3);
  });

  test("ohne Dauer (reduzierte Bewegung) ist die Kamera nach dem ersten Schritt da", () => {
    const view = scene();
    const { camera, orbit, saved } = view;
    turnAway(view);
    const run = startFlight(camera, orbit, saved, 0, 0);
    expect(stepFlight(run, camera, orbit, 0)).toBe("arrived");
    expect(camera.position.distanceTo(new Vector3(...saved.position))).toBeLessThan(1e-3);
  });
});

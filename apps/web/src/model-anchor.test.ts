// Anchored comments on the 3D model (F-53, ADR 0013): from a click on the surface to the `surface` anchor and back to the
// saved camera. Real three.js, but without WebGL: ray, projection and camera are pure maths.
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

// The app's controls are the OrbitControls of three-stdlib that drei brings along (no dependency of our own): the test
// uses the same class, not the one of the same name from three/addons, which lacks `setAzimuthalAngle`, for example.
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

// Under jsdom `import.meta.url` is not a file: URL, so the path goes via the directory.
const BOX_GLB = readFileSync(
  join(import.meta.dirname, "../../../packages/core/test/fixtures/box.glb"),
);

const SIZE = { width: 200, height: 100 };
const CENTER = { x: 100, y: 50 };

/** A 1 m cube around the origin, named the way GLTFLoader names a node (`name` and `userData.name`). */
function cube(name = "Hull_Aft", side?: typeof DoubleSide) {
  const material = new MeshBasicMaterial();
  if (side !== undefined) material.side = side;
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), material);
  mesh.name = name;
  mesh.userData.name = name;
  return mesh;
}

/** A model of the objects, seen from `from` towards `to` (45° vertical, 200 × 100 pixels). */
function look(model: Object3D, from: Vec3, to: Vec3 = [0, 0, 0]): SceneView {
  const camera = new PerspectiveCamera(45, SIZE.width / SIZE.height, 0.1, 100);
  camera.position.set(...from);
  camera.lookAt(...to);
  camera.updateMatrixWorld();
  model.updateMatrixWorld(true);
  return { model, camera, target: to, size: SIZE };
}
const modelOf = (...objects: Object3D[]) => new Group().add(...objects);

describe("castAnchor: a ray through a point of the canvas", () => {
  test("onto a cube: position and normal lie on the face, plus the object's name and the camera", () => {
    const view = look(modelOf(cube()), [0, 0, 5]);
    expect(castAnchor(view, CENTER)).toEqual({
      kind: "surface",
      position: [0, 0, 0.5],
      normal: [0, 0, 1],
      node: "Hull_Aft",
      camera: { position: [0, 0, 5], target: [0, 0, 0], fov: 45 },
    });
  });

  test("the top face has an upward normal; the spot is where the ray hits it", () => {
    const view = look(modelOf(cube()), [2, 5, 2.5]);
    const anchor = castAnchor(view, CENTER);
    expect(anchor?.normal).toEqual([0, 1, 0]);
    expect(anchor?.position).toEqual([0.2, 0.5, 0.25]);
    // The same spot projects back to where the canvas was clicked.
    const back = projectPoint(view, anchor?.position as Vec3);
    expect(back.x).toBeCloseTo(CENTER.x, 1);
    expect(back.y).toBeCloseTo(CENTER.y, 1);
  });

  test("next to the model there is no anchor", () => {
    expect(castAnchor(look(modelOf(cube()), [0, 0, 5]), { x: 10, y: 50 })).toBeUndefined();
  });

  test("invisible objects do not catch the ray", () => {
    const front = cube("Shell");
    front.visible = false;
    front.scale.setScalar(2);
    const view = look(modelOf(front, cube("Hull_Aft")), [0, 0, 5]);
    expect(castAnchor(view, CENTER)?.node).toBe("Hull_Aft");
  });

  test("lines and points in the model do not catch the ray: an anchor sits on a face (three.js lets lines hit within a metre)", () => {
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
    // Nor do they occlude anything.
    expect(isOccluded(view, [0, 0, 0.5], 0.01)).toBe(false);
  });

  test("from inside onto a double-sided face: the normal points towards the camera, not out of the model", () => {
    const view = look(modelOf(cube("Hull_Aft", DoubleSide)), [0, 0, 0], [0, 0, 1]);
    const anchor = castAnchor(view, CENTER);
    expect(anchor?.position).toEqual([0, 0, 0.5]);
    expect(anchor?.normal).toEqual([0, 0, -1]);
  });

  test("the name is that of the glTF node (with spaces), not the one sanitized by three.js; without a node name there is none", () => {
    const named = cube("Hull_Aft");
    named.userData.name = "Hull Aft";
    expect(castAnchor(look(modelOf(named), [0, 0, 5]), CENTER)?.node).toBe("Hull Aft");

    // GLTFLoader invents the name of a mesh without a named node (`mesh_0`, sanitized, numbered): it is not in the file.
    const plain = cube("mesh_0");
    plain.userData = {};
    expect(castAnchor(look(modelOf(plain), [0, 0, 5]), CENTER)).not.toHaveProperty("node");
  });

  test("a mesh in a named node (several primitives) carries the node's name, not the mesh's", () => {
    const node = new Group();
    node.userData.name = "Hull_Aft";
    const mesh = cube("Hull_Aft.001");
    mesh.userData = {};
    node.add(mesh);
    expect(castAnchor(look(modelOf(node), [0, 0, 5]), CENTER)?.node).toBe("Hull_Aft");
  });

  test("numbers are rounded to five places (tenths of a millimetre), and there is no −0", () => {
    const view = look(modelOf(cube()), [0.123456789, 0, 5], [0.123456789, 0, 0]);
    const anchor = castAnchor(view, CENTER);
    expect(anchor?.camera.position).toEqual([0.12346, 0, 5]);
    expect(anchor?.position[0]).toBe(0.12346);
    expect(Object.is(anchor?.position[1], 0)).toBe(true);
  });
});

describe("castAnchor on a real glTF", () => {
  const parse = (data: ArrayBuffer | string) => new GLTFLoader().parseAsync(data, "");
  // A copy: under jsdom the buffer from `readFileSync` is an `ArrayBuffer` of another realm, which the loader does not recognize.
  const box = async () => (await parse(new Uint8Array(BOX_GLB).buffer)).scene;

  // "Rumpf" is the node name stored in the box.glb fixture.
  test("box.glb: the spot lies on the surface of the box (2 m × 1 m × 0.5 m), the node is called Rumpf", async () => {
    const view = look(await box(), [3, 2, 4]);
    const anchor = castAnchor(view, CENTER);
    expect(anchor?.node).toBe("Rumpf");
    const [x = 0, y = 0, z = 0] = anchor?.position ?? [];
    expect(Math.max(Math.abs(x) / 1, Math.abs(y) / 0.5, Math.abs(z) / 0.25)).toBeCloseTo(1, 4);
  });

  /** `box.glb` as .gltf text with an embedded buffer; `edit` changes the JSON (nodes, meshes, scene). */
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

  test("a node name with spaces stays as it is in the file, although three.js turns it into Hull_Aft", async () => {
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

  test("a node with several primitives (the loader turns it into a group of meshes) is named like the node", async () => {
    const anchor = await nodeAt((gltf) => {
      const primitive = gltf.meshes[0]?.primitives[0];
      gltf.meshes[0]?.primitives.push(structuredClone(primitive));
      if (gltf.nodes[0]) gltf.nodes[0].name = "Hull Aft";
    });
    expect(anchor?.node).toBe("Hull Aft");
  });

  test("without a node name there is no name, even if the mesh has one (Rumpf)", async () => {
    const anchor = await nodeAt((gltf) => {
      if (gltf.nodes[0]) gltf.nodes[0].name = undefined;
    });
    expect(anchor).toBeDefined();
    expect(anchor).not.toHaveProperty("node");
  });

  test("an unnamed node below a named ancestor does not inherit its name", async () => {
    const anchor = await nodeAt((gltf) => {
      gltf.nodes = [{ name: "Rig", children: [1] }, { mesh: 0 }];
      if (gltf.scenes[0]) gltf.scenes[0].nodes = [0];
    });
    expect(anchor).toBeDefined();
    expect(anchor).not.toHaveProperty("node");
  });
});

describe("the anchor against the server's schema (@kiste/core/anchors)", () => {
  const anchor = castAnchor(look(modelOf(cube()), [0, 0, 5]), CENTER);
  const glb = {
    main: { path: "hull.glb", mime: "model/gltf-binary" },
    renditions: [{ kind: "preview-glb", mime: "model/gltf-binary" }],
  };
  const blend = { ...glb, main: { path: "ship.blend", mime: "application/x-blender" } };

  test("passes the server's check: shape, values and file type (glTF directly)", () => {
    expect(AnchorSchema.safeParse(anchor).success).toBe(true);
    expect(() => checkAnchorTarget(AnchorSchema.parse(anchor), glb)).not.toThrow();
    // Counter-check: the check is not vacuous.
    expect(AnchorSchema.safeParse({ ...anchor, position: [1, 2] }).success).toBe(false);
  });

  test("likewise for a .blend with `on: preview-glb`", () => {
    const onPreview = AnchorSchema.parse({ ...anchor, on: "preview-glb" });
    expect(() => checkAnchorTarget(onPreview, blend)).not.toThrow();
    expect(() => checkAnchorTarget(onPreview, glb)).not.toThrow();
  });
});

describe("projectPoint and isOccluded: where is a marker, and does the model occlude it?", () => {
  const view = look(modelOf(cube()), [0, 0, 5]);

  test("the model's centre lies in the centre of the canvas; offset sideways, the point moves along", () => {
    const middle = projectPoint(view, [0, 0, 0]);
    expect(middle.x).toBeCloseTo(100, 5);
    expect(middle.y).toBeCloseTo(50, 5);
    expect(middle.inView).toBe(true);
    const right = projectPoint(view, [0.5, 0, 0.5]);
    expect(right.x).toBeGreaterThan(100);
    expect(right.y).toBeCloseTo(50, 5);
    expect(projectPoint(view, [0, 0.5, 0.5]).y).toBeLessThan(50);
  });

  test("behind the camera and far outside the canvas a point is not in view; just outside still counts (the marker reaches in)", () => {
    expect(projectPoint(view, [0, 0, 10]).inView).toBe(false);
    expect(projectPoint(view, [50, 0, 0]).inView).toBe(false);
    // In the plane z = 0 the canvas is 2 · tan(22.5°) · 5 · 2 m wide; `xAt` is the spot above pixel `px`.
    const xAt = (px: number) => ((px - 100) / 100) * Math.tan(Math.PI / 8) * 5 * 2;
    expect(projectPoint(view, [xAt(SIZE.width + 10), 0, 0]).inView).toBe(true);
    expect(projectPoint(view, [xAt(SIZE.width + 30), 0, 0]).inView).toBe(false);
  });

  test("the back face is occluded, the front face and a point next to the cube are not", () => {
    const tolerance = 0.01;
    expect(isOccluded(view, [0, 0, -0.5], tolerance)).toBe(true);
    expect(isOccluded(view, [0, 0, 0.5], tolerance)).toBe(false);
    expect(isOccluded(view, [0.3, 0.2, 0.5], tolerance)).toBe(false);
    expect(isOccluded(view, [1.2, 0, 0], tolerance)).toBe(false);
  });

  test("a part in front of another also occludes; an invisible one does not", () => {
    const cabin = cube("Cabin");
    cabin.scale.setScalar(0.4);
    cabin.position.set(0, 0, 1);
    const both = look(modelOf(cube(), cabin), [0, 0, 5]);
    expect(isOccluded(both, [0, 0, 0.5], 0.01)).toBe(true);
    cabin.visible = false;
    expect(isOccluded(both, [0, 0, 0.5], 0.01)).toBe(false);
  });
});

describe("restoring the camera", () => {
  const A: Look = { position: [2, 1.5, 4], target: [0.2, 0.1, 0] };
  const B: Look = { position: [-3, 0.5, -2], target: [0, 0, 0] };

  test("poseAt: start and end are exactly the two views", () => {
    expect(poseAt(A, B, 0)).toEqual(A);
    expect(poseAt(A, B, 1)).toEqual(B);
  });

  test("poseAt: the camera orbits the target instead of moving in a straight line through the model", () => {
    const front: Look = { position: [0, 0, 5], target: [0, 0, 0] };
    const back: Look = { position: [0, 0, -5], target: [0, 0, 0] };
    for (let t = 0; t <= 1; t += 0.1) {
      const { position } = poseAt(front, back, t);
      expect(Math.hypot(...position)).toBeGreaterThan(4.99);
    }
    // Halfway it is at the side (90° around), not in the middle.
    expect(Math.abs(poseAt(front, back, 0.5).position[0])).toBeCloseTo(5, 5);
  });

  test("poseAt: target and distance change continuously; a rotation takes the shorter way, also across 180°", () => {
    /** The camera at distance `radius` and angle `degrees` around the Y axis (0° is in front on +Z), at the target's height. */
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
    // The short way (20°) goes round the back across 180°, not the front across 0°; the distance lies between 5 and 3.
    expect(offset[0]).toBeCloseTo(0, 5);
    expect(offset[2]).toBeCloseTo(-4, 5);
  });

  test("the flight ends exactly at the view after its duration; before that it moves from the old view to the new one", () => {
    const fly = { from: A, to: B, start: 1000, ms: 400 };
    expect(flightAt(fly, 1000)).toEqual({ look: A, done: false });
    const half = flightAt(fly, 1200);
    expect(half.done).toBe(false);
    expect(half.look).not.toEqual(A);
    expect(half.look).not.toEqual(B);
    expect(flightAt(fly, 1400)).toEqual({ look: B, done: true });
    expect(flightAt(fly, 5000)).toEqual({ look: B, done: true });
    // Without a duration (reduced motion) it arrives at once.
    expect(flightAt({ ...fly, ms: 0 }, 1000)).toEqual({ look: B, done: true });
  });

  /** A camera with controls in view `A`, a cube in front of it; the anchor a click in the centre yields. */
  function scene() {
    const model = modelOf(cube());
    const camera = new PerspectiveCamera(45, 2, 0.1, 100);
    const orbit = new OrbitControls(camera, document.createElement("div"));
    orbit.enableDamping = true; // as drei sets it
    camera.position.set(...A.position);
    orbit.target.set(...A.target);
    orbit.update();
    camera.updateMatrixWorld();
    model.updateMatrixWorld(true);
    const anchor = castAnchor(
      { model, camera, target: orbit.target.toArray() as Vec3, size: SIZE },
      CENTER,
    );
    if (!anchor) throw new Error("no hit");
    const saved: Look = {
      position: anchor.camera.position as Vec3,
      target: anchor.camera.target as Vec3,
    };
    return { camera, orbit, saved };
  }
  /** The person turns the model away: the camera is in view `B`. */
  function turnAway({ camera, orbit }: ReturnType<typeof scene>) {
    camera.position.set(...B.position);
    orbit.target.set(...B.target);
    orbit.update();
  }

  test("after the flight, the camera's position and target match the saved anchor to within 1e-3", () => {
    const view = scene();
    const { camera, orbit, saved } = view;
    turnAway(view);
    // A click on the marker flies back there (here frame by frame, as `useFrame` would).
    const run = startFlight(camera, orbit, saved, 0);
    let state: ReturnType<typeof stepFlight> = "flying";
    for (let now = 16; state === "flying" && now < 5000; now += 16) {
      state = stepFlight(run, camera, orbit, now);
    }
    expect(state).toBe("arrived");
    expect(camera.position.distanceTo(new Vector3(...saved.position))).toBeLessThan(1e-3);
    expect(orbit.target.distanceTo(new Vector3(...saved.target))).toBeLessThan(1e-3);
    // The camera looks at the target.
    const forward = camera.getWorldDirection(new Vector3());
    const toTarget = orbit.target.clone().sub(camera.position).normalize();
    expect(forward.angleTo(toTarget)).toBeLessThan(1e-3);
  });

  test("if someone grabs the camera mid-flight, the flight ends and does not take it back", () => {
    const view = scene();
    const { camera, orbit, saved } = view;
    turnAway(view);
    const run = startFlight(camera, orbit, saved, 0);
    expect(stepFlight(run, camera, orbit, 100)).toBe("flying");
    // The person keeps turning (pointer, wheel, keys or “Reset camera” change the camera itself).
    camera.position.x += 0.5;
    orbit.update();
    const there = camera.position.clone();
    expect(stepFlight(run, camera, orbit, 200)).toBe("interrupted");
    expect(camera.position.equals(there)).toBe(true);
    // The controls' limits (here: minimum distance) do not abort a flight that respected them either.
    orbit.minDistance = 100;
    const clamped = startFlight(camera, orbit, saved, 300);
    expect(stepFlight(clamped, camera, orbit, 450)).toBe("flying");
    expect(stepFlight(clamped, camera, orbit, 600)).toBe("flying");
  });

  test("lingering momentum (a damped swipe) ends when the flight starts, without the camera jumping, and does not push it away afterwards", () => {
    const view = scene();
    const { camera, orbit, saved } = view;
    // A strong swipe: the controls keep turning for a while (`setAzimuthalAngle` sets the momentum).
    orbit.setAzimuthalAngle(orbit.getAzimuthalAngle() + 1);
    for (let i = 0; i < 3; i++) orbit.update();
    const there = camera.position.clone();

    stopInertia(orbit);
    expect(camera.position.distanceTo(there)).toBeLessThan(1e-6);
    for (let i = 0; i < 30; i++) orbit.update();
    expect(camera.position.distanceTo(there)).toBeLessThan(1e-6);

    // The flight afterwards is not interrupted by anything and ends at the saved view, where it stays.
    const run = startFlight(camera, orbit, saved, 0);
    let state: ReturnType<typeof stepFlight> = "flying";
    for (let now = 16; state === "flying" && now < 5000; now += 16) {
      state = stepFlight(run, camera, orbit, now);
    }
    expect(state).toBe("arrived");
    for (let i = 0; i < 30; i++) orbit.update();
    expect(camera.position.distanceTo(new Vector3(...saved.position))).toBeLessThan(1e-3);
  });

  test("without a duration (reduced motion) the camera arrives after the first step", () => {
    const view = scene();
    const { camera, orbit, saved } = view;
    turnAway(view);
    const run = startFlight(camera, orbit, saved, 0, 0);
    expect(stepFlight(run, camera, orbit, 0)).toBe("arrived");
    expect(camera.position.distanceTo(new Vector3(...saved.position))).toBeLessThan(1e-3);
  });
});

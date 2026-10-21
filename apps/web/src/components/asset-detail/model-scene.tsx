import { Grid, OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  type ComponentRef,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import { type PerspectiveCamera, setConsoleFunction } from "three";
import { Lighting } from "@/components/asset-detail/model-lighting";
import { type CameraLink, type CameraSeat, newSeat } from "@/lib/camera-link";
import { type LoadedModel, setHiddenShown, setWireframe } from "@/lib/load-model";
import {
  castAnchor,
  coupleCamera,
  isOccluded,
  projectPoint,
  type Run,
  type SceneView,
  startFlight,
  stepFlight,
  stopInertia,
  vec3,
} from "@/lib/model-anchor";
import {
  FLIGHT_MS,
  FOV,
  frameBounds,
  gridSpacing,
  type KeyControls,
  type LightPreset,
  type ModelStage,
} from "@/lib/model-view";

// R3F 9 legt intern noch eine `THREE.Clock` an, die three.js seit r183 bei jedem Canvas als veraltet meldet. Diese
// eine Meldung betrifft R3F, nicht Kiste, und fällt weg; alle anderen gehen wie gewohnt auf die Konsole.
// Entfernen, sobald R3F `THREE.Timer` nutzt.
setConsoleFunction((type, message, ...params) => {
  if (type === "warn" && message.startsWith("THREE.Clock: This module has been deprecated")) return;
  console[type](message, ...params);
});

/** Umdrehungsgeschwindigkeit der OrbitControls im Turntable: eine Runde in 20 s (bei 60 Bildern/s). */
const TURNTABLE_SPEED = 3;

/** Die Kamera, die diese Szene mit anderen teilt (Finale): die Kopplung und der Name, unter dem diese Szene darin steht. */
export type ModelCoupling = { link: CameraLink; token: string };

export type ModelSceneProps = {
  model: LoadedModel;
  wireframe: boolean;
  /** Zeigt die Knoten, die eine Game-Engine nicht zeichnet (Kollision u. a.), halbtransparent (`setHiddenShown`). */
  hiddenShown: boolean;
  turntable: boolean;
  lighting: LightPreset;
  /** Bekommt die Kamerasteuerung, für Tasten und „Kamera zurücksetzen“. */
  controls: RefObject<KeyControls | null>;
  /** Bekommt die Bühne: Strahl, Projektion, Verdeckung und Kamerafahrt für das Werkzeug „Punkt setzen“ und die Marker. */
  stage: RefObject<ModelStage | null>;
  /** Teilt die Kamera mit anderen Szenen: Wer sie bewegt, bewegt sie für alle, und nur die aktive Szene dreht den Turntable. */
  coupling?: ModelCoupling;
  /** Meldet vor jedem gezeichneten Bild, dass die Kamera so steht, wie es sie zeigt: Die Marker über der Szene folgen ihr. */
  onFrame: () => void;
  /** Meldet, dass das erste Bild mit dem Modell gezeichnet ist. */
  onDrawn: () => void;
  /** Meldet, dass der Browser den WebGL-Kontext entzogen (`lost`) bzw. zurückgegeben hat (`restored`). */
  onContext: (state: "lost" | "restored") => void;
};

/**
 * Die 3D-Szene: Modell, Licht, Bodengitter und Orbit-Kamera. Gezeichnet wird nur, wenn sich etwas ändert
 * (`frameloop="demand"`), im Turntable also laufend, sonst nicht: Das schont Akku und schwache Rechner.
 */
export function ModelScene({ lighting, ...view }: ModelSceneProps) {
  return (
    <Canvas frameloop="demand" camera={{ fov: FOV }}>
      <Lighting preset={lighting} />
      <View {...view} />
    </Canvas>
  );
}

type Orbit = ComponentRef<typeof OrbitControls>;

function View({
  model,
  wireframe,
  hiddenShown,
  turntable,
  controls,
  stage,
  coupling,
  onFrame,
  onDrawn,
  onContext,
}: Omit<ModelSceneProps, "lighting">) {
  const get = useThree((state) => state.get);
  const invalidate = useThree((state) => state.invalidate);
  const canvas = useThree((state) => state.gl.domElement);
  const orbit = useRef<Orbit | null>(null);
  const drawn = useRef(false);
  // Läuft vor dem Zeichnen eines Bildes; gemeldet wird deshalb erst zum nächsten, wenn dieses auf dem Schirm ist.
  useFrame(() => {
    if (drawn.current) return;
    drawn.current = true;
    requestAnimationFrame(onDrawn);
  });
  const attach = useCallback(
    (instance: Orbit | null) => {
      orbit.current = instance;
      controls.current = instance;
    },
    [controls],
  );
  // Höhe und Größe hängen nicht vom Seitenverhältnis ab; das braucht erst die Kamera.
  const { floor, radius } = frameBounds(model.bounds, 1);
  const grid = gridSpacing(radius);

  // Die Fahrt der Kamera zu einer gespeicherten Ansicht (`stage.restore`), ein Schritt je Bild.
  const flight = useRef<Run | null>(null);
  useFrame(() => {
    const run = flight.current;
    const current = orbit.current;
    if (!run || !current) return;
    const state = stepFlight(run, get().camera as PerspectiveCamera, current, performance.now());
    if (state === "flying") invalidate();
    else flight.current = null;
  }, -0.5);
  // Die gemeinsame Kamera (Finale): Die Szene meldet sich an, solange sie steht. Das erste Bild zeigt schon die Ansicht der
  // anderen, sonst sähe man die eigene Startansicht aufblitzen.
  const { link, token } = coupling ?? {};
  const seat = useRef<CameraSeat>(newSeat());
  useLayoutEffect(() => {
    if (!link || !token) return;
    seat.current = newSeat();
    const leave = link.join(token, invalidate, () => orbit.current?.reset());
    invalidate();
    return leave;
  }, [link, token, invalidate]);
  // Vor der Steuerung (die dreht mit): Den Turntable dreht nur die aktive Szene, und nur solange niemand eine Szene hält.
  useFrame(() => {
    const current = orbit.current;
    if (link && token && current) {
      current.autoRotate = turntable && link.isActive(token) && !link.held;
    }
  }, -2);
  // Nach Steuerung und Fahrt, vor dem Zeichnen: Die Szene gleicht ihre Kamera mit den anderen ab.
  useFrame(() => {
    const current = orbit.current;
    if (link && token && current) {
      coupleCamera(link, token, seat.current, get().camera as PerspectiveCamera, current);
    }
  }, -0.4);
  // Wer die Szene anfasst (Ziehen, Rad), macht sie aktiv und hält die Kamera: Der Turntable ruht, bis er loslässt.
  const touched = useCallback(() => {
    if (!link || !token) return;
    link.activate(token);
    link.hold(token, true);
  }, [link, token]);
  const released = useCallback(() => {
    if (link && token) link.hold(token, false);
  }, [link, token]);
  // Nach Steuerung, Fahrt und Abgleich, vor dem Zeichnen: Die Marker stehen so, wie das Bild die Kamera zeigt.
  useFrame(() => onFrame());

  // Was der Rest des Viewers von der Szene braucht. Das Modell steht im Ursprung, die Rechnung liegt in `model-anchor`.
  const tolerance = radius / 100;
  useLayoutEffect(() => {
    const view = (): SceneView | undefined => {
      const { camera, size } = get();
      const target = orbit.current?.target;
      return (
        target && {
          model: model.scene,
          camera: camera as PerspectiveCamera,
          target: vec3(target),
          size,
        }
      );
    };
    stage.current = {
      cast: (at) => {
        const now = view();
        return now && castAnchor(now, at);
      },
      project: (position) => {
        const now = view();
        return now ? projectPoint(now, position) : { x: 0, y: 0, inView: false };
      },
      occluded: (position) => {
        const now = view();
        return !!now && isOccluded(now, position, tolerance);
      },
      restore: (look, instant) => {
        const current = orbit.current;
        if (!current) return;
        const camera = get().camera as PerspectiveCamera;
        // Die Fahrt zu einem Punkt bewegt die Kamera aller: Diese Szene führt sie.
        if (link && token) link.activate(token);
        stopInertia(current);
        // Ein Sprung ist eine Fahrt ohne Dauer: Das nächste Bild stellt die Kamera.
        flight.current = startFlight(
          camera,
          current,
          look,
          performance.now(),
          instant ? 0 : FLIGHT_MS,
        );
        invalidate();
      },
    };
    return () => {
      stage.current = null;
    };
  }, [get, invalidate, model, stage, tolerance, link, token]);

  // Startansicht; „Kamera zurücksetzen“ kehrt zu ihr zurück (`saveState`). Eine Größenänderung des Rahmens behält
  // die Ansicht des Nutzers bei.
  useLayoutEffect(() => {
    const { size, camera, scene } = get();
    const perspective = camera as PerspectiveCamera;
    const frame = frameBounds(model.bounds, size.width / size.height, perspective.fov);
    perspective.position.set(...frame.position);
    perspective.near = frame.near;
    perspective.far = frame.far;
    perspective.updateProjectionMatrix();
    const current = orbit.current;
    if (current) {
      current.target.set(...frame.target);
      current.minDistance = frame.minDistance;
      current.maxDistance = frame.maxDistance;
      current.update();
      current.saveState();
    }
    // Das Gitter liest im ersten Bild seine Weltmatrix, die three.js sonst erst beim Zeichnen berechnet.
    scene.updateMatrixWorld();
    invalidate();
  }, [model, get, invalidate]);

  // Der Browser kann den Kontext jederzeit entziehen (Grafiktreiber zurückgesetzt, zu viele Kontexte auf der Seite). three.js
  // erlaubt die Wiederherstellung (`preventDefault`) und baut dann seinen Zustand neu auf; die Szene zeichnet erst auf Anstoß
  // (`frameloop="demand"`), also stoßen wir das Bild an. Die Ansicht zeigt dazwischen einen Hinweis.
  useEffect(() => {
    const lost = () => onContext("lost");
    const restored = () => {
      onContext("restored");
      invalidate();
    };
    canvas.addEventListener("webglcontextlost", lost);
    canvas.addEventListener("webglcontextrestored", restored);
    return () => {
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", restored);
    };
  }, [canvas, invalidate, onContext]);

  useEffect(() => {
    setWireframe(model, wireframe);
    invalidate();
  }, [model, wireframe, invalidate]);

  useEffect(() => {
    setHiddenShown(model, hiddenShown);
    invalidate();
  }, [model, hiddenShown, invalidate]);

  // Der Turntable braucht Bild für Bild. Die Steuerung meldet jede Drehung selbst, aber nicht jede kleine: Am Anfang (und nach
  // einer Fahrt der Kamera) dreht sie mit Dämpfung erst ein Zwanzigstel eines Schrittes, und liegt das unter ihrer Schwelle,
  // bliebe das Bild nach dem ersten stehen. Darum fordert jedes Bild das nächste an, solange er läuft.
  useEffect(() => {
    if (turntable) invalidate();
  }, [turntable, invalidate]);
  // Gekoppelt hält nur die aktive Szene den Turntable am Laufen; die anderen weckt ihre Veröffentlichung.
  useFrame(() => {
    const spinning = !link || !token || (link.isActive(token) && !link.held);
    if (turntable && spinning) invalidate();
  });

  return (
    <>
      <primitive object={model.scene} />
      <Grid
        // Knapp unter der Unterkante, damit Gitter und Bodenfläche des Modells nicht flimmern.
        position={[0, floor - radius / 1000, 0]}
        infiniteGrid
        cellSize={grid.cell}
        sectionSize={grid.section}
        cellColor="#8b919c"
        sectionColor="#5f6672"
        fadeDistance={radius * 30}
        fadeStrength={1.5}
      />
      <OrbitControls
        ref={attach}
        makeDefault
        // Gekoppelt entscheidet der Frame-Callback oben, welche Szene dreht (die aktive).
        autoRotate={turntable && !link}
        autoRotateSpeed={TURNTABLE_SPEED}
        onStart={link && touched}
        onEnd={link && released}
      />
    </>
  );
}

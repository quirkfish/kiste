import { Grid, OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  type ComponentRef,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import {
  type AnimationAction,
  AnimationMixer,
  Color,
  LoopOnce,
  LoopRepeat,
  type Mesh,
  PerspectiveCamera,
  setConsoleFunction,
  Vector2,
} from "three";
import { Lighting } from "@/components/asset-detail/model-lighting";
import { type LoadedModel, setHiddenShown, setWireframe } from "@/lib/load-model";
import {
  castAnchor,
  isOccluded,
  projectPoint,
  type Run,
  type SceneView,
  startFlight,
  stepFlight,
  stopInertia,
  vec3,
} from "@/lib/model-anchor";
import { type AnimationState, MAX_ANIMATION_STEP } from "@/lib/model-animation";
import {
  FLIGHT_MS,
  FOV,
  frameBounds,
  gridSpacing,
  type KeyControls,
  type LightPreset,
  type ModelStage,
  THUMBNAIL_BACKGROUND,
} from "@/lib/model-view";

// R3F 9 still creates a `THREE.Clock` internally, which three.js reports as deprecated for every canvas since r183.
// This one message concerns R3F, not Kiste, and is dropped; all others reach the console as usual.
// Remove once R3F uses `THREE.Timer`.
setConsoleFunction((type, message, ...params) => {
  if (type === "warn" && message.startsWith("THREE.Clock: This module has been deprecated")) return;
  console[type](message, ...params);
});

/** Rotation speed of the OrbitControls on the turntable: one turn in 20 s (at 60 frames/s). */
const TURNTABLE_SPEED = 3;

export type ModelSceneProps = {
  model: LoadedModel;
  wireframe: boolean;
  /** Shows the nodes a game engine does not draw (collision etc.) semi-transparently (`setHiddenShown`). */
  hiddenShown: boolean;
  turntable: boolean;
  /** The clip to show (`LoadedModel.animations`) and whether it runs; without, the model stands in its static pose. */
  animation?: AnimationState;
  /** A clip played once has reached its end (it stays on its last frame). */
  onAnimationEnd?: () => void;
  lighting: LightPreset;
  /** Receives the camera controls, for keys and "Reset camera". */
  controls: RefObject<KeyControls | null>;
  /** Receives the stage: ray, projection, occlusion and camera move for the "Place pin" tool and the markers. */
  stage: RefObject<ModelStage | null>;
  /** Reports before every drawn frame where the camera stands as the frame shows it: the markers over the scene follow it. */
  onFrame: () => void;
  /** Reports that the first frame with the model has been drawn. */
  onDrawn: () => void;
  /** Reports that the browser revoked (`lost`) or restored (`restored`) the WebGL context. */
  onContext: (state: "lost" | "restored") => void;
};

/**
 * The 3D scene: model, light, ground grid and orbit camera. Frames are drawn only when something changes
 * (`frameloop="demand"`), so continuously on the turntable and otherwise not: this spares batteries and weak machines.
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
  animation,
  onAnimationEnd,
  controls,
  stage,
  onFrame,
  onDrawn,
  onContext,
}: Omit<ModelSceneProps, "lighting">) {
  const get = useThree((state) => state.get);
  const invalidate = useThree((state) => state.invalidate);
  const canvas = useThree((state) => state.gl.domElement);
  const orbit = useRef<Orbit | null>(null);
  const gridMesh = useRef<Mesh | null>(null);
  const drawn = useRef(false);
  // Runs before a frame is drawn; so it reports only on the next one, once this one is on screen.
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
  // Height and size do not depend on the aspect ratio; that needs the camera first.
  const { floor, radius } = frameBounds(model.bounds, 1);
  const grid = gridSpacing(radius);

  // The camera move to a stored view (`stage.restore`), one step per frame.
  const flight = useRef<Run | null>(null);
  useFrame(() => {
    const run = flight.current;
    const current = orbit.current;
    if (!run || !current) return;
    const state = stepFlight(run, get().camera as PerspectiveCamera, current, performance.now());
    if (state === "flying") invalidate();
    else flight.current = null;
  }, -0.5);
  // Animation clips: one mixer per model. Stopping every action gives the static pose back (three.js restores the
  // original values of a property once no action uses it any more), which is what points on the model and the thumbnail
  // use. A paused action keeps its frame.
  const mixer = useMemo(() => new AnimationMixer(model.scene), [model]);
  useEffect(
    () => () => {
      mixer.stopAllAction();
      mixer.uncacheRoot(model.scene);
    },
    [mixer, model],
  );
  const clip = animation ? model.animations[animation.clip] : undefined;
  const action = useMemo(() => clip && mixer.clipAction(clip), [mixer, clip]);
  // For the thumbnail (`capture`), which always shows the static pose.
  const animated = useRef<{ mixer: AnimationMixer; action?: AnimationAction }>({ mixer });
  animated.current = { mixer, action };
  useEffect(() => {
    if (!action) return;
    action.reset().play();
    invalidate();
    return () => {
      action.stop();
      invalidate();
    };
  }, [action, invalidate]);
  const playing = !!action && !!animation?.playing;
  const loop = animation?.loop ?? true;
  useEffect(() => {
    if (!action) return;
    action.setLoop(loop ? LoopRepeat : LoopOnce, Number.POSITIVE_INFINITY);
    // Played once, the clip stays on its last frame instead of jumping back to the static pose.
    action.clampWhenFinished = !loop;
    // A clip played to its end starts over when "Play" is pressed again.
    if (playing && action.time >= action.getClip().duration) action.reset().play();
    action.paused = !playing;
    invalidate();
  }, [action, playing, loop, invalidate]);
  useEffect(() => {
    if (!onAnimationEnd) return;
    const ended = () => onAnimationEnd();
    mixer.addEventListener("finished", ended);
    return () => mixer.removeEventListener("finished", ended);
  }, [mixer, onAnimationEnd]);
  // The time since the previous frame: with frames on demand a pause would otherwise come as one big step.
  const last = useRef<number | undefined>(undefined);
  useFrame(() => {
    if (!playing) {
      last.current = undefined;
      return;
    }
    const now = performance.now() / 1000;
    const step = last.current === undefined ? 0 : Math.min(now - last.current, MAX_ANIMATION_STEP);
    last.current = now;
    mixer.update(step);
    invalidate();
  }, -1);

  // After controls and camera move, before drawing: the markers stand where the frame shows the camera.
  useFrame(() => onFrame());

  // What the rest of the viewer needs from the scene. The model sits at the origin; the maths is in `model-anchor`.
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
        stopInertia(current);
        // A jump is a move without duration: the next frame places the camera.
        flight.current = startFlight(
          camera,
          current,
          look,
          performance.now(),
          instant ? 0 : FLIGHT_MS,
        );
        invalidate();
      },
      // The renderer draws once at the thumbnail's size into its own buffer and is copied right away, all in one task:
      // the browser never shows that frame. Size, pixel ratio, background and grid are restored before it returns. A
      // clip is stopped for it (the static pose, as for points), then put back on the same frame.
      capture: (shotView, size) => {
        const { mixer: shotMixer, action: shown } = animated.current;
        const pose = shown?.isScheduled() ? { time: shown.time, paused: shown.paused } : undefined;
        if (pose) shown?.stop();
        const { gl, scene, camera } = get();
        const live = camera as PerspectiveCamera;
        const shot = new PerspectiveCamera(live.fov, 1, live.near, live.far);
        if (shotView === "current") {
          shot.position.copy(live.position);
          shot.quaternion.copy(live.quaternion);
        } else {
          const frame = frameBounds(model.bounds, 1, live.fov);
          shot.position.set(...frame.position);
          shot.near = frame.near;
          shot.far = frame.far;
          shot.lookAt(...frame.target);
        }
        shot.updateProjectionMatrix();
        const before = { size: gl.getSize(new Vector2()), ratio: gl.getPixelRatio() };
        const background = scene.background;
        const gridShown = gridMesh.current?.visible ?? false;
        const out = document.createElement("canvas");
        out.width = size;
        out.height = size;
        try {
          scene.background = new Color(THUMBNAIL_BACKGROUND);
          if (gridMesh.current) gridMesh.current.visible = false;
          gl.setPixelRatio(1);
          gl.setSize(size, size, false);
          gl.render(scene, shot);
          out.getContext("2d")?.drawImage(gl.domElement, 0, 0, size, size);
        } finally {
          scene.background = background;
          if (gridMesh.current) gridMesh.current.visible = gridShown;
          gl.setPixelRatio(before.ratio);
          gl.setSize(before.size.x, before.size.y, false);
          if (shown && pose) {
            shown.play();
            shown.time = pose.time;
            shown.paused = pose.paused;
            shotMixer.update(0);
          }
          invalidate();
        }
        return out;
      },
    };
    return () => {
      stage.current = null;
    };
  }, [get, invalidate, model, stage, tolerance]);

  // Initial view; "Reset camera" returns to it (`saveState`). Resizing the frame keeps the user's view.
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
    // The grid reads its world matrix in the first frame; three.js would otherwise compute it only when drawing.
    scene.updateMatrixWorld();
    invalidate();
  }, [model, get, invalidate]);

  // The browser can revoke the context at any time (graphics driver reset, too many contexts on the page). three.js
  // allows restoring it (`preventDefault`) and then rebuilds its state; the scene draws only on demand
  // (`frameloop="demand"`), so we request a frame. Meanwhile the view shows a hint.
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

  // The turntable needs frame after frame. The controls report every rotation themselves, but not every small one: at
  // the start (and after a camera move) damping first rotates only a twentieth of a step, and if that is below their
  // threshold the image would stop after the first frame. So every frame requests the next while it runs.
  useEffect(() => {
    if (turntable) invalidate();
  }, [turntable, invalidate]);
  useFrame(() => {
    if (turntable) invalidate();
  });

  return (
    <>
      <primitive object={model.scene} />
      <Grid
        ref={gridMesh}
        // Just below the bottom edge so the grid and the model's base do not flicker.
        position={[0, floor - radius / 1000, 0]}
        infiniteGrid
        cellSize={grid.cell}
        sectionSize={grid.section}
        // Neutral grey without a colour cast on the dark stage (ADR 0029).
        cellColor="#8c8c8c"
        sectionColor="#5e5e5e"
        fadeDistance={radius * 30}
        fadeStrength={1.5}
      />
      <OrbitControls
        ref={attach}
        makeDefault
        autoRotate={turntable}
        autoRotateSpeed={TURNTABLE_SPEED}
      />
    </>
  );
}

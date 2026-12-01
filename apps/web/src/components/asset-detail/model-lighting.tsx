import { useThree } from "@react-three/fiber";
import { useLayoutEffect } from "react";
import {
  CircleGeometry,
  Color,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
} from "three";
import type { LightPreset, Vec3 } from "@/lib/model-view";

/** Glowing surface in the environment (like a softbox), facing the centre; `intensity` above 1 is brighter than white. */
type Panel = {
  position: Vec3;
  scale: [number, number];
  color?: string;
  intensity?: number;
  round?: boolean;
};

/**
 * Preset environments: a room with a base colour and glowing surfaces. It serves only reflections and indirect light
 * and is not visible as a background. Without an environment, metallic PBR materials would be black.
 */
const ENVIRONMENTS: Record<LightPreset, { background: string; panels: Panel[] }> = {
  // Dark room with softboxes: key light top left, fill light right, rim from behind, ceiling.
  studio: {
    background: "#202020",
    panels: [
      { position: [-5, 4, 4], scale: [6, 4], intensity: 3 },
      { position: [6, 2, 3], scale: [4, 6] },
      { position: [0, 4, -6], scale: [10, 3], intensity: 2 },
      { position: [0, 8, 0], scale: [8, 8] },
    ],
  },
  // Blue sky, brown ground, warm sun.
  outdoor: {
    background: "#9cc3ea",
    panels: [
      { position: [0, -5, 0], scale: [100, 100], color: "#5a4a38" },
      { position: [5, 8, 3], scale: [3, 3], color: "#fff3dd", intensity: 20, round: true },
    ],
  },
  // Even from all sides: shows the materials' colours without highlights and shadows.
  neutral: { background: "#ffffff", panels: [] },
};

/**
 * Lighting presets of the 3D viewer, without any HDR files (N-5): direct lights plus an environment computed in the
 * browser from a small room. three's presets load HDRs from a CDN and are therefore not used.
 */
export function Lighting({ preset }: { preset: LightPreset }) {
  return (
    <>
      <Environment preset={preset} />
      {preset === "studio" && <directionalLight position={[-3, 5, 4]} intensity={1.5} />}
      {preset === "outdoor" && (
        <>
          <hemisphereLight args={["#cfe3ff", "#5a4a38", 1]} />
          <directionalLight position={[5, 8, 3]} intensity={2.5} color="#fff3dd" />
        </>
      )}
    </>
  );
}

/** Renders the preset's room once into an environment texture (PMREM) and sets it as `scene.environment`. */
function Environment({ preset }: { preset: LightPreset }) {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const invalidate = useThree((state) => state.invalidate);

  useLayoutEffect(() => {
    const { background, panels } = ENVIRONMENTS[preset];
    const room = new Scene();
    room.background = new Color(background);
    const shapes = { rect: new PlaneGeometry(), round: new CircleGeometry(0.5, 32) };
    const materials = panels.map((panel) => {
      const color = new Color(panel.color ?? "#ffffff").multiplyScalar(panel.intensity ?? 1);
      const material = new MeshBasicMaterial({ color, side: DoubleSide, toneMapped: false });
      const mesh = new Mesh(panel.round ? shapes.round : shapes.rect, material);
      mesh.position.set(...panel.position);
      mesh.scale.set(panel.scale[0], panel.scale[1], 1);
      mesh.lookAt(0, 0, 0);
      room.add(mesh);
      return material;
    });

    const generator = new PMREMGenerator(gl);
    const target = generator.fromScene(room);
    generator.dispose();
    shapes.rect.dispose();
    shapes.round.dispose();
    for (const material of materials) material.dispose();

    scene.environment = target.texture;
    invalidate();
    return () => {
      scene.environment = null;
      target.dispose();
    };
  }, [preset, gl, scene, invalidate]);

  return null;
}

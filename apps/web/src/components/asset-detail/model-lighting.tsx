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

/** Leuchtende Fläche der Umgebung (wie eine Softbox), zur Mitte ausgerichtet; `intensity` über 1 strahlt heller als Weiß. */
type Panel = {
  position: Vec3;
  scale: [number, number];
  color?: string;
  intensity?: number;
  round?: boolean;
};

/**
 * Umgebungen der Presets: ein Raum mit Grundfarbe und leuchtenden Flächen. Er dient nur den Reflexionen und dem
 * indirekten Licht, er ist nicht als Hintergrund zu sehen. Ohne Umgebung wären metallische PBR-Materialien schwarz.
 */
const ENVIRONMENTS: Record<LightPreset, { background: string; panels: Panel[] }> = {
  // Dunkler Raum mit Softboxen: Führungslicht links oben, Aufheller rechts, Kante von hinten, Decke.
  studio: {
    background: "#202020",
    panels: [
      { position: [-5, 4, 4], scale: [6, 4], intensity: 3 },
      { position: [6, 2, 3], scale: [4, 6] },
      { position: [0, 4, -6], scale: [10, 3], intensity: 2 },
      { position: [0, 8, 0], scale: [8, 8] },
    ],
  },
  // Blauer Himmel, brauner Boden, warme Sonne.
  outdoor: {
    background: "#9cc3ea",
    panels: [
      { position: [0, -5, 0], scale: [100, 100], color: "#5a4a38" },
      { position: [5, 8, 3], scale: [3, 3], color: "#fff3dd", intensity: 20, round: true },
    ],
  },
  // Gleichmäßig von allen Seiten: zeigt die Farben der Materialien ohne Glanzlichter und Schatten.
  neutral: { background: "#ffffff", panels: [] },
};

/**
 * Licht-Presets des 3D-Viewers, ganz ohne HDR-Dateien (N-5): direkte Lichter plus eine Umgebung, die aus einem
 * kleinen Raum hier im Browser berechnet wird. Die Presets von drei laden HDRs von einem CDN und bleiben deshalb
 * außen vor.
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

/** Rendert den Raum des Presets einmal zu einer Umgebungs-Textur (PMREM) und setzt sie als `scene.environment`. */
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

// Was mehrere 3D-Ansichten teilen, wenn sie nebeneinander stehen (Finale, F-26): die Kamera, der Turntable, Drahtgitter und
// Licht, dazu die Form der Bühne und das Werkzeug „Punkt setzen“. Wie `usePins` ein Kontext: Der 3D-Viewer liest ihn, ohne
// dass `Viewer` und die lazy geladenen Chunks darum Eigenschaften durchreichen. Ohne three.js (das steckt im Chunk des Viewers).
import { createContext, type ReactNode, type Ref, use } from "react";
import type { PointHandle } from "@/components/pins/pins-provider";
import type { CameraLink } from "@/lib/camera-link";
import type { LightPreset } from "@/lib/model-view";

export type ModelShare = {
  /** Die gemeinsame Kamera; ohne sie (Kopplung aus) hat jede Ansicht ihre eigene. */
  link?: CameraLink;
  turntable: boolean;
  wireframe: boolean;
  lighting: LightPreset;
  /** Wie die Bühne heißt, statt des Namens des Assets: Neben anderen sagt er, welche gemeint ist (Finale: „Kandidat 7“). */
  name: string;
  /** Form der Bühne statt der Größe der Detailseite, etwa bei Karten nebeneinander. */
  stageClassName: string;
  /** Was statt der Bühne steht, wenn es nichts in 3D zu zeigen gibt (kein glTF, keine Vorschau): im Finale das Thumbnail. */
  fallback?: ReactNode;
  /** Gibt das Werkzeug „Punkt setzen“ heraus, damit eine Schaltfläche außerhalb der Bühne es auslösen kann. */
  toolRef?: Ref<PointHandle>;
};

const Share = createContext<ModelShare | null>(null);
export const ModelShareProvider = Share.Provider;

/** Die geteilten Einstellungen, wenn die Ansicht neben anderen steht; sonst `null` (Detailseite, Vorschau). */
export const useModelShare = () => use(Share);

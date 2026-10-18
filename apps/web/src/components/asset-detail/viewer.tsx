import type { Asset, Version } from "@kiste/api";
import { type ComponentType, type LazyExoticComponent, lazy, Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Was jeder Viewer bekommt: das Asset und die angezeigte Version. Weitere Daten, etwa die Renditions, holt er
 * sich selbst (`useQuery(renditionsQuery(asset.id, version.number))`); die Abfrage teilt der Cache mit der Dateiliste.
 */
export type ViewerProps = { asset: Asset; version: Version };

type ViewerEntry = {
  matches: (props: ViewerProps) => boolean;
  component: LazyExoticComponent<ComponentType<ViewerProps>>;
};

/**
 * Die Viewer in der Reihenfolge der Prüfung; der erste Treffer zeigt die Version. Ein neuer Viewer braucht eine
 * Komponente unter `viewers/` (als Default-Export) und hier einen Eintrag, z. B.
 *
 *   { matches: ({ asset }) => asset.type === "image", component: lazy(() => import("./viewers/image-viewer")) }
 *
 * Wer nichts trifft, bekommt die Dateiinfo mit Download (F-33).
 */
const VIEWERS: ViewerEntry[] = [];

const FileInfoViewer = lazy(() => import("./viewers/file-info-viewer"));

/** Der Viewer, der zu dieser Version passt (Asset-Typ, Hauptdatei, …). */
export function pickViewer(props: ViewerProps) {
  return VIEWERS.find((viewer) => viewer.matches(props))?.component ?? FileInfoViewer;
}

/** Viewer-Bereich der Detailseite; jeder Viewer wird erst geladen, wenn er gebraucht wird. */
export function Viewer(props: ViewerProps) {
  const Component = pickViewer(props);
  return (
    <Suspense fallback={<Skeleton className="aspect-video w-full" />}>
      {/* Beim Versionswechsel beginnt der Viewer neu, statt Zustand der vorigen Version zu behalten. */}
      <Component key={props.version.id} {...props} />
    </Suspense>
  );
}

import type { Asset, Version } from "@kiste/api";
import {
  Component,
  type ComponentType,
  type LazyExoticComponent,
  lazy,
  type ReactNode,
  Suspense,
} from "react";
import { useTranslation } from "react-i18next";
// Statisch statt `lazy`: Der Rückfall muss auch dann erscheinen, wenn ein Chunk nicht lädt.
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { Skeleton } from "@/components/ui/skeleton";
import { isModel } from "@/lib/model-source";
import { isText } from "@/lib/text-source";
import { viewableImage } from "@/lib/version-info";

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
 *   { matches: ({ version }) => isAudio(version), component: lazy(() => import("./viewers/audio-viewer")) }
 *
 * Wer nichts trifft, bekommt die Dateiinfo mit Download (F-33).
 */
const VIEWERS: ViewerEntry[] = [
  {
    // Nach dem Typ der Hauptdatei, nicht nach dem Asset-Typ: Der Browser muss die Datei darstellen können.
    matches: ({ version }) => viewableImage(version) !== undefined,
    component: lazy(() => import("./viewers/image-viewer")),
  },
  {
    // glTF direkt; andere Modellformate über die Vorschau `preview-glb`, die der Viewer erst nachsieht.
    matches: ({ asset, version }) => isModel(asset, version),
    component: lazy(() => import("./viewers/model-viewer")),
  },
  {
    // Textdateien jeder Art; was sich beim Laden als Binärdatei zeigt, fällt im Viewer auf die Dateiinfo zurück.
    matches: ({ asset, version }) => isText(asset, version),
    component: lazy(() => import("./viewers/text-viewer")),
  },
];

/** Der Viewer, der zu dieser Version passt (Asset-Typ, Hauptdatei, …). */
export function pickViewer(props: ViewerProps): ComponentType<ViewerProps> {
  return VIEWERS.find((viewer) => viewer.matches(props))?.component ?? FileInfoViewer;
}

/** Hinweis über der Dateiinfo, wenn der Viewer ausgefallen ist. */
function ViewerFailed(props: ViewerProps) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-2">
      <p role="alert" className="text-destructive text-sm">
        {t("viewer.failed")}
      </p>
      <FileInfoViewer {...props} failed />
    </div>
  );
}

/**
 * Fängt ab, wenn ein Viewer nicht lädt (Chunk fehlt, Netz weg) oder beim Rendern wirft, und zeigt
 * stattdessen die Dateiinfo mit Download: Die Detailseite mit Versionen, Metadaten und Dateien bleibt
 * bedienbar. Fehler in Ereignis-Handlern fängt eine Boundary nicht; die behandelt der Viewer selbst.
 */
class ViewerBoundary extends Component<ViewerProps & { children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    const { asset, version } = this.props;
    return <ViewerFailed asset={asset} version={version} />;
  }
}

/** Viewer-Bereich der Detailseite; jeder Viewer wird erst geladen, wenn er gebraucht wird. */
export function Viewer(props: ViewerProps) {
  const Picked = pickViewer(props);
  return (
    // Beim Versionswechsel beginnt der Viewer neu, statt Zustand oder Fehler der vorigen Version zu behalten.
    <ViewerBoundary key={props.version.id} {...props}>
      <Suspense fallback={<Skeleton className="aspect-video w-full" />}>
        <Picked {...props} />
      </Suspense>
    </ViewerBoundary>
  );
}

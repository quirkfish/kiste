import type { Asset, Version } from "@kiste/api";
import {
  Component,
  type ComponentType,
  type LazyExoticComponent,
  lazy,
  type ReactNode,
  Suspense,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { MODEL_STAGE_SIZE, STAGE_SIZE, StageSkeleton } from "@/components/asset-detail/viewer-ui";
// Statisch statt `lazy`: Der Rückfall muss auch dann erscheinen, wenn ein Chunk nicht lädt.
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { SourceFile } from "@/lib/asset-source";
import { isAudio } from "@/lib/audio";
import { isChunkError } from "@/lib/errors";
import { isModel } from "@/lib/model-source";
import { isText } from "@/lib/text-source";
import { viewableImage } from "@/lib/version-info";
import { isVideo } from "@/lib/video";

/**
 * Das Asset, so weit die Viewer es lesen. `id` braucht nur die Session-Quelle (ohne `AssetSourceProvider`); die Gastseite
 * kennt keine IDs. `Asset` und `SearchHit` passen.
 */
export type ViewerAsset = Pick<Asset, "name" | "type"> & { id?: string };

/**
 * Die Version, so weit die Viewer sie lesen: Nummer, Metadaten (Bildgröße, Kennzahlen) und Dateien, diese ohne Pflicht-
 * `sha256`. `id` dient nur als `key` in `Viewer`; `Version` und `Candidate` passen.
 */
export type ViewerVersion = Pick<Version, "number" | "metadata"> & {
  files: SourceFile[];
  id?: string;
};

/**
 * Was jeder Viewer bekommt: das Asset und die angezeigte Version. Adressen und weitere Daten, etwa die Renditions, holt
 * er sich aus der Quelle (`useAssetSource(asset, version)`, dann `useQuery(source.renditions())`); bei der Session-Quelle
 * teilt der Cache die Abfrage mit der Dateiliste.
 */
export type ViewerProps = { asset: ViewerAsset; version: ViewerVersion };

type ViewerEntry = {
  matches: (props: ViewerProps) => boolean;
  load: () => Promise<{ default: ComponentType<ViewerProps> }>;
  /** Größe der Bühne des Viewers; ihr Platzhalter (`StageSkeleton`) steht beim Laden schon so da. Ohne: Lesefläche der Hülle. */
  stage?: string;
};

/**
 * Die Viewer in der Reihenfolge der Prüfung; der erste Treffer zeigt die Version. Ein neuer Viewer braucht eine
 * Komponente unter `viewers/` (als Default-Export) und hier einen Eintrag. Wer nichts trifft, bekommt die Dateiinfo mit
 * Download (F-33).
 */
const VIEWERS: ViewerEntry[] = [
  {
    // Nach dem Typ der Hauptdatei, nicht nach dem Asset-Typ: Der Browser muss die Datei darstellen können.
    matches: ({ version }) => viewableImage(version) !== undefined,
    load: () => import("./viewers/image-viewer"),
    stage: STAGE_SIZE,
  },
  {
    // glTF direkt; andere Modellformate über die Vorschau `preview-glb`, die der Viewer erst nachsieht.
    matches: ({ asset, version }) => isModel(asset, version),
    load: () => import("./viewers/model-viewer"),
    stage: MODEL_STAGE_SIZE,
  },
  {
    // Textdateien jeder Art; was sich beim Laden als Binärdatei zeigt, fällt im Viewer auf die Dateiinfo zurück.
    matches: ({ asset, version }) => isText(asset, version),
    load: () => import("./viewers/text-viewer"),
  },
  {
    // Video nach MIME-Typ; was der Browser nicht abspielen kann, fällt im Viewer auf die Dateiinfo zurück.
    matches: ({ asset, version }) => isVideo(asset, version),
    load: () => import("./viewers/video-viewer"),
    stage: STAGE_SIZE,
  },
  {
    // Audio nach MIME-Typ bzw. Endung; was der Browser nicht abspielen kann, fällt im Viewer auf die Dateiinfo zurück.
    matches: ({ asset, version }) => isAudio(asset, version),
    load: () => import("./viewers/audio-viewer"),
    // Die Karte des Players ist so hoch wie ihr Inhalt (Name, Wellenform, Player, Tasten): etwa 20 rem.
    stage: "h-80",
  },
];

/** Die geladenen (bzw. ladenden) Komponenten der Viewer; `lazy` merkt sich auch einen Fehlschlag, darum gibt es `retryViewer`. */
const lazyViewers = new Map<ViewerEntry, LazyExoticComponent<ComponentType<ViewerProps>>>();

/** Der Viewer, der zu dieser Version passt (Asset-Typ, Hauptdatei, …). */
export function pickViewer(props: ViewerProps): ComponentType<ViewerProps> {
  const entry = VIEWERS.find((viewer) => viewer.matches(props));
  if (!entry) return FileInfoViewer;
  let component = lazyViewers.get(entry);
  if (!component) {
    component = lazy(entry.load);
    lazyViewers.set(entry, component);
  }
  return component;
}

/** Was steht, bis der Viewer geladen ist: die Bühne in ihrer späteren Größe, für Text ein heller Platzhalter. */
function placeholderOf(props: ViewerProps) {
  const stage = VIEWERS.find((viewer) => viewer.matches(props))?.stage;
  return stage ? <StageSkeleton size={stage} /> : <Skeleton className="aspect-video w-full" />;
}

/** Vergisst den (gescheiterten) Ladeversuch des Viewers für diese Version: Der nächste `pickViewer` lädt den Chunk neu. */
function retryViewer(props: ViewerProps) {
  const entry = VIEWERS.find((viewer) => viewer.matches(props));
  if (entry) lazyViewers.delete(entry);
}

/** Hinweis über der Dateiinfo, wenn der Viewer ausgefallen ist; ließ sich nur sein Chunk nicht laden, mit „Erneut versuchen“. */
function ViewerFailed({ onRetry, ...props }: ViewerProps & { onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="grid justify-items-start gap-2">
      <p role="alert" className="text-destructive text-sm">
        {t("viewer.failed")}
      </p>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          {t("common.retry")}
        </Button>
      )}
      <FileInfoViewer {...props} failed />
    </div>
  );
}

/**
 * Fängt ab, wenn ein Viewer nicht lädt (Chunk fehlt, Netz weg) oder beim Rendern wirft, und zeigt
 * stattdessen die Dateiinfo mit Download: Die Detailseite mit Versionen, Metadaten und Dateien bleibt
 * bedienbar. Fehler in Ereignis-Handlern fängt eine Boundary nicht; die behandelt der Viewer selbst.
 */
class ViewerBoundary extends Component<
  ViewerProps & { children: ReactNode; onRetry: () => void },
  { error?: Error }
> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const { asset, version, onRetry } = this.props;
    // Ein Fehler beim Rendern bliebe beim nächsten Versuch derselbe; nur ein Chunk, der nicht kam, kann noch kommen.
    return (
      <ViewerFailed
        asset={asset}
        version={version}
        onRetry={isChunkError(error) ? onRetry : undefined}
      />
    );
  }
}

/** Viewer-Bereich der Detailseite; jeder Viewer wird erst geladen, wenn er gebraucht wird. */
export function Viewer(props: ViewerProps) {
  // Jeder neue Versuch beginnt mit einer neuen Grenze und einem neuen Ladeversuch des Chunks.
  const [attempt, setAttempt] = useState(0);
  const Picked = pickViewer(props);
  return (
    // Beim Versionswechsel beginnt der Viewer neu, statt Zustand oder Fehler der vorigen Version zu behalten. Die ID statt
    // der Nummer, wo es sie gibt: Zwei Assets haben oft dieselbe Versionsnummer.
    <ViewerBoundary
      key={`${props.version.id ?? props.version.number}/${attempt}`}
      {...props}
      onRetry={() => {
        retryViewer(props);
        setAttempt(attempt + 1);
      }}
    >
      <Suspense fallback={placeholderOf(props)}>
        <Picked {...props} />
      </Suspense>
    </ViewerBoundary>
  );
}

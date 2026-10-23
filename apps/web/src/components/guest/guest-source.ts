// Die Quelle der Gastseite (F-76, ADR 0019): Die Viewer lesen Dateien und Renditions über die Gast-Routen
// `/api/v1/shared/<token>/…` statt über die Session-API, und die Version kommt aus der Whitelist-DTO `SharedAsset`.
import type { SharedAsset } from "@kiste/api";
import { PREVIEW_GLB_KIND } from "@kiste/core";
import type { ViewerAsset, ViewerVersion } from "@/components/asset-detail/viewer";
import type { AssetSource, SourceRenditionList } from "@/lib/asset-source";

/** Anfang aller Adressen eines Gast-Links (relativ zum eigenen Ursprung, wie die Session-Quelle). */
const sharedBase = (token: string) => `/api/v1/shared/${encodeURIComponent(token)}`;

/**
 * Die `AssetSource` eines Gast-Links: Dateien unter `/api/v1/shared/<token>/files/<Pfad, je Segment kodiert>` (`''` ist
 * das Verzeichnis mit `/`, die `base` eines `.gltf`), Renditions unter `/api/v1/shared/<token>/renditions/<kind>`. Die
 * Renditions-Liste steht schon in der DTO (eingefrorene Version): Die Abfrage fragt nicht beim Server nach und läuft nie
 * nach. Der Cache-Schlüssel des Text-Viewers folgt aus Token und Pfad (die DTO hat keinen Hash).
 */
export function guestSource(token: string, shared: SharedAsset): AssetSource {
  const base = sharedBase(token);
  const list: SourceRenditionList = { status: "done", items: shared.version.renditions };
  return {
    fileUrl: (path) => `${base}/files/${path.split("/").map(encodeURIComponent).join("/")}`,
    renditionUrl: (rendition) => `${base}/renditions/${encodeURIComponent(rendition.kind)}`,
    // Ein Objektliteral statt `queryOptions()`: Der Typ `RenditionsQueryOptions` verlangt einen allgemeinen `QueryKey`.
    renditions: () => ({
      queryKey: ["guest", token, "renditions", shared.version.number],
      queryFn: async () => list,
      staleTime: Number.POSITIVE_INFINITY,
    }),
    fileKey: (file) => ["guest", token, "file", file.path],
  };
}

/** Das Asset, so weit die Viewer es lesen: Name und Typ, ohne ID. */
export const toViewerAsset = (shared: SharedAsset): ViewerAsset => ({
  name: shared.name,
  type: shared.type,
});

/**
 * Die Version, die die Viewer lesen, aus der DTO: die eine Hauptdatei (`role: 'main'`) und die ausgelesenen Werte unter
 * `metadata.auto` in der Form der Session-API (`image`, `model` mit `triangles`, `boundingBox.size` und
 * `source: 'preview-glb'` genau dann, wenn die Werte aus der Vorschau stammen). So lesen `imageSize` und `modelStats`
 * (`lib/version-info.ts`) unverändert die Werte der DTO; fehlen sie dort, fehlen sie hier. Bei OBJ/STL steht dazu
 * `metadata.model` (Oben-Achse und Einheit) da, damit der Viewer das Modell richtig hinstellt.
 */
export function toViewerVersion(shared: SharedAsset): ViewerVersion {
  const { number, file, image, model } = shared.version;
  const auto: Record<string, unknown> = {};
  if (image) auto.image = { width: image.width, height: image.height };
  if (model) {
    auto.model = {
      ...(model.triangles !== undefined && { triangles: model.triangles }),
      ...(model.size && { boundingBox: { size: model.size } }),
      ...(model.fromPreview && { source: PREVIEW_GLB_KIND }),
    };
  }
  // OBJ/STL: Ausrichtung und Einheit, wie der Viewer sie aus `metadata.model` liest. Die Maße der DTO sind schon in Metern
  // (ohne `unitAssumed`), sie werden nicht noch einmal umgerechnet.
  const orientation = model?.up && model.unit ? { model: { up: model.up, unit: model.unit } } : {};
  return {
    number,
    metadata: { ...(Object.keys(auto).length > 0 ? { auto } : {}), ...orientation },
    files: [{ path: file.path, size: file.size, mime: file.mime, role: "main" }],
  };
}

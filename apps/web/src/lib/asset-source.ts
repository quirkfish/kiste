// Woher die Viewer die Dateien und Renditions einer Version holen (F-76, ADR 0019). Angemeldete Menschen lesen über die
// Session-API (`sessionSource`); die Gastseite setzt eine eigene Quelle ein, ohne dass die Viewer sich ändern. Ohne React:
// Den Kontext dazu stellt `components/asset-detail/asset-source-context.ts`.
import type { RenditionList, VersionFile } from "@kiste/api";
import type { QueryKey, UseQueryOptions } from "@tanstack/react-query";
import { blobUrl, fileUrl, renditionsQuery } from "@/api";

/**
 * Eine Datei der Version, so weit die Viewer sie lesen. `sha256` fehlt bei Quellen ohne Hash (Gast-Links); nur die
 * Session-Quelle braucht ihn.
 */
export type SourceFile = Pick<VersionFile, "path" | "size" | "mime" | "role"> & {
  sha256?: string;
};

/** Eine Rendition, so weit die Viewer sie lesen; `sha256` und `source` liest nur die Session-Quelle. */
export type SourceRendition = { kind: string; mime: string; size: number } & {
  sha256?: string;
  source?: RenditionList["items"][number]["source"];
};

/** Die Renditions einer Version und der Stand ihrer Erzeugung (wie `RenditionList`, mit `SourceRendition`). */
export type SourceRenditionList = Pick<RenditionList, "status" | "error"> & {
  items: SourceRendition[];
};

/** Die Abfrage der Renditions-Liste; `useQuery(source.renditions())`, auch mit weiteren Optionen (`enabled`). */
export type RenditionsQueryOptions = UseQueryOptions<
  SourceRenditionList,
  Error,
  SourceRenditionList,
  QueryKey
>;

/** Woher die Viewer die Dateien und Renditions **einer** Version holen. */
export type AssetSource = {
  /**
   * Adresse der Datei unter `path` (darf `/` enthalten, z. B. `textures/hull.png`); `''` ist das Verzeichnis der Dateien
   * mit abschließendem `/`, unter dem ein `.gltf` Buffer und Texturen nachladen darf.
   */
  fileUrl(path: string): string;
  /** Adresse einer Rendition (Thumbnail, `preview-glb`). */
  renditionUrl(rendition: SourceRendition): string;
  /** Die Abfrage der Renditions-Liste der Version. */
  renditions(): RenditionsQueryOptions;
  /**
   * Cache-Schlüssel des Inhalts einer Datei für den Text-Viewer. Der Inhalt einer Datei ändert sich nie, solange der
   * Schlüssel gleich bleibt; darum lädt der Text-Viewer ihn nie neu.
   */
  fileKey(file: SourceFile): QueryKey;
};

/** Der Wert oder ein Programmierfehler: Was hier fehlt, liefert die Session-API immer. */
function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`sessionSource: ${what} fehlt`);
  return value;
}

/**
 * Die Quelle für angemeldete Menschen: Dateien und Renditions über die Session-API (`fileUrl`, `blobUrl`), die
 * Renditions-Liste über `renditionsQuery` (mit Nachfragen, solange Jobs laufen), der Inhalt einer Datei unter ihrem Hash
 * (dieselbe Datei in zwei Versionen kommt aus dem Cache). Ohne `assetId` ist es ein Programmierfehler: Dann wirft sie.
 */
export function sessionSource(assetId: string | undefined, version: number): AssetSource {
  const id = required(assetId, "asset.id");
  return {
    fileUrl: (path) => fileUrl(id, version, path),
    renditionUrl: (rendition) => blobUrl(required(rendition.sha256, "rendition.sha256")),
    // `RenditionList` ist eine `SourceRenditionList`; nur der Schlüssel ist dort ein veränderliches Array statt `QueryKey`.
    renditions: () => renditionsQuery(id, version) as RenditionsQueryOptions,
    fileKey: (file) => ["file-text", required(file.sha256, "file.sha256")],
  };
}

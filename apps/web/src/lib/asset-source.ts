// Where the viewers get the files and renditions of a version (F-76, ADR 0019). Signed-in people read through the
// session API (`sessionSource`); the guest page plugs in its own source without the viewers changing. No React: the
// context for it lives in `components/asset-detail/asset-source-context.ts`.
import type { RenditionList, VersionFile } from "@quirkfish/kiste-api";
import type { QueryKey, UseQueryOptions } from "@tanstack/react-query";
import { blobUrl, fileUrl, renditionsQuery } from "@/api";

/**
 * A file of the version, as far as the viewers read it. `sha256` is missing for sources without a hash (guest links);
 * only the session source needs it.
 */
export type SourceFile = Pick<VersionFile, "path" | "size" | "mime" | "role"> & {
  sha256?: string;
};

/** A rendition, as far as the viewers read it; only the session source reads `sha256` and `source`. */
export type SourceRendition = { kind: string; mime: string; size: number } & {
  sha256?: string;
  source?: RenditionList["items"][number]["source"];
};

/** The renditions of a version and the state of their generation (like `RenditionList`, with `SourceRendition`). */
export type SourceRenditionList = Pick<RenditionList, "status" | "error"> & {
  items: SourceRendition[];
};

/** The query for the rendition list; `useQuery(source.renditions())`, also with further options (`enabled`). */
export type RenditionsQueryOptions = UseQueryOptions<
  SourceRenditionList,
  Error,
  SourceRenditionList,
  QueryKey
>;

/** Where the viewers get the files and renditions of **one** version. */
export type AssetSource = {
  /**
   * URL of the file at `path` (may contain `/`, e.g. `textures/hull.png`); `''` is the directory of the files with a
   * trailing `/`, from which a `.gltf` may load buffers and textures.
   */
  fileUrl(path: string): string;
  /** URL of a rendition (thumbnail, `preview-glb`). */
  renditionUrl(rendition: SourceRendition): string;
  /** The query for the version's rendition list. */
  renditions(): RenditionsQueryOptions;
  /**
   * Cache key of a file's content for the text viewer. A file's content never changes while the key stays the same;
   * that is why the text viewer never reloads it.
   */
  fileKey(file: SourceFile): QueryKey;
};

/** The value, or a programming error: the session API always supplies what is missing here. */
function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`sessionSource: ${what} fehlt`);
  return value;
}

/**
 * The source for signed-in people: files and renditions through the session API (`fileUrl`, `blobUrl`), the rendition
 * list through `renditionsQuery` (polling while jobs run), a file's content under its hash (the same file in two
 * versions comes from the cache). Without `assetId` it is a programming error and throws.
 */
export function sessionSource(assetId: string | undefined, version: number): AssetSource {
  const id = required(assetId, "asset.id");
  return {
    fileUrl: (path) => fileUrl(id, version, path),
    renditionUrl: (rendition) => blobUrl(required(rendition.sha256, "rendition.sha256")),
    // `RenditionList` is a `SourceRenditionList`; only its key is a mutable array there instead of a `QueryKey`.
    renditions: () => renditionsQuery(id, version) as RenditionsQueryOptions,
    fileKey: (file) => ["file-text", required(file.sha256, "file.sha256")],
  };
}

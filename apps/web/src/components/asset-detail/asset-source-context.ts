// Where the viewers get files and renditions from (`AssetSource`). A context, like `usePins`: the viewers read it
// without `Viewer` and the lazily loaded chunks passing the source through. Without a provider the session API applies.
import { createContext, use } from "react";
import { type AssetSource, sessionSource } from "@/lib/asset-source";

const Source = createContext<AssetSource | null>(null);

/** Sets the source for all viewers below (the guest page); `asset.id` and `version.id` are then not read. */
export const AssetSourceProvider = Source.Provider;

/** Whether a provider set another source (the guest page): then nothing is written, e.g. no viewer thumbnails. */
export const useForeignSource = (): boolean => use(Source) !== null;

/**
 * The source of the shown version: the provider's, otherwise the session source from `asset.id` and `version.number`.
 * Without a provider and without `asset.id` the session source throws (a programming error).
 */
export function useAssetSource(asset: { id?: string }, version: { number: number }): AssetSource {
  return use(Source) ?? sessionSource(asset.id, version.number);
}

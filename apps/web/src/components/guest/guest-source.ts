// The guest page's source (F-76, ADR 0019): the viewers read files and renditions via the guest routes
// `/api/v1/shared/<token>/…` instead of the session API, and the version comes from the whitelist DTO `SharedAsset`.

import { PREVIEW_GLB_KIND } from "@kiste/core";
import type { SharedAsset } from "@quirkfish/kiste-api";
import type { ViewerAsset, ViewerVersion } from "@/components/asset-detail/viewer";
import type { AssetSource, SourceRenditionList } from "@/lib/asset-source";

/** Prefix of all URLs of a guest link (relative to our own origin, like the session source). */
const sharedBase = (token: string) => `/api/v1/shared/${encodeURIComponent(token)}`;

/**
 * The `AssetSource` of a guest link: files under `/api/v1/shared/<token>/files/<path, encoded per segment>` (`''` is the
 * directory with `/`, the `base` of a `.gltf`), renditions under `/api/v1/shared/<token>/renditions/<kind>`. The
 * renditions list is already in the DTO (frozen version): the query never asks the server and never refetches. The
 * text viewer's cache key derives from token and path (the DTO has no hash).
 */
export function guestSource(token: string, shared: SharedAsset): AssetSource {
  const base = sharedBase(token);
  const list: SourceRenditionList = { status: "done", items: shared.version.renditions };
  return {
    fileUrl: (path) => `${base}/files/${path.split("/").map(encodeURIComponent).join("/")}`,
    renditionUrl: (rendition) => `${base}/renditions/${encodeURIComponent(rendition.kind)}`,
    // An object literal instead of `queryOptions()`: the type `RenditionsQueryOptions` requires a generic `QueryKey`.
    renditions: () => ({
      queryKey: ["guest", token, "renditions", shared.version.number],
      queryFn: async () => list,
      staleTime: Number.POSITIVE_INFINITY,
    }),
    fileKey: (file) => ["guest", token, "file", file.path],
  };
}

/** The asset as far as the viewers read it: name and type, no ID. */
export const toViewerAsset = (shared: SharedAsset): ViewerAsset => ({
  name: shared.name,
  type: shared.type,
});

/**
 * The version the viewers read, built from the DTO: the single main file (`role: 'main'`) and the extracted values under
 * `metadata.auto` in the session API's shape (`image`, `model` with `triangles`, `boundingBox.size` and
 * `source: 'preview-glb'` exactly when the values come from the preview). That way `imageSize` and `modelStats`
 * (`lib/version-info.ts`) read the DTO's values unchanged; if they are missing there, they are missing here. For OBJ/STL
 * `metadata.model` (up axis and unit) is added so the viewer orients the model correctly.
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
  // OBJ/STL: orientation and unit as the viewer reads them from `metadata.model`. The DTO's dimensions are already in
  // metres (without `unitAssumed`) and are not converted again.
  const orientation = model?.up && model.unit ? { model: { up: model.up, unit: model.unit } } : {};
  return {
    number,
    metadata: { ...(Object.keys(auto).length > 0 ? { auto } : {}), ...orientation },
    files: [{ path: file.path, size: file.size, mime: file.mime, role: "main" }],
  };
}

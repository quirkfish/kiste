import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ImageIcon } from "lucide-react";
import { type RefObject, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ASSETS_KEY, client, renditionsQuery } from "@/api";
import { ToolButton } from "@/components/asset-detail/viewer-ui";
import { useCan } from "@/lib/can";
import type { ModelStage } from "@/lib/model-view";
import {
  attachViewerThumbnails,
  canvasBlob,
  hasThumbnail,
  scaled,
  VIEWER_THUMBNAIL_SIZES,
} from "@/lib/viewer-thumbnail";

/** Versions this page load already tried to give a thumbnail (`assetId:number`): once each, also after a failure. */
const attempted = new Set<string>();

/** Renders the stills from the stage and attaches them; `false` if the stage cannot render (yet). */
async function captureAndAttach(
  stage: ModelStage,
  target: { assetId: string; version: number },
  view: "initial" | "current",
  replace: boolean,
) {
  const [large = 1024] = VIEWER_THUMBNAIL_SIZES;
  const canvas = stage.capture?.(view, large);
  if (!canvas) return false;
  const stills = await Promise.all(
    VIEWER_THUMBNAIL_SIZES.map(async (size) => ({
      size,
      blob: await canvasBlob(size === large ? canvas : scaled(canvas, size)),
    })),
  );
  return attachViewerThumbnails(client, target, stills, replace);
}

/**
 * Thumbnails of a model from the viewer (ADR 0034), for someone who may write in the project: once the model is drawn
 * and its version has no `thumb-256`, a still from the initial view becomes `thumb-256` and `thumb-1024` (silently,
 * once per version and page load, a failure only in the console). The button "Use this view as thumbnail" replaces them
 * with the current camera view, a supplied one too (the human's explicit choice). Only for the session source: a
 * guest link never writes.
 */
export function ViewerThumbnail({
  assetId,
  project,
  version,
  stage,
  drawn,
  onNotice,
}: {
  assetId: string;
  /** Slug or ID of the asset's project, for the role. */
  project: string;
  version: number;
  stage: RefObject<ModelStage | null>;
  drawn: boolean;
  onNotice: (text: string) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const mayWrite = useCan(project, "write");
  const renditions = useQuery({ ...renditionsQuery(assetId, version), enabled: mayWrite });
  const [busy, setBusy] = useState(false);
  const missing = renditions.data !== undefined && !hasThumbnail(renditions.data.items);

  useEffect(() => {
    const key = `${assetId}:${version}`;
    const current = stage.current;
    if (!mayWrite || !drawn || !missing || !current || attempted.has(key)) return;
    attempted.add(key);
    captureAndAttach(current, { assetId, version }, "initial", false)
      .then(() => queryClient.invalidateQueries({ queryKey: ASSETS_KEY }))
      .catch((err: unknown) => console.error("Viewer thumbnail failed", err));
  }, [assetId, version, mayWrite, drawn, missing, stage, queryClient]);

  if (!mayWrite) return null;
  return (
    <ToolButton
      label={t("viewer.model.useAsThumbnail")}
      atLimit={!drawn || busy}
      onClick={() => {
        const current = stage.current;
        if (!current) return;
        setBusy(true);
        captureAndAttach(current, { assetId, version }, "current", true)
          .then(async (done) => {
            await queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
            onNotice(t(done ? "viewer.model.thumbnailSaved" : "viewer.model.thumbnailFailed"));
          })
          .catch((err: unknown) => {
            console.error("Viewer thumbnail failed", err);
            onNotice(t("viewer.model.thumbnailFailed"));
          })
          .finally(() => setBusy(false));
      }}
    >
      <ImageIcon />
    </ToolButton>
  );
}

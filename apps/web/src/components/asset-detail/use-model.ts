import { useEffect, useState } from "react";
import { disposeModel, type LoadedModel, type LoadProgress, loadModel } from "@/lib/load-model";
import type { ModelSource } from "@/lib/model-source";

/** The loaded model or, while it loads, how far along it is. */
export type ModelState = { model?: LoadedModel; progress?: LoadProgress };

/**
 * Loads the model and releases it on unmount (including one that only arrives after unmount); unmounting aborts a
 * running load. While loading, `progress` says how far it got (large OBJ/STL files take a while). A load error is
 * thrown during render so the viewer's boundary falls back to the file info.
 */
export function useModel(source: ModelSource): ModelState {
  const { url, base, preview, format } = source;
  const [state, setState] = useState<{
    url: string;
    model?: LoadedModel;
    progress?: LoadProgress;
    error?: unknown;
  }>();

  useEffect(() => {
    let active = true;
    let loaded: LoadedModel | undefined;
    const controller = new AbortController();
    loadModel(
      { url, ...(base !== undefined && { base }), preview, ...(format && { format }) },
      {
        signal: controller.signal,
        onProgress: (progress) => {
          if (active) setState({ url, progress });
        },
      },
    ).then(
      (model) => {
        if (!active) return disposeModel(model);
        loaded = model;
        setState({ url, model });
      },
      (error: unknown) => {
        if (active) setState({ url, error });
      },
    );
    return () => {
      active = false;
      controller.abort();
      if (loaded) disposeModel(loaded);
    };
  }, [url, base, preview, format]);

  // A state for a previous URL no longer applies (its model has already been released).
  if (state?.url !== url) return {};
  if (state.error !== undefined) {
    throw state.error instanceof Error ? state.error : new Error(String(state.error));
  }
  return { model: state.model, progress: state.progress };
}

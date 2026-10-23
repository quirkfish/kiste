import { useEffect, useState } from "react";
import { disposeModel, type LoadedModel, type LoadProgress, loadModel } from "@/lib/load-model";
import type { ModelSource } from "@/lib/model-source";

/** Das geladene Modell oder, solange es lädt, wie weit es ist. */
export type ModelState = { model?: LoadedModel; progress?: LoadProgress };

/**
 * Lädt das Modell und gibt es beim Verlassen wieder frei (auch eines, das erst nach dem Verlassen ankommt); beim Verlassen
 * bricht ein laufendes Laden ab. Solange es lädt, steht in `progress`, wie weit (bei großen OBJ/STL dauert das). Ein
 * Fehler beim Laden wird beim Rendern geworfen, damit die Boundary des Viewers auf die Dateiinfo zurückfällt.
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

  // Ein Zustand zu einer früheren Adresse gilt nicht mehr (dessen Modell ist schon freigegeben).
  if (state?.url !== url) return {};
  if (state.error !== undefined) {
    throw state.error instanceof Error ? state.error : new Error(String(state.error));
  }
  return { model: state.model, progress: state.progress };
}

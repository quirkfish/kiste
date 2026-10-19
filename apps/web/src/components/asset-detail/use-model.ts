import { useEffect, useState } from "react";
import { disposeModel, type LoadedModel, loadModel } from "@/lib/load-model";
import type { ModelSource } from "@/lib/model-source";

/**
 * Lädt das Modell und gibt es beim Verlassen wieder frei (auch eines, das erst nach dem Verlassen ankommt).
 * `undefined`, solange es lädt; ein Fehler beim Laden wird beim Rendern geworfen, damit die Boundary des Viewers
 * auf die Dateiinfo zurückfällt.
 */
export function useModel(source: ModelSource): LoadedModel | undefined {
  const { url, base, preview } = source;
  const [state, setState] = useState<{ url: string; model?: LoadedModel; error?: unknown }>();

  useEffect(() => {
    let active = true;
    let loaded: LoadedModel | undefined;
    loadModel({ url, base, preview }).then(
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
      if (loaded) disposeModel(loaded);
    };
  }, [url, base, preview]);

  // Ein Zustand zu einer früheren Adresse gilt nicht mehr (dessen Modell ist schon freigegeben).
  if (state?.url !== url) return undefined;
  if (state.model) return state.model;
  throw state.error instanceof Error ? state.error : new Error(String(state.error));
}

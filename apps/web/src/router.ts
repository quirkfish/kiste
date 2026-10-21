import { KisteApiError } from "@kiste/api";
import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { createRouter, type RouterHistory } from "@tanstack/react-router";
import { meQuery } from "./api";
import { RouterError } from "./components/router-error";
import { routeTree } from "./routeTree.gen";

export type RouterContext = { queryClient: QueryClient };

/** Router und Query-Client; ein 401 aus der API führt zum Login mit Rücksprung. */
export function createAppRouter(history?: RouterHistory) {
  const onError = (error: Error) => {
    if (error instanceof KisteApiError && error.status === 401) {
      // Session abgelaufen: `_app` prüft beim Neuladen der Route und leitet zum Login weiter.
      queryClient.setQueryData(meQuery.queryKey, null);
      void router.invalidate();
    }
  };
  const queryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    // Mutationen behalten den Netzmodus-Standard von TanStack Query, `online` (offline pausieren); welche nie pausieren,
    // regelt `NEVER_PAUSE` in `lib/mutation-mode.ts`.
    defaultOptions: {
      queries: {
        // Antworten 4xx (z. B. 404 für ein unbekanntes Projekt) ändern sich beim Wiederholen nicht.
        retry: (failureCount, error) =>
          !(error instanceof KisteApiError && error.status < 500) && failureCount < 1,
      },
    },
  });
  const router = createRouter({
    routeTree,
    history,
    context: { queryClient },
    defaultErrorComponent: RouterError,
  });
  return { router, queryClient };
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>["router"];
  }
  interface StaticDataRouteOption {
    /** Die Seite füllt die Fläche ganz aus, ohne Rand, und scrollt selbst (der Eingang). */
    bleed?: boolean;
  }
}

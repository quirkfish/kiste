import { KisteApiError } from "@kiste/api";
import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { createRouter, type RouterHistory } from "@tanstack/react-router";
import { meQuery } from "./api";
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
  });
  const router = createRouter({ routeTree, history, context: { queryClient } });
  return { router, queryClient };
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>["router"];
  }
}

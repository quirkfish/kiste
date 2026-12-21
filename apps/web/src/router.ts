import { KisteApiError } from "@quirkfish/kiste-api";
import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { createRouter, type RouterHistory } from "@tanstack/react-router";
import { meQuery, PROJECTS_KEY } from "./api";
import { RouterError } from "./components/router-error";
import { routeTree } from "./routeTree.gen";

export type RouterContext = { queryClient: QueryClient };

/**
 * 403 codes after which the UI's roles are stale: the person was demoted in the project or is no longer a global
 * admin. `forbidden` (CSRF) and `insufficient_scope` (token) say nothing about roles.
 */
const ROLE_ERRORS = new Set(["insufficient_role", "admin_required"]);

/**
 * Router and query client. A 401 from the API leads to the login with a return path; a role error (403) refreshes the
 * projects (with `role`) and `me` (with `isAdmin`), so the UI offers only what the server still allows.
 */
export function createAppRouter(history?: RouterHistory) {
  const onError = (error: Error) => {
    if (!(error instanceof KisteApiError)) return;
    if (error.status === 401) {
      // Session expired: `_app` checks when the route reloads and redirects to the login.
      queryClient.setQueryData(meQuery.queryKey, null);
      void router.invalidate();
    } else if (error.status === 403 && ROLE_ERRORS.has(error.code ?? "")) {
      void refreshRoles();
    }
  };
  /**
   * Reloads the project list and `me`, then the routes: `_app` reads `me` into the route context in `beforeLoad`, from
   * which e.g. the user menu derives its admin entry; only `router.invalidate()` sets it anew.
   */
  const refreshRoles = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: PROJECTS_KEY }),
      queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
    ]);
    await router.invalidate();
  };
  const queryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    // Mutations keep TanStack Query's default network mode, `online` (pause while offline); which ones never pause is
    // decided by `NEVER_PAUSE` in `lib/mutation-mode.ts`.
    defaultOptions: {
      queries: {
        // 4xx responses (e.g. 404 for an unknown project) do not change on retry.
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
}

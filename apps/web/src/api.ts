import { createKisteClient, unwrap } from "@kiste/api";
import { queryOptions } from "@tanstack/react-query";

/**
 * Client für die API desselben Servers. Das Session-Cookie geht automatisch mit (fetch sendet Cookies
 * bei gleichem Origin); ändernde Requests tragen den `Origin`-Header, den der Server prüft (CSRF).
 */
export const client = createKisteClient({ baseUrl: window.location.origin });

/** Angemeldeter Benutzer oder `null`. */
export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: async () => {
    const result = await client.api.GET("/auth/me");
    return result.response.status === 401 ? null : unwrap(result);
  },
  staleTime: Number.POSITIVE_INFINITY,
});

/** Nur Pfade dieser App als Rücksprungziel, keine fremden Adressen (`//evil.example`). */
export function safeRedirect(target: string | undefined): string {
  return target && /^\/(?![/\\])/.test(target) ? target : "/";
}

/** Wurzel der Projekt-Queries; wer Projekte ändert, macht damit alle ungültig. */
export const PROJECTS_KEY = ["projects"] as const;

/**
 * Alle Projekte einschließlich archivierter. Seitenleiste und Übersicht filtern selbst, damit beide
 * einen Cache-Eintrag teilen und eine Änderung beide aktualisiert.
 */
export const projectsQuery = queryOptions({
  queryKey: [...PROJECTS_KEY, "list"],
  queryFn: async () =>
    unwrap(await client.api.GET("/projects", { params: { query: { archive: "all" } } })).items,
});

/** Ein Projekt per Slug; ein unbekanntes Projekt wirft einen `KisteApiError` mit Status 404. */
export const projectQuery = (slug: string) =>
  queryOptions({
    queryKey: [...PROJECTS_KEY, "detail", slug],
    queryFn: async () =>
      unwrap(await client.api.GET("/projects/{project}", { params: { path: { project: slug } } })),
  });

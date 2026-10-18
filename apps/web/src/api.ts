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

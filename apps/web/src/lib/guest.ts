// The guest page `/s/$token` (F-76, ADR 0019): the query for a guest link. The token comes from the path and lives only
// in memory (query key of the query client), never in browser storage or cookies.
import { type SharedAsset, unwrap } from "@quirkfish/kiste-api";
import { queryOptions } from "@tanstack/react-query";
import { client } from "@/api";

/**
 * The guest link with the shared version (`GET /shared/{token}`, the whitelist DTO). A 404 always means "link invalid"
 * (unknown, expired, revoked, dormant) and, like every 4xx, is not retried (`createAppRouter`). The query refetches on
 * focus: if the link has been revoked in the meantime, the open page then shows the error page.
 */
export function guestQuery(token: string) {
  return queryOptions({
    queryKey: ["guest", token],
    // openapi-fetch turns the tuple `model.size` into a `number[]`; the server returns exactly three values (Zod tuple).
    queryFn: async () =>
      unwrap(
        await client.api.GET("/shared/{token}", { params: { path: { token } } }),
      ) as SharedAsset,
    refetchOnWindowFocus: "always",
  });
}

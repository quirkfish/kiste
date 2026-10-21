// Die Gastseite `/s/$token` (F-76, ADR 0019): die Abfrage eines Gast-Links. Das Token kommt aus dem Pfad und steht nur im
// Speicher (Abfrage-Schlüssel des Query-Clients), nie im Browser-Speicher oder in Cookies.
import { type SharedAsset, unwrap } from "@kiste/api";
import { queryOptions } from "@tanstack/react-query";
import { client } from "@/api";

/**
 * Der Gast-Link mit der geteilten Version (`GET /shared/{token}`, die Whitelist-DTO). Ein 404 heißt immer „Link
 * ungültig“ (unbekannt, abgelaufen, widerrufen, ruhend) und wird wie jedes 4xx nicht wiederholt (`createAppRouter`).
 * Beim Fokus lädt die Abfrage neu: Wurde der Link inzwischen widerrufen, zeigt die offene Seite danach die Fehlerseite.
 */
export function guestQuery(token: string) {
  return queryOptions({
    queryKey: ["guest", token],
    // openapi-fetch macht aus dem Tupel `model.size` ein `number[]`; der Server liefert genau drei Werte (Zod-Tupel).
    queryFn: async () =>
      unwrap(
        await client.api.GET("/shared/{token}", { params: { path: { token } } }),
      ) as SharedAsset,
    refetchOnWindowFocus: "always",
  });
}

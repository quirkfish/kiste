import { createFileRoute, redirect } from "@tanstack/react-router";
import { parseAssetSearch } from "@/lib/asset-search";
import { LIBRARY } from "@/lib/nav";

/** Die alte Adresse der Suche: leitet mit Suchbegriff und Filtern zur Bibliothek um (Links, Lesezeichen). */
export const Route = createFileRoute("/_app/search")({
  validateSearch: parseAssetSearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: LIBRARY, search });
  },
});

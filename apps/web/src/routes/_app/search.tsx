import { createFileRoute, redirect } from "@tanstack/react-router";
import { parseAssetSearch } from "@/lib/asset-search";
import { LIBRARY } from "@/lib/nav";

/** The old search URL: redirects to the library with search term and filters (links, bookmarks). */
export const Route = createFileRoute("/_app/search")({
  validateSearch: parseAssetSearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: LIBRARY, search });
  },
});

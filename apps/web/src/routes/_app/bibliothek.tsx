import { createFileRoute, redirect } from "@tanstack/react-router";
import { parseAssetSearch } from "@/lib/asset-search";
import { LIBRARY } from "@/lib/nav";

/** The library's former German URL: redirects with search term and filters (links, bookmarks). */
export const Route = createFileRoute("/_app/bibliothek")({
  validateSearch: parseAssetSearch,
  beforeLoad: ({ search }) => {
    throw redirect({ to: LIBRARY, search, replace: true });
  },
});
